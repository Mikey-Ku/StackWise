import { z } from "zod";
import { neededSlots, type CatalogIndex } from "./evaluate";
import { SLOT_IDS, slotIdSchema, type SlotId } from "./schema";
import type { SharedPlan } from "./share";

/**
 * Reading an existing project into a plan. The reader (src/project/readrepo.ts) collects what a
 * folder says about itself: its files' paths, the packages its manifests list, a few small config
 * files, and the NAMES in its example env files. This module matches that against the clues in
 * data/repo-signals.json and says, for each part, which option fills it, from which file and line,
 * and how sure it is. Pure: no file system, so the rules are tested on fixture folders.
 *
 * It only names what's there. Whether the services work together is still the rules' call, once
 * the plan exists.
 */

// ---------------------------------------------------------------------------------------------
// The clues (data/repo-signals.json)

const strengthSchema = z.enum(["strong", "weak"]);
export type Strength = z.infer<typeof strengthSchema>;

const signalSchema = z
  .object({
    /** The option this clue points to. */
    option: z.string().regex(/^[a-z0-9-]+$/).optional(),
    /** Or something StackWise has no option for, named for the person. Needs `slot`. */
    unlisted: z.string().min(1).max(120).optional(),
    /** Limits the clue to one of the option's parts; left out, it counts for every part the option fills. */
    slot: slotIdSchema.optional(),
    package: z.string().min(1).max(120).optional(),
    ecosystem: z.enum(["npm", "pypi"]).default("npm"),
    /** A path pattern: a name matches at any depth, `*` stands for any name part, a trailing `/` means a folder. */
    file: z.string().min(1).max(200).optional(),
    /** A path pattern for a small text file, with `pattern` matched line by line. */
    text: z.string().min(1).max(200).optional(),
    pattern: z.string().min(1).max(300).optional(),
    /** A regular expression for an env variable NAME, matched after a public prefix is taken off. */
    env: z.string().min(1).max(200).optional(),
    /** Packages the same manifest must also list. */
    with: z.array(z.string()).optional(),
    /** A file that must sit next to the manifest. */
    near: z.string().optional(),
    strength: strengthSchema.optional(),
  })
  .refine((s) => [s.package, s.file, s.text, s.env].filter(Boolean).length === 1, "a clue looks for exactly one of package, file, text or env")
  .refine((s) => Boolean(s.option) !== Boolean(s.unlisted), "a clue names an option or an unlisted thing, not both")
  .refine((s) => !s.unlisted || Boolean(s.slot), "an unlisted clue needs a slot")
  .refine((s) => !s.text || Boolean(s.pattern), "a text clue needs a pattern");
export type RepoSignal = z.infer<typeof signalSchema>;

export const repoSignalsSchema = z.object({
  about: z.string().optional(),
  /** Groups of options where, inside one manifest, only the first one found counts (Next.js lists React and often Express too). */
  exclusive: z.array(z.array(z.string())).default([]),
  signals: z.array(signalSchema),
});
export type RepoSignals = z.infer<typeof repoSignalsSchema>;

/** Problems with the clues against the catalog: unknown options, slots an option can't fill, patterns that don't compile. */
export function checkRepoSignals(index: CatalogIndex, signals: RepoSignals): string[] {
  const problems: string[] = [];
  for (const [i, s] of signals.signals.entries()) {
    const where = `repo-signals.json signal ${i} (${s.option ?? s.unlisted})`;
    if (s.option) {
      const option = index.optionsById.get(s.option);
      if (!option) problems.push(`${where}: no option "${s.option}"`);
      else if (s.slot && !option.slots.includes(s.slot)) problems.push(`${where}: ${s.option} can't fill ${s.slot}`);
    }
    for (const re of [s.pattern, s.env]) {
      if (!re) continue;
      try {
        new RegExp(re);
      } catch {
        problems.push(`${where}: bad pattern ${re}`);
      }
    }
  }
  for (const group of signals.exclusive) for (const id of group) if (!index.optionsById.has(id)) problems.push(`repo-signals.json exclusive: no option "${id}"`);
  return problems;
}

// ---------------------------------------------------------------------------------------------
// What the reader collects

