import { evaluatePlan, type CatalogIndex, type CheckResult } from "./evaluate";
import { planInput } from "./planops";
import { recommend } from "./score";
import type { Option, Selection, SlotId } from "./schema";
import type { SharedPlan } from "./share";

/**
 * The install guard: before a coding agent installs a package, StackWise checks whether the service
 * behind it fits the project's plan. It reads the same rules as the planner, so the AI still never
 * decides compatibility. It only ever stops an install for two reasons a person can check:
 *
 * - the service would be blocked by a rule next to the rest of the plan, or
 * - the service would quietly replace one the plan already picked for that part.
 *
 * Anything else (a package StackWise doesn't know, a service the plan already has, a service for a
 * part the plan leaves empty that no rule blocks) is allowed.
 */

/** Installs that run a package manager, and the words that come before package names. */
const INSTALL = /^(?:npm|pnpm|yarn|bun)\s+(?:install|i|add)\b(.*)$/;

/** Packages a setup step installs that are tools in their own right, not the service: never guarded. */
const SHARED_TOOLS = new Set(["playwright-core"]);

/** A package name: optional @scope/, then the name. Trailing punctuation from prose is stripped first. */
const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;

/** Drops a version or tag: `stripe@17` and `@scope/pkg@latest` become `stripe` and `@scope/pkg`. */
function withoutVersion(spec: string): string {
  const at = spec.indexOf("@", 1);
  return at === -1 ? spec : spec.slice(0, at);
}

/** The package names in one install command's arguments. Flags and paths are skipped. */
function namesIn(args: string): string[] {
  return args
    .split(/\s+/)
    .map((word) => word.replace(/[.,;:)]+$/, ""))
    .filter((word) => word && !word.startsWith("-"))
    .map(withoutVersion)
    .filter((word) => PACKAGE_NAME.test(word));
}

/**
 * The packages a shell command installs, across `&&`, `;` and `|` chains. `npm install` with no
 * names installs what package.json already lists, so it adds nothing to check.
 */
export function installedPackages(command: string): string[] {
  const found = command
    .split(/&&|\|\||;|\||\n/)
    .map((part) => part.trim())
    .flatMap((part) => {
      const match = INSTALL.exec(part);
      return match ? namesIn(match[1]) : [];
    });
  return [...new Set(found)];
}

/** Words that end a package list inside a sentence ("npm install openai and set its base URL"). */
const PROSE_STOP = new Set(["and", "or", "then", "to", "with", "a", "an", "the", "set", "add", "in", "into", "for", "from", "using", "run", "inside", "on", "as", "if", "plus", "via", "it", "its"]);

/** The names at the start of an install command's argument list in a sentence, up to the first ordinary word or the sentence's end. */
export function proseNames(args: string): string[] {
  const names: string[] = [];
  for (const raw of args.trim().split(/\s+/)) {
    const word = raw.replace(/[.,;:)]+$/, "");
    if (!word || PROSE_STOP.has(word.toLowerCase())) break;
    names.push(word);
    if (word !== raw) break;
  }
  return namesIn(names.join(" "));
}

/** Every package an option's setup steps install, read from the steps' own text (each step has a source). */
export function optionPackages(option: Option): string[] {
  const names = option.setup.flatMap((step) => {
    const matches = [...step.step.matchAll(/(?:npm|pnpm|yarn|bun)\s+(?:install|i|add)\s+((?:[@\w./-]+\s*)+)/g)];
    return matches.flatMap((m) => proseNames(m[1]));
  });
  return [...new Set(names)].filter((name) => !SHARED_TOOLS.has(name));
}

/** Package name to the options whose setup installs it. One SDK can serve several options (Supabase's). */
export function packageIndex(index: CatalogIndex): Map<string, Option[]> {
  const byPackage = new Map<string, Option[]>();
  for (const option of index.optionsById.values()) {
    for (const name of optionPackages(option)) byPackage.set(name, [...(byPackage.get(name) ?? []), option]);
  }
  return byPackage;
}

export interface GuardProblem {
  package: string;
  option: string;
  slot: SlotId;
  kind: "blocked" | "replaces";
  /** The plan's current pick for the part, when the install would replace it. */
  replaces?: string;
  /** Rules that block it, with their sources. */
  reasons: { title: string; fix?: string; sources: string[] }[];
}

export type GuardDecision = { decision: "allow"; checked: string[] } | { decision: "deny"; problems: GuardProblem[]; reason: string };

/** The options a plan uses: its stack plus any extras. */
function planOptions(selection: Selection, plan: SharedPlan): Set<string> {
  const ids = new Set(Object.values(selection).filter((id): id is string => Boolean(id)));
  for (const extra of Object.values(plan.extras ?? {})) if (extra?.option) ids.add(extra.option);
  return ids;
}

/** Blocking verdicts about the part the option would fill (not about an extra in it). */
function blockedBy(results: CheckResult[], slot: SlotId): GuardProblem["reasons"] {
  return results
    .filter((r) => r.level === "blocked" && r.slots.includes(slot) && !r.instance)
    .map((r) => ({ title: r.title, ...(r.fix ? { fix: r.fix } : {}), sources: r.sources ?? [] }));
}