export interface ManifestDep {
  name: string;
  /** 1-based line in the manifest, when the reader could tell. */
  line: number | null;
}
export interface Manifest {
  /** Path from the project folder, with `/`. */
  file: string;
  ecosystem: "npm" | "pypi";
  deps: ManifestDep[];
}
export interface EnvName {
  file: string;
  name: string;
  line: number;
}
export interface RepoReading {
  /** Every file's path from the project folder, with `/` (folders StackWise skips are left out). */
  files: string[];
  manifests: Manifest[];
  /** Small config files the clues read, by path. */
  texts: { file: string; text: string }[];
  /** Variable names from example env files. Never a value. */
  env: EnvName[];
  /** The reader stopped early (too many files); something may be missing. */
  truncated: boolean;
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A path pattern as a regular expression: matches at any depth, `*` is one name part, a trailing `/` is a folder. */
export function pathPattern(pattern: string): RegExp {
  const folder = pattern.endsWith("/");
  const body = pattern
    .replace(/\/$/, "")
    .split("*")
    .map(escapeRe)
    .join("[^/]*");
  return new RegExp(`(^|/)${body}${folder ? "/" : "$"}`);
}

/** The text-file patterns the clues read, plus the manifests the reader always parses. */
export function wantedTexts(signals: RepoSignals): string[] {
  return [...new Set(signals.signals.flatMap((s) => (s.text ? [s.text] : [])))];
}

/** Dependency names in a package.json, with the line each is on. Null when the text isn't JSON. */
export function npmDeps(text: string): ManifestDep[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const lines = text.split("\n");
  const names = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((field) => {
    const deps = (parsed as Record<string, unknown>)[field];
    return deps && typeof deps === "object" ? Object.keys(deps) : [];
  });
  return [...new Set(names)].map((name) => {
    const key = new RegExp(`"${escapeRe(name)}"\\s*:`);
    const at = lines.findIndex((l) => key.test(l));
    return { name, line: at === -1 ? null : at + 1 };
  });
}

const PYPI_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*/;
const pypiNormal = (name: string) => name.toLowerCase().replace(/[._]/g, "-");

/** Package names in requirements.txt or pyproject.toml (PEP 621 lists and Poetry tables), with lines. */
export function pypiDeps(file: string, text: string): ManifestDep[] {
  const found = new Map<string, number>();
  const add = (name: string, line: number) => {
    const normal = pypiNormal(name);
    if (!found.has(normal)) found.set(normal, line);
  };
  const lines = text.split("\n");
  if (/requirements[^/]*\.txt$/.test(file)) {
    lines.forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith("#") || line.startsWith("-")) return;
      const name = line.match(PYPI_NAME)?.[0];
      if (name) add(name, i + 1);
    });
    return [...found].map(([name, line]) => ({ name, line }));
  }
  // pyproject.toml: quoted entries in dependency arrays, and keys under Poetry's dependency tables.
  let table = "";
  let inArray = false;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      table = header[1];
      inArray = false;
      return;
    }
    if (/^(dependencies|optional-dependencies|[\w-]+)\s*=\s*\[/.test(line) && (table === "project" || table.startsWith("project.optional-dependencies") || table === "dependency-groups")) inArray = true;
    if (inArray) {
      for (const m of line.matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)/g)) add(m[1], i + 1);
      // Extras like "fastapi[standard]" have brackets too; only one outside a quoted name ends the list.
      if (line.replace(/"[^"]*"|'[^']*'/g, "").includes("]")) inArray = false;
      return;
    }
    if (/^tool\.poetry\.(dev-)?dependencies$|^tool\.poetry\.group\.[\w-]+\.dependencies$/.test(table)) {
      const key = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/)?.[1];
      if (key && key !== "python") add(key, i + 1);
    }
  });
  return [...found].map(([name, line]) => ({ name, line }));
}

/** Example env files: the ones meant to be committed. `.env`, `.env.local` and the like hold values and are never read. */
export function isExampleEnvFile(name: string): boolean {
  return /^\.env(\.[\w-]+)*\.(example|sample|template|dist|defaults)$/.test(name) || /^(example|sample)\.env$/.test(name) || name === "env.example";
}

/** The variable NAMES in an env file's text, with lines. Values are dropped on the spot. */
export function envNamesIn(text: string): { name: string; line: number }[] {
  const names: { name: string; line: number }[] = [];
  text.split("\n").forEach((raw, i) => {
    const name = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1];
    if (name) names.push({ name, line: i + 1 });
  });
  return names;
}

/** Framework prefixes that only say the browser may read a variable. */
const PUBLIC_PREFIX = /^(NEXT_PUBLIC_|VITE_|PUBLIC_|EXPO_PUBLIC_|NUXT_PUBLIC_|REACT_APP_|GATSBY_)/;

// ---------------------------------------------------------------------------------------------
// Matching

export type Confidence = "high" | "medium" | "low";

export interface Clue {
  file: string;
  line?: number;
  /** What was seen, in words: `package "stripe"`, `file vercel.json`, `variable STRIPE_SECRET_KEY`. */
  what: string;
  strength: Strength;
}
export interface Candidate {
  option: string;
  name: string;
  confidence: Confidence;
  clues: Clue[];
}
export interface Unlisted {
  name: string;
  clues: Clue[];
}
export interface SlotReading {
  slot: SlotId;
  label: string;
  /** found: one option, sure enough to put in the plan. question: more than one, or one too weak to pick. */
  status: "found" | "question" | "not_found";
  option?: string;
  confidence?: Exclude<Confidence, "low">;
  /** Every option with a clue, strongest first. */
  candidates: Candidate[];
  /** For a question: what to ask. */
  question?: string;
  /** Things seen for this part that StackWise has no option for. */
  unlisted: Unlisted[];
}
export interface RepoProposal {
  slots: SlotReading[];
  truncated: boolean;
}

interface Hit {
  key: string;
  option?: string;
  unlisted?: string;
  slot?: SlotId;
  clue: Clue;
}

const dirOf = (file: string) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "");

function hitsFor(signals: RepoSignals, reading: RepoReading): Hit[] {
  const hits: Hit[] = [];
  const files = new Set(reading.files);
  for (const s of signals.signals) {
    const strength: Strength = s.strength ?? (s.env ? "weak" : "strong");
    const base = { option: s.option, unlisted: s.unlisted, slot: s.slot };
    if (s.package) {
      for (const m of reading.manifests) {
        if (m.ecosystem !== s.ecosystem) continue;
        const want = s.ecosystem === "pypi" ? pypiNormal(s.package) : s.package;
        const dep = m.deps.find((d) => (s.ecosystem === "pypi" ? pypiNormal(d.name) : d.name) === want);
        if (!dep) continue;
        if (s.with && !s.with.every((w) => m.deps.some((d) => d.name === w))) continue;
        if (s.near && !files.has(`${dirOf(m.file)}${s.near}`)) continue;
        hits.push({ ...base, key: `package:${s.package}`, clue: { file: m.file, ...(dep.line ? { line: dep.line } : {}), what: `package "${dep.name}"`, strength } });
      }
    } else if (s.file) {
      const re = pathPattern(s.file);
      const match = reading.files.find((f) => re.test(f));
      if (match) {
        const found = re.exec(match)!;
        const shown = s.file.endsWith("/") ? match.slice(0, found.index + found[0].length) : match;
        hits.push({ ...base, key: `file:${s.file}`, clue: { file: shown, what: s.file.endsWith("/") ? "folder" : "file", strength } });
      }
    } else if (s.text && s.pattern) {
      const fileRe = pathPattern(s.text);
      const lineRe = new RegExp(s.pattern);
      for (const t of reading.texts) {
        if (!fileRe.test(t.file)) continue;
        const lines = t.text.split("\n");
        const at = lines.findIndex((l) => lineRe.test(l));
        if (at === -1) continue;
        const seen = lines[at].match(lineRe)![0].trim().slice(0, 80);
        hits.push({ ...base, key: `text:${s.text}:${s.pattern}`, clue: { file: t.file, line: at + 1, what: `\`${seen}\``, strength } });
        break;
      }
    } else if (s.env) {
      const re = new RegExp(s.env);
      for (const e of reading.env) {
        if (!re.test(e.name.replace(PUBLIC_PREFIX, ""))) continue;
        hits.push({ ...base, key: `env:${s.env}`, clue: { file: e.file, line: e.line, what: `variable ${e.name}`, strength } });
      }
    }
  }
  return dropShadowed(signals, reading, hits);
}