/** Decides one install against a plan. `stack` is the plan's recommended stack when the caller has it already. */
export function guardInstall(index: CatalogIndex, plan: SharedPlan, packages: string[], stack?: Selection): GuardDecision {
  const byPackage = packageIndex(index);
  const known = packages.filter((name) => byPackage.has(name));
  if (!known.length) return { decision: "allow", checked: [] };

  const input = planInput(plan);
  const selection = stack ?? recommend(index, input, plan.pinned).selection;
  const used = planOptions(selection, plan);
  const problems: GuardProblem[] = [];

  for (const name of known) {
    const options = byPackage.get(name)!;
    // The plan already uses a service this package is for: nothing to check.
    if (options.some((o) => used.has(o.id))) continue;
    const placements = options.flatMap((option) =>
      option.slots.map((slot) => {
        const current = selection[slot];
        const results = evaluatePlan(index, { ...selection, [slot]: option.id }, input);
        const reasons = blockedBy(results, slot);
        if (reasons.length) return { package: name, option: option.id, slot, kind: "blocked" as const, reasons };
        if (current && current !== option.id) return { package: name, option: option.id, slot, kind: "replaces" as const, replaces: current, reasons: [] };
        return null;
      }),
    );
    // One clean way to place it (an empty part, no blocking rule) is enough.
    if (placements.some((p) => p === null)) continue;
    problems.push(...(placements as GuardProblem[]));
  }

  if (!problems.length) return { decision: "allow", checked: known };
  return { decision: "deny", problems, reason: denyReason(index, problems) };
}

function label(index: CatalogIndex, optionId: string): string {
  return index.optionsById.get(optionId)?.name ?? optionId;
}

/** What the agent reads when an install is stopped: what's wrong, its source, and how to go on. */
export function denyReason(index: CatalogIndex, problems: GuardProblem[]): string {
  const lines = problems.map((p) => {
    const part = index.slotsById.get(p.slot)?.label ?? p.slot;
    if (p.kind === "replaces") {
      return `${p.package} is for ${label(index, p.option)}, which would replace ${label(index, p.replaces!)} as this plan's ${part}.`;
    }
    const why = p.reasons.map((r) => `${r.title}${r.fix ? ` (fix: ${r.fix})` : ""}${r.sources.length ? ` [${r.sources.join(", ")}]` : ""}`).join("; ");
    return `${p.package} is for ${label(index, p.option)}, which StackWise's rules block as this plan's ${part}: ${why}.`;
  });
  const swaps = problems.map((p) => `"${p.slot}":"${p.option}"`);
  return [
    "StackWise stopped this install.",
    ...lines,
    `To change the stack, check it first with check_stack and swap {${[...new Set(swaps)].join(",")}}, ask the person, then record it with update_plan; the install goes through once the plan has it.`,
  ].join(" ");
}

/** Every package a package.json lists, across its dependency fields. Null when the text isn't a package.json. */
export function dependenciesIn(packageJson: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const fields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;
  const names = fields.flatMap((field) => {
    const deps = (parsed as Record<string, unknown>)[field];
    return deps && typeof deps === "object" ? Object.keys(deps) : [];
  });
  return [...new Set(names)].filter((name) => PACKAGE_NAME.test(name));
}

/**
 * Commands that change something live on a host: a production deploy, a push to a remote database,
 * a new paid project. The agent may run previews and local commands freely; these wait for the
 * person. Each entry names the host, so the reason can say what it would touch.
 */
const LIVE_COMMANDS: { host: string; what: string; test: RegExp }[] = [
  { host: "Vercel", what: "a production deploy", test: /^(?:npx\s+|pnpm\s+(?:dlx\s+)?|bunx\s+)?vercel\b(?=.*\s--prod\b)/ },
  { host: "Vercel", what: "a change to a project's environment variables", test: /^(?:npx\s+|pnpm\s+(?:dlx\s+)?|bunx\s+)?vercel\s+env\s+(?:add|rm|remove)\b/ },
  { host: "Netlify", what: "a production deploy", test: /^(?:npx\s+|pnpm\s+(?:dlx\s+)?|bunx\s+)?netlify\s+deploy\b(?=.*\s--prod\b)/ },
  { host: "Fly.io", what: "a deploy", test: /^(?:fly|flyctl)\s+deploy\b/ },
  { host: "Railway", what: "a deploy", test: /^(?:npx\s+)?railway\s+(?:up|deploy)\b/ },
  { host: "Cloudflare", what: "a deploy", test: /^(?:npx\s+|pnpm\s+(?:dlx\s+)?|bunx\s+)?wrangler\s+(?:deploy|publish|pages\s+deploy)\b/ },
  { host: "Firebase", what: "a deploy", test: /^(?:npx\s+)?firebase\s+deploy\b/ },
  { host: "Supabase", what: "a change to the remote database", test: /^(?:npx\s+|pnpm\s+(?:dlx\s+)?|bunx\s+)?supabase\s+db\s+(?:push|reset\s+--linked)\b/ },
  { host: "Supabase", what: "a new project (it can add to the bill)", test: /^(?:npx\s+|pnpm\s+(?:dlx\s+)?|bunx\s+)?supabase\s+projects\s+create\b/ },
];

export interface LiveCommand {
  host: string;
  what: string;
  command: string;
}

/** The parts of a shell command that would change something live on a host, if any. */
export function liveCommands(command: string): LiveCommand[] {
  return command
    .split(/&&|\|\||;|\||\n/)
    .map((part) => part.trim())
    .flatMap((part) => LIVE_COMMANDS.filter((entry) => entry.test.test(part)).map(({ host, what }) => ({ host, what, command: part })));
}

/** What the person reads when a live command waits for them. */
export function liveReason(found: LiveCommand[]): string {
  const lines = found.map((f) => `\`${f.command}\` is ${f.what} on ${f.host}.`);
  return ["StackWise holds commands that change something live until you say yes.", ...lines, "A preview deploy or a local run needs no approval."].join(" ");
}

/** What the guard holds for the person on one host, by the host's name as a service calls itself ("Vercel", "Supabase Database"). */
export function heldOn(serviceName: string): string[] {
  const name = serviceName.toLowerCase();
  return [...new Set(LIVE_COMMANDS.filter((c) => name.includes(c.host.toLowerCase().replace(/\.io$/, ""))).map((c) => c.what))];
}