/** Inside one manifest, only the first option of an exclusive group counts (Next.js, not the Express it also lists). */
function dropShadowed(signals: RepoSignals, reading: RepoReading, hits: Hit[]): Hit[] {
  const drop = new Set<Hit>();
  for (const group of signals.exclusive) {
    for (const m of reading.manifests) {
      const inFile = hits.filter((h) => h.option && group.includes(h.option) && h.clue.file === m.file && h.key.startsWith("package:"));
      const first = group.find((id) => inFile.some((h) => h.option === id));
      for (const h of inFile) if (h.option !== first) drop.add(h);
    }
  }
  return hits.filter((h) => !drop.has(h));
}

const RANK: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };

function confidenceOf(clues: Clue[], keys: Set<string>): Confidence {
  if (clues.some((c) => c.strength === "strong")) return "high";
  return keys.size >= 2 ? "medium" : "low";
}

const list = (names: string[]) => (names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/**
 * Reads the project into a proposal, part by part. A part gets an option only when one candidate
 * stands above the rest: a strong clue (its own package, its own config file) or two weak ones
 * (an env name, an SDK several services share). Two candidates at the same level make a question,
 * and nothing is picked. A candidate whose every clue also points to a better-supported one drops
 * out (the S3 SDK alone doesn't say S3 when an R2 variable says R2).
 */
export function readProposal(index: CatalogIndex, signals: RepoSignals, reading: RepoReading): RepoProposal {
  const hits = hitsFor(signals, reading);
  const slots = SLOT_IDS.map((slot): SlotReading => {
    const label = index.slotsById.get(slot)?.label ?? slot;
    const forSlot = hits.filter((h) => (h.slot ? h.slot === slot : Boolean(h.option && index.optionsById.get(h.option)?.slots.includes(slot))));

    const byOption = new Map<string, Hit[]>();
    for (const h of forSlot) if (h.option) byOption.set(h.option, [...(byOption.get(h.option) ?? []), h]);
    let candidates: (Candidate & { keys: Set<string> })[] = [...byOption].map(([option, optionHits]) => {
      const clues = optionHits.map((h) => h.clue);
      const keys = new Set(optionHits.map((h) => h.key));
      return { option, name: index.optionsById.get(option)?.name ?? option, confidence: confidenceOf(clues, keys), clues, keys };
    });
    candidates.sort((a, b) => RANK[b.confidence] - RANK[a.confidence] || b.keys.size - a.keys.size || a.option.localeCompare(b.option));

    const unlistedNames = new Map<string, Clue[]>();
    for (const h of forSlot) if (h.unlisted) unlistedNames.set(h.unlisted, [...(unlistedNames.get(h.unlisted) ?? []), h.clue]);
    const unlisted = [...unlistedNames].map(([name, clues]) => ({ name, clues }));

    const top = candidates[0] ? RANK[candidates[0].confidence] : 0;
    // A contender at the top level whose clues are all shared with a better-supported one isn't a rival.
    const atTop = candidates.filter((c) => RANK[c.confidence] === top);
    const contenders = atTop.filter((c) => !atTop.some((o) => o !== c && o.keys.size > c.keys.size && [...c.keys].every((k) => o.keys.has(k))));
    const outward = (c: Candidate & { keys: Set<string> }): Candidate => ({ option: c.option, name: c.name, confidence: c.confidence, clues: c.clues });
    candidates = [...contenders, ...candidates.filter((c) => !contenders.includes(c))];

    if (!candidates.length) return { slot, label, status: "not_found", candidates: [], unlisted };
    const best = contenders[0];
    if (contenders.length === 1 && best.confidence !== "low") {
      return { slot, label, status: "found", option: best.option, confidence: best.confidence, candidates: candidates.map(outward), unlisted };
    }
    const question =
      contenders.length > 1
        ? `${list(contenders.map((c) => c.name))} could each be this project's ${label.toLowerCase()}. Which one does it use?`
        : `Does this project use ${best.name} for ${label.toLowerCase()}? The only clue is ${best.clues[0].what} in ${best.clues[0].file}.`;
    return { slot, label, status: "question", candidates: candidates.map(outward), question, unlisted };
  });
  return { slots, truncated: reading.truncated };
}

/** The options a proposal picked, by part. */
export function proposedParts(proposal: RepoProposal): Partial<Record<SlotId, string>> {
  return Object.fromEntries(proposal.slots.filter((s) => s.status === "found" && s.option).map((s) => [s.slot, s.option!]));
}

export class RepoPlanError extends Error {}

/**
 * The plan a proposal makes. Found parts are pinned; `choices` answers questions or overrides a
 * part ("" keeps it empty). The answers that each pinned part implies are set ("Saves what people
 * create" for a database), and any part those answers need that nothing filled stays empty, so
 * StackWise doesn't pick a service the project doesn't use.
 */
export function planFromProposal(
  index: CatalogIndex,
  proposal: RepoProposal,
  options: { appName: string; description?: string; choices?: Partial<Record<SlotId, string>> },
): SharedPlan {
  const pinned: Partial<Record<SlotId, string>> = { ...proposedParts(proposal) };
  const problems: string[] = [];
  for (const [slot, id] of Object.entries(options.choices ?? {}) as [SlotId, string][]) {
    if (id === "") {
      delete pinned[slot];
      continue;
    }
    const option = index.optionsById.get(id);
    if (!option) problems.push(`There's no option "${id}".`);
    else if (!option.slots.includes(slot)) problems.push(`${option.name} can't fill ${slot}; it fits ${option.slots.join(" or ")}.`);
    else pinned[slot] = id;
  }
  if (problems.length) throw new RepoPlanError(problems.join(" "));

  const answers: SharedPlan["answers"] = {};
  for (const need of index.catalog.needs) if (need.adds_slots[0] && pinned[need.adds_slots[0]]) answers[need.id] = "yes";
  const plan: SharedPlan = {
    v: 1,
    appName: options.appName.trim().slice(0, 200) || "Untitled app",
    description: (options.description ?? "").slice(0, 5000),
    features: "",
    answers,
    size: "up_to_100",
    priority: "spend_zero",
    builderId: "claude-code",
    pinned,
    notes: {},
  };
  for (const slot of neededSlots(index, { answers, size: plan.size, priority: plan.priority })) if (!pinned[slot]) plan.pinned[slot] = "";
  return plan;
}

/** One line per part, for a person or an agent reading the result. */
export function proposalLines(proposal: RepoProposal): string[] {
  const at = (c: Clue) => `${c.what} in ${c.file}${c.line ? `:${c.line}` : ""}`;
  return proposal.slots.map((s) => {
    if (s.status === "found") {
      const c = s.candidates[0];
      return `${s.label}: ${c.name} (${s.confidence}), from ${c.clues.slice(0, 3).map(at).join("; ")}.`;
    }
    const extra = s.unlisted.length ? ` Seen, with no StackWise option: ${s.unlisted.map((u) => `${u.name} (${at(u.clues[0])})`).join(", ")}.` : "";
    if (s.status === "question") return `${s.label}: not picked. ${s.question}${extra}`;
    return `${s.label}: not found.${extra}`;
  });
}

const clueText = (c: Clue) => `${c.what} in ${c.file}${c.line ? `:${c.line}` : ""}`;

/** The proposal in the compact shape an agent reads: found parts with evidence, questions, what wasn't found. */
export function proposalSummary(proposal: RepoProposal) {
  const candidate = (c: Candidate) => ({ option: c.option, name: c.name, confidence: c.confidence, evidence: c.clues.slice(0, 4).map(clueText) });
  return {
    found: proposal.slots
      .filter((s) => s.status === "found")
      .map((s) => ({ part: s.slot, option: s.option!, name: s.candidates[0].name, confidence: s.confidence!, evidence: s.candidates[0].clues.slice(0, 4).map(clueText) })),
    questions: proposal.slots.filter((s) => s.status === "question").map((s) => ({ part: s.slot, question: s.question!, candidates: s.candidates.map(candidate) })),
    not_found: proposal.slots.filter((s) => s.status === "not_found").map((s) => s.slot),
    unlisted: proposal.slots.flatMap((s) => s.unlisted.map((u) => ({ part: s.slot, name: u.name, evidence: u.clues.slice(0, 2).map(clueText) }))),
    ...(proposal.truncated ? { truncated: "The folder has more files than StackWise reads; something may be missing." } : {}),
  };
}
