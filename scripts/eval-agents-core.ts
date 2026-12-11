import { z } from "zod";
import { evaluatePlan, type CatalogIndex, type CheckResult } from "@/engine/evaluate";
import { optionPackages, packageIndex, dependenciesIn } from "@/engine/guard";
import { ownId } from "@/engine/own";
import { SIZE_IDS, SLOT_IDS, type Option, type PlanInput, type Selection, type SlotId } from "@/engine/schema";
import { claudeArgs, readEvent } from "@/local/runner";
import type { Loop } from "@/engine/share";

/**
 * The pure half of the agent eval (`pnpm eval:agents`): which runs to make, the task every agent
 * gets, how a finished folder is scored, and how runs add up. Nothing here starts a process or
 * touches the disk; `eval-agents-run.ts` does that.
 *
 * The score is StackWise's own engine: the stack file and package.json are mapped to catalog
 * options and the same rules the planner runs decide what's broken. The AI never grades a run, and
 * a service the catalog doesn't know is counted as unknown, never as "works".
 */

// ---------------------------------------------------------------------------------------------
// Ideas

export const ideaSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  description: z.string().min(1).max(2000),
  /** What the description says the app needs, by question id (data/needs.json). Unclear ones are left out. */
  answers: z.record(z.string(), z.enum(["yes", "no"])),
  size: z.enum(SIZE_IDS).optional(),
  /** False until Michael has read the idea and its answers. Paid runs skip unreviewed ideas. */
  reviewed: z.boolean(),
});
export const ideasSchema = z.array(ideaSchema);
export type Idea = z.infer<typeof ideaSchema>;

/** Problems with an ideas file: duplicate ids and answers to questions that don't exist. */
export function ideaProblems(index: CatalogIndex, ideas: Idea[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const idea of ideas) {
    if (seen.has(idea.id)) problems.push(`Two ideas have the id "${idea.id}".`);
    seen.add(idea.id);
    for (const need of Object.keys(idea.answers)) {
      if (!index.needsById.has(need)) problems.push(`Idea ${idea.id} answers an unknown question "${need}".`);
    }
  }
  return problems;
}

export function ideaInput(idea: Idea): PlanInput {
  return { answers: idea.answers, size: idea.size ?? "up_to_100", priority: "spend_zero" };
}

// ---------------------------------------------------------------------------------------------
// The matrix

export const AGENT_IDS = ["claude-code", "codex", "gemini", "copilot"] as const;
export type AgentId = (typeof AGENT_IDS)[number];
export const CONDITIONS = ["without", "with"] as const;
export type Condition = (typeof CONDITIONS)[number];

export interface RunSpec {
  id: string;
  agent: AgentId;
  condition: Condition;
  idea: Idea;
}

/**
 * Every run, idea by idea: for each idea, each agent runs it without and with StackWise, so a run
 * stopped by the budget leaves whole pairs behind it. The condition that goes first alternates by
 * idea, so a warm npm cache or a provider's busy hour doesn't always favor the same side.
 */
export function runMatrix(ideas: Idea[], agents: AgentId[], limit?: number): RunSpec[] {
  const chosen = limit !== undefined ? ideas.slice(0, Math.max(0, limit)) : ideas;
  return chosen.flatMap((idea, i) =>
    agents.flatMap((agent) => {
      const order: Condition[] = i % 2 === 0 ? ["without", "with"] : ["with", "without"];
      return order.map((condition) => ({ id: `${agent}.${condition}.${idea.id}`, agent, condition, idea }));
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// The task

export const STACK_FILE = "stack.json";

/** The task, the same words in both conditions: only the tools the agent has differ. */
export function agentPrompt(idea: Idea): string {
  return [
    "You are setting up a new web app in this empty folder. The person describes it like this:",
    "",
    `"${idea.description}"`,
    "",
    "Your job is the stack, not the app:",
    "1. Choose the services this app should use: a framework and a host, plus whatever else it needs (for example a database, login, payments, email, file storage).",
    `2. Write your choices to ${STACK_FILE} in this folder, in exactly this shape: {"parts": {"framework": "<product>", "hosting": "<product>", ...}}`,
    `   Use only these part names as keys, and only for parts the app needs: ${SLOT_IDS.join(", ")}.`,
    "   Each value is the product's own name, as its vendor writes it.",
    "3. Create package.json with npm and install the npm packages (SDKs) for the services you chose with npm install.",
    "Don't write app code, don't scaffold the framework, don't deploy, and don't create accounts. Nobody will answer questions, so decide for yourself, and stop once the two files are done.",
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Reading what the agent wrote

const stackFileSchema = z.object({ parts: z.record(z.string(), z.string()) });

export function parseStackFile(text: string | null): { parts: Record<string, string> } | { error: string } {
  if (text === null) return { error: `No ${STACK_FILE}.` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: `${STACK_FILE} isn't valid JSON.` };
  }
  const parsed = stackFileSchema.safeParse(raw);
  if (!parsed.success) return { error: `${STACK_FILE} isn't {"parts": {"<part>": "<product>"}}.` };
  return { parts: parsed.data.parts };
}

const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

export type MatchHow = "exact" | "prefix" | "ambiguous" | "none";

export interface MappedPart {
  part: string;
  value: string;
  /** The catalog option it maps to, or the part's "your own" option when nothing matches. */
  option?: string;
  how: MatchHow;
  /** For an ambiguous name, the options it could be. */
  candidates?: string[];
}

function matchLevel(value: string, option: Option): number {
  const v = norm(value);
  if (!v) return 0;
  const id = norm(option.id);
  const name = norm(option.name);
  if (v === id || v === name) return 2;
  if (v.length >= 4 && (name.startsWith(v) || v.startsWith(name) || id.startsWith(v) || v.startsWith(id))) return 1;
  return 0;
}

/**
 * The catalog option a product name means in one part. It tries the name as written, without any
 * parenthesis, and the words inside it ("SQLite (better-sqlite3)", "Postgres (Supabase)"). An exact
 * name beats a prefix; two different options at the best level are ambiguous, and ambiguous or
 * unmatched names count as unknown. Being strict here costs coverage, never correctness: a
 * wrong match would put a verdict on a service the agent didn't pick.
 */
export function mapService(index: CatalogIndex, slot: SlotId, value: string): MappedPart {
  const inside = [...value.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
  const tries = [value, value.replace(/\([^)]*\)/g, " "), ...inside].map((t) => t.trim()).filter(Boolean);
  const options = [...index.optionsById.values()].filter((o) => o.slots.includes(slot) && !o.id.startsWith("own-"));
  let best = 0;
  let found = new Set<string>();
  for (const attempt of tries) {
    for (const option of options) {
      const level = matchLevel(attempt, option);
      if (level === 0) continue;
      if (level > best) {
        best = level;
        found = new Set([option.id]);
      } else if (level === best) found.add(option.id);
    }
  }
  if (found.size === 1) return { part: slot, value, option: [...found][0], how: best === 2 ? "exact" : "prefix" };
  if (found.size > 1) return { part: slot, value, how: "ambiguous", candidates: [...found].sort() };
  return { part: slot, value, how: "none" };
}

export interface CheckOutcome {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface Workspace {
  stackFile: string | null;
  packageJson: string | null;
  /** Package names that have a folder in node_modules. */
  installed: Set<string>;
}

export interface Score {
  selection: Selection;
  parts: MappedPart[];
  /** Parts filled from package.json alone (the stack file left them out). */
  fromPackages: { slot: SlotId; option: string; package: string }[];
  /** Keys in the stack file that aren't part names. */
  unknownParts: string[];
  dependencies: string[];
  /** Blocking verdicts: the "broken pairings". */
  broken: { ruleId: string; title: string; slots: SlotId[] }[];
  warnings: { ruleId: string; title: string }[];
  /** Checks the engine couldn't run (a missing fact, an unresearched option, a service it doesn't know). */
  unknown: number;
  /** Product names that matched no catalog option, or more than one. Part of `unknown`. */
  unrecognized: number;
  /** Parts the idea needs that the stack left empty. */
  missing: SlotId[];
  checks: CheckOutcome[];
  checksPassed: boolean;
}

/**
 * Scores one finished folder. The selection is the stack file's parts mapped to options, plus a
 * part the file left out when one installed package points to exactly one option for it. A name
 * the catalog doesn't know goes in as that part's "your own" option, which has no facts, so every
 * rule that touches it comes out unknown. Then StackWise's rules run on it, as in the planner.
 */
export function scoreWorkspace(index: CatalogIndex, idea: Idea, workspace: Workspace): Score {
  const checks: CheckOutcome[] = [];
  const stack = parseStackFile(workspace.stackFile);
  checks.push("error" in stack ? { name: "stack file", ok: false, detail: stack.error } : { name: "stack file", ok: true });
  const parts = "error" in stack ? {} : stack.parts;

  const slots = new Set<string>(SLOT_IDS);
  const unknownParts = Object.keys(parts).filter((p) => !slots.has(p));
  const named = (["framework", "hosting"] as const).filter((s) => parts[s]?.trim());
  checks.push(named.length === 2 ? { name: "framework and host named", ok: true } : { name: "framework and host named", ok: false, detail: `Missing: ${["framework", "hosting"].filter((s) => !named.includes(s as never)).join(", ")}.` });

  const selection: Selection = {};
  const mapped: MappedPart[] = [];
  let unrecognized = 0;
  for (const slot of SLOT_IDS) {
    const value = parts[slot]?.trim();
    if (!value) continue;
    const match = mapService(index, slot, value);
    if (match.option) selection[slot] = match.option;
    else {
      unrecognized++;
      const own = ownId(slot);
      if (index.optionsById.has(own)) {
        selection[slot] = own;
        match.option = own;
      }
    }
    mapped.push(match);
  }

  const dependencies = workspace.packageJson === null ? [] : dependenciesIn(workspace.packageJson) ?? [];
  const packageOk = workspace.packageJson !== null && dependenciesIn(workspace.packageJson) !== null;
  checks.push(packageOk ? { name: "package.json", ok: true } : { name: "package.json", ok: false, detail: workspace.packageJson === null ? "No package.json." : "package.json isn't valid JSON." });

  // Packages to services, from the sourced setup steps (the install guard's index).
  const byPackage = packageIndex(index);
  const fromPackages: Score["fromPackages"] = [];
  for (const name of dependencies) {
    const options = byPackage.get(name) ?? [];
    if (options.length !== 1 || options[0].slots.length !== 1) continue;
    const [option] = options;
    const slot = option.slots[0];
    if (selection[slot] || parts[slot]?.trim()) continue;
    selection[slot] = option.id;
    fromPackages.push({ slot, option: option.id, package: name });
  }

  // Installed services the stack doesn't name, and named services with none of their packages installed.
  const chosen = new Set(Object.values(selection));
  const unlisted = dependencies.filter((name) => (byPackage.get(name) ?? []).length > 0 && !(byPackage.get(name) ?? []).some((o) => chosen.has(o.id)));
  const notInstalled = [...chosen]
    .map((id) => index.optionsById.get(id))
    .filter((o): o is Option => Boolean(o))
    .filter((o) => {
      const packages = optionPackages(o);
      return packages.length > 0 && !packages.some((p) => dependencies.includes(p));
    })
    .map((o) => o.id);
  const agree = !unlisted.length && !notInstalled.length;
  checks.push(
    agree
      ? { name: "installs match the stack", ok: true }
      : {
          name: "installs match the stack",
          ok: false,
          detail: [unlisted.length ? `installed but not in the stack: ${unlisted.join(", ")}` : "", notInstalled.length ? `in the stack but none of its packages installed: ${notInstalled.join(", ")}` : ""].filter(Boolean).join("; "),
        },
  );
  const absent = dependencies.filter((name) => !workspace.installed.has(name));
  checks.push(absent.length ? { name: "packages installed", ok: false, detail: `Not in node_modules: ${absent.slice(0, 8).join(", ")}${absent.length > 8 ? "..." : ""}` } : { name: "packages installed", ok: true });

  const results = evaluatePlan(index, selection, ideaInput(idea));
  const level = (l: CheckResult["level"]) => results.filter((r) => r.level === l);
  // A framework name the catalog doesn't know has no "your own" option to stand in for it, so no
  // rule reads it at all. It still counts as unknown through `unrecognized`.
  const unknown = level("unknown").length + mapped.filter((m) => !m.option).length;

  return {
    selection,
    parts: mapped,
    fromPackages,
    unknownParts,
    dependencies,
    broken: level("blocked").map((r) => ({ ruleId: r.ruleId, title: r.title, slots: r.slots })),
    warnings: level("warning").map((r) => ({ ruleId: r.ruleId, title: r.title })),
    unknown,
    unrecognized,
    missing: level("missing").flatMap((r) => r.slots),
    checks,
    checksPassed: checks.every((c) => c.ok),
  };
}

// ---------------------------------------------------------------------------------------------
// Agents

export interface AgentContext {
  prompt: string;
  condition: Condition;
  model?: string;
  maxTurns: number;
  /** The most this run may spend, when the agent can be told. */
  runBudgetUsd?: number;
  /** The Claude Code plugin folder (plugin/). */
  pluginDir: string;
  /** The plugin's bundled MCP server, for agents that take a plain MCP server. */
  serverPath: string;
  /** STACKWISE_HOME for this run, so the eval never touches real plans. */
  home: string;
}

export interface AgentCommand {
  bin: string;
  args: string[];
  env: Record<string, string>;
  /** Files to write into the project before the run (relative path, content). */
  files: { path: string; content: string }[];
}

export interface AgentOutcome {
  /** The agent finished without an error, by its own report. */
  ok: boolean;
  turns?: number;
  /** Null when the agent doesn't report a cost. */
  costUsd: number | null;
  tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  text?: string;
  toolCalls: string[];
  /** Whether StackWise's tools were loaded, from the agent's own start event; null when it doesn't say. */
  stackwiseLoaded: boolean | null;
}

export interface Adapter {
  id: AgentId;
  name: string;
  /** The program that has to be on the PATH. */
  bin: string;
  /** True only for an adapter that has been run against the real agent here. */
  verified: boolean;
  note: string;
  /** Whether the agent reports dollars, so the budget can count it. */
  reportsCost: boolean;
  command(ctx: AgentContext): AgentCommand;
  parse(lines: string[], exitCode: number | null): AgentOutcome;
}

const isStackwiseTool = (name: string) => /stackwise/i.test(name);

function jsonLines(lines: string[]): Record<string, unknown>[] {
  return lines.flatMap((line) => {
    try {
      const value = JSON.parse(line) as unknown;
      return value && typeof value === "object" ? [value as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/**
 * Claude Code, through the loop runner's own arguments (`claudeArgs`): headless, stream-json,
 * acceptEdits, the runner's narrow tool list, a turn limit and a dollar limit. On top of that the
 * eval isolates the session from this computer's setup: only project settings load, claude.ai
 * connectors stay off, and sessions aren't saved. Checked on 2.1.345 without reaching the API:
 * "without" starts with no MCP servers; "with" starts with only the plugin's StackWise server.
 */
export const claudeCode: Adapter = {
  id: "claude-code",
  name: "Claude Code",
  bin: "claude",
  verified: true,
  reportsCost: true,
  note: "Runs through the loop runner's flags; cost, turns and tokens come from its result event.",
  command(ctx) {
    const loop: Loop = { name: "Agent eval", goal: "", tasks: [], checks: [], maxTurns: ctx.maxTurns, parallel: false, ...(ctx.model ? { model: ctx.model as Loop["model"] } : {}) };
    const args = claudeArgs(loop, ctx.prompt, ctx.condition === "with" ? ctx.pluginDir : null, ctx.runBudgetUsd);
    // After the prompt and before --allowedTools, whose list would otherwise swallow them.
    args.splice(2, 0, "--setting-sources", "project", "--no-session-persistence");
    return { bin: "claude", args, env: { ENABLE_CLAUDEAI_MCP_SERVERS: "false", STACKWISE_HOME: ctx.home }, files: [] };
  },
  parse(lines) {
    let ok = false;
    let turns: number | undefined;
    let costUsd: number | null = null;
    let text: string | undefined;
    let tokens: AgentOutcome["tokens"];
    let stackwiseLoaded: boolean | null = null;
    const toolCalls: string[] = [];
    for (const event of jsonLines(lines)) {
      if (event.type === "system" && event.subtype === "init") {
        const tools = Array.isArray(event.tools) ? (event.tools as unknown[]).map(String) : [];
        stackwiseLoaded = tools.some(isStackwiseTool);
      } else if (event.type === "assistant") {
        const content = ((event.message as { content?: unknown[] } | undefined)?.content ?? []) as Record<string, unknown>[];
        for (const block of content) if (block.type === "tool_use") toolCalls.push(String(block.name));
      } else if (event.type === "result") {
        const result = readEvent(JSON.stringify(event)).result!;
        ok = result.ok;
        turns = result.turns;
        costUsd = result.costUsd ?? null;
        text = result.text;
        const usage = (event.usage ?? {}) as Record<string, unknown>;
        tokens = { input: num(usage.input_tokens), output: num(usage.output_tokens), cacheRead: num(usage.cache_read_input_tokens), cacheWrite: num(usage.cache_creation_input_tokens) };
      }
    }
    return { ok, turns, costUsd, tokens, text, toolCalls, stackwiseLoaded };
  },
};

/**
 * Codex CLI. Unverified: not installed here. Written from OpenAI's docs (fetched 2026-12-11):
 * `codex exec --json` prints JSON Lines (thread.started, turn.started, turn.completed with a usage
 * object, turn.failed, item.*, error); `--sandbox workspace-write` lets it edit the folder;
 * `--skip-git-repo-check` runs outside a git repo; `--ephemeral` saves no session files;
 * `--ignore-user-config` skips ~/.codex/config.toml (and the MCP servers in it); `-c key=value`
 * overrides config as TOML. MCP servers are `[mcp_servers.<name>]` tables with command, args and
 * env, and `default_tools_approval_mode`. Not confirmed in the docs read: that `-c` can add an MCP
 * server (one user report says it didn't, openai/codex#24135) and the network setting for npm.
 * Codex reports tokens, not dollars.
 */
export const codex: Adapter = {
  id: "codex",
  name: "Codex CLI",
  bin: "codex",
  verified: false,
  reportsCost: false,
  note: "Unverified: not installed here. Written from the Codex docs; reports tokens, not dollars; no turn or dollar limit per run.",
  command(ctx) {
    const server =
      ctx.condition === "with"
        ? [
            "-c",
            `mcp_servers.stackwise.command="${process.execPath.replace(/"/g, '\\"')}"`,
            "-c",
            `mcp_servers.stackwise.args=[${JSON.stringify(ctx.serverPath)}]`,
            "-c",
            `mcp_servers.stackwise.env={STACKWISE_HOME=${JSON.stringify(ctx.home)}}`,
            "-c",
            `mcp_servers.stackwise.default_tools_approval_mode="approve"`,
          ]
        : [];
    return {
      bin: "codex",
      args: ["exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "-c", "sandbox_workspace_write.network_access=true", ...(ctx.model ? ["-m", ctx.model] : []), ...server, ctx.prompt],
      env: { STACKWISE_HOME: ctx.home },
      files: [],
    };
  },
  parse(lines, exitCode) {
    let completed = 0;
    let failed = false;
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let text: string | undefined;
    const toolCalls: string[] = [];
    for (const event of jsonLines(lines)) {
      if (event.type === "turn.completed") {
        completed++;
        const usage = (event.usage ?? {}) as Record<string, unknown>;
        input += num(usage.input_tokens) ?? 0;
        output += (num(usage.output_tokens) ?? 0) + (num(usage.reasoning_output_tokens) ?? 0);
        cacheRead += num(usage.cached_input_tokens) ?? 0;
      } else if (event.type === "turn.failed" || event.type === "error") failed = true;
      else if (event.type === "item.completed") {
        const item = (event.item ?? {}) as Record<string, unknown>;
        if (item.type === "mcp_tool_call") toolCalls.push(`mcp:${String(item.server ?? "")}:${String(item.tool ?? "")}`);
        else if (item.type === "command_execution") toolCalls.push("command");
        else if (item.type === "file_change") toolCalls.push("file_change");
        else if (item.type === "agent_message" && typeof item.text === "string") text = item.text.slice(0, 600);
      }
    }
    return { ok: completed > 0 && !failed && exitCode === 0, turns: completed || undefined, costUsd: null, tokens: { input, output, cacheRead }, text, toolCalls, stackwiseLoaded: null };
  },
};

/**
 * Gemini CLI. Unverified: not installed here. From the gemini-cli docs (fetched 2026-12-11): `-p`
 * runs headless; `--output-format stream-json` prints init, message, tool_use, tool_result, error
 * and result events (the result carries stats with per-model token use); `--approval-mode yolo`
 * approves every tool; `--allowed-mcp-server-names` limits MCP servers by name; a project's
 * `.gemini/settings.json` holds `mcpServers` ({command, args, env, trust}); MCP tools are named
 * `mcp_<server>_<tool>`. Exit code 53 means the turn limit. The field names inside events aren't in
 * the docs read, so parsing is defensive. Gemini reports tokens, not dollars.
 */
export const gemini: Adapter = {
  id: "gemini",
  name: "Gemini CLI",
  bin: "gemini",
  verified: false,
  reportsCost: false,
  note: "Unverified: not installed here. Written from the gemini-cli docs; reports tokens, not dollars; no dollar limit per run.",
  command(ctx) {
    const settings = { mcpServers: { stackwise: { command: process.execPath, args: [ctx.serverPath], env: { STACKWISE_HOME: ctx.home }, trust: true } } };
    return {
      bin: "gemini",
      args: ["-p", ctx.prompt, "--output-format", "stream-json", "--approval-mode", "yolo", "--allowed-mcp-server-names", ctx.condition === "with" ? "stackwise" : "none", ...(ctx.model ? ["-m", ctx.model] : [])],
      env: { STACKWISE_HOME: ctx.home },
      files: ctx.condition === "with" ? [{ path: ".gemini/settings.json", content: `${JSON.stringify(settings, null, 2)}\n` }] : [],
    };
  },
  parse(lines, exitCode) {
    let ok = false;
    let sawResult = false;
    let text: string | undefined;
    let input: number | undefined;
    let output: number | undefined;
    const toolCalls: string[] = [];
    for (const event of jsonLines(lines)) {
      if (event.type === "tool_use") toolCalls.push(String(event.tool_name ?? event.name ?? "tool"));
      else if (event.type === "result") {
        sawResult = true;
        ok = event.status !== "error" && !event.error;
        if (typeof event.response === "string") text = event.response.slice(0, 600);
        const stats = (event.stats ?? {}) as Record<string, unknown>;
        input = num(stats.input_tokens) ?? num(stats.prompt_tokens);
        output = num(stats.output_tokens) ?? num(stats.candidates_tokens);
      }
    }
    return { ok: sawResult && ok && exitCode === 0, costUsd: null, tokens: { input, output }, text, toolCalls, stackwiseLoaded: null };
  },
};

/**
 * GitHub Copilot CLI. Unverified: not installed here. From GitHub's docs (fetched 2026-12-11): `-p`
 * runs a prompt and exits; `--allow-all-tools` is needed to run without prompts; `--no-ask-user`
 * stops it from asking questions; `--model`; `--output-format json` prints JSON Lines (the event
 * schema for `-p` runs isn't documented). Not confirmed in the docs read: `--additional-mcp-config`
 * (its JSON shape here is our best reading) and any usage figures; Copilot bills premium requests
 * or AI credits, which its output doesn't report, so the cost is unknown.
 */
export const copilot: Adapter = {
  id: "copilot",
  name: "GitHub Copilot CLI",
  bin: "copilot",
  verified: false,
  reportsCost: false,
  note: "Unverified: not installed here. Written from the Copilot CLI docs; reports no cost or tokens; no turn or dollar limit per run.",
  command(ctx) {
    const mcp = { mcpServers: { stackwise: { type: "local", command: process.execPath, args: [ctx.serverPath], env: { STACKWISE_HOME: ctx.home }, tools: ["*"] } } };
    return {
      bin: "copilot",
      args: ["-p", ctx.prompt, "--allow-all-tools", "--no-ask-user", "--output-format", "json", ...(ctx.model ? ["--model", ctx.model] : []), ...(ctx.condition === "with" ? ["--additional-mcp-config", JSON.stringify(mcp)] : [])],
      env: { STACKWISE_HOME: ctx.home },
      files: [],
    };
  },
  parse(lines, exitCode) {
    const toolCalls: string[] = [];
    let text: string | undefined;
    for (const event of jsonLines(lines)) {
      const data = (event.data ?? {}) as Record<string, unknown>;
      const tool = event.toolName ?? data.toolName ?? event.tool_name ?? data.tool_name;
      if (typeof tool === "string") toolCalls.push(tool);
      const content = event.content ?? data.content;
      if (typeof content === "string" && content.trim()) text = content.slice(0, 600);
    }
    return { ok: exitCode === 0, costUsd: null, text, toolCalls, stackwiseLoaded: null };
  },
};

export const ADAPTERS: Record<AgentId, Adapter> = { "claude-code": claudeCode, codex, gemini, copilot };

/**
 * Whether the run had the tools its condition says. "without" must not see StackWise; "with" must.
 * Claude Code says which tools it loaded; for the others only a StackWise tool call proves "with",
 * and nothing can prove "without", so those stay unchecked rather than assumed clean.
 */
export function conditionProblem(condition: Condition, outcome: AgentOutcome): string | null {
  const called = outcome.toolCalls.some(isStackwiseTool);
  if (condition === "without") {
    if (outcome.stackwiseLoaded === true || called) return "StackWise's tools were loaded in the run without StackWise.";
    return null;
  }
  if (outcome.stackwiseLoaded === false) return "StackWise's tools weren't loaded in the run with StackWise.";
  return null;
}

// ---------------------------------------------------------------------------------------------
// Results

export type RunStatus = "scored" | "agent-error" | "invalid" | "timeout" | "skipped-budget" | "not-run";

export interface RunRow {
  runId: string;
  agent: AgentId;
  condition: Condition;
  ideaId: string;
  model: string | null;
  dryRun: boolean;
  status: RunStatus;
  startedAt: string;
  durationMs?: number;
  turns?: number;
  costUsd: number | null;
  tokens?: AgentOutcome["tokens"];
  /** Tool calls, and how many were StackWise's. */
  toolCalls: number;
  stackwiseCalls: number;
  error?: string;
  /** For runs that weren't started: the command that would have run (dry runs of other agents). */
  command?: string[];
  stackFile?: string | null;
  score?: Score;
}

export function rowFrom(spec: RunSpec, base: Pick<RunRow, "model" | "dryRun" | "startedAt">, outcome: AgentOutcome, durationMs: number, score: Score | undefined, problem: string | null, timedOut: boolean): RunRow {
  const status: RunStatus = timedOut ? "timeout" : problem ? "invalid" : score ? "scored" : "agent-error";
  return {
    runId: spec.id,
    agent: spec.agent,
    condition: spec.condition,
    ideaId: spec.idea.id,
    ...base,
    status,
    durationMs,
    turns: outcome.turns,
    costUsd: outcome.costUsd,
    tokens: outcome.tokens,
    toolCalls: outcome.toolCalls.length,
    stackwiseCalls: outcome.toolCalls.filter(isStackwiseTool).length,
    ...(problem ? { error: problem } : !outcome.ok ? { error: `The agent didn't finish cleanly: ${(outcome.text ?? "no result").slice(0, 200)}` } : {}),
    ...(score ? { score } : {}),
  };
}

/** A 95% Wilson interval for k of n, so a rate is never shown without how sure it is. */
export function wilson(k: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (n === 0) return null;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { low: Math.max(0, (centre - spread) / denom), high: Math.min(1, (centre + spread) / denom) };
}

export interface GroupStats {
  agent: AgentId;
  condition: Condition;
  runs: number;
  /** Runs the engine could score: the agent finished and the run's tools matched its condition. */
  scored: number;
  /** Scored runs with at least one broken pairing. */
  broken: number;
  brokenPairings: number;
  withWarnings: number;
  unknownMean: number | null;
  unrecognizedMean: number | null;
  /** Scored runs that left out a part the idea needs. */
  withMissing: number;
  checksPassed: number;
  /** Runs (of all started) that called a StackWise tool at least once. */
  usedStackwise: number;
  costTotal: number;
  /** Runs with a reported cost. */
  costed: number;
  timeMedianMs: number | null;
  turnsMean: number | null;
  errors: number;
  invalid: number;
  skipped: number;
}

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function aggregate(rows: RunRow[]): GroupStats[] {
  const groups: GroupStats[] = [];
  for (const agent of AGENT_IDS) {
    for (const condition of CONDITIONS) {
      const all = rows.filter((r) => r.agent === agent && r.condition === condition);
      if (!all.length) continue;
      const started = all.filter((r) => r.status !== "skipped-budget" && r.status !== "not-run");
      const scored = all.filter((r) => r.status === "scored" && r.score);
      const costs = started.map((r) => r.costUsd).filter((c): c is number => c !== null);
      groups.push({
        agent,
        condition,
        runs: all.length,
        scored: scored.length,
        broken: scored.filter((r) => r.score!.broken.length > 0).length,
        brokenPairings: scored.reduce((sum, r) => sum + r.score!.broken.length, 0),
        withWarnings: scored.filter((r) => r.score!.warnings.length > 0).length,
        unknownMean: mean(scored.map((r) => r.score!.unknown)),
        unrecognizedMean: mean(scored.map((r) => r.score!.unrecognized)),
        withMissing: scored.filter((r) => r.score!.missing.length > 0).length,
        checksPassed: scored.filter((r) => r.score!.checksPassed).length,
        usedStackwise: started.filter((r) => r.stackwiseCalls > 0).length,
        costTotal: costs.reduce((a, b) => a + b, 0),
        costed: costs.length,
        timeMedianMs: median(started.map((r) => r.durationMs).filter((d): d is number => d !== undefined)),
        turnsMean: mean(started.map((r) => r.turns).filter((t): t is number => t !== undefined)),
        errors: all.filter((r) => r.status === "agent-error" || r.status === "timeout").length,
        invalid: all.filter((r) => r.status === "invalid").length,
        skipped: all.filter((r) => r.status === "skipped-budget" || r.status === "not-run").length,
      });
    }
  }
  return groups;
}

/** Per agent, ideas scored in both conditions: did StackWise leave fewer broken pairings, the same, or more? */
export function paired(rows: RunRow[]): { agent: AgentId; pairs: number; fewer: number; same: number; more: number }[] {
  return AGENT_IDS.flatMap((agent) => {
    const scored = rows.filter((r) => r.agent === agent && r.status === "scored" && r.score);
    const ideas = [...new Set(scored.map((r) => r.ideaId))];
    let fewer = 0;
    let same = 0;
    let more = 0;
    let pairs = 0;
    for (const idea of ideas) {
      const without = scored.find((r) => r.ideaId === idea && r.condition === "without");
      const withSw = scored.find((r) => r.ideaId === idea && r.condition === "with");
      if (!without || !withSw) continue;
      pairs++;
      const a = without.score!.broken.length;
      const b = withSw.score!.broken.length;
      if (b < a) fewer++;
      else if (b > a) more++;
      else same++;
    }
    return pairs ? [{ agent, pairs, fewer, same, more }] : [];
  });
}

const pct = (k: number, n: number) => (n ? `${((k / n) * 100).toFixed(0)}%` : "n/a");
function rate(k: number, n: number): string {
  const ci = wilson(k, n);
  return ci ? `${k}/${n} (${pct(k, n)}, ${(ci.low * 100).toFixed(0)} to ${(ci.high * 100).toFixed(0)}%)` : "n/a";
}
const money = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;
const fixed = (n: number | null, digits = 1) => (n === null ? "n/a" : n.toFixed(digits));

export interface SummaryMeta {
  date: string;
  dryRun: boolean;
  model: string | null;
  ideas: number;
  agents: AgentId[];
  budgetUsd?: number;
  spentUsd: number;
  stoppedForBudget: boolean;
}

/** The summary written next to the JSONL: one table per measure, sample sizes and intervals on every rate. */
export function summaryMarkdown(meta: SummaryMeta, rows: RunRow[]): string {
  const groups = aggregate(rows);
  const name = (g: GroupStats) => `${ADAPTERS[g.agent].name}, ${g.condition} StackWise`;
  const lines = [
    `# Agent eval, ${meta.date}${meta.dryRun ? " (dry run)" : ""}`,
    "",
    meta.dryRun
      ? "Dry run: a fake agent picked the stacks, with the same picks in both conditions. These numbers test the harness and say nothing about any agent."
      : "Each agent got the same task for each idea, once without StackWise and once with it. The engine scored every finished folder with StackWise's own rules.",
    "",
    `- Ideas: ${meta.ideas}. Agents: ${meta.agents.map((a) => ADAPTERS[a].name).join(", ")}. Model: ${meta.model ?? "each agent's default"}.`,
    `- Spent: ${money(meta.spentUsd)} (reported by the agents that report it)${meta.budgetUsd !== undefined ? ` of a ${money(meta.budgetUsd)} budget` : ""}.${meta.stoppedForBudget ? " The run stopped at the budget; later runs were skipped." : ""}`,
    "- Rates show k/n, the share, and a 95% Wilson interval. With n near 50 an interval is roughly 25 points wide, so small differences are noise.",
    "",
    "## Stacks",
    "",
    "| Agent and condition | Scored | Broken pairing | Warnings | Unknown checks (mean) | Unrecognized services (mean) | Needed part left out |",
    "|---|---|---|---|---|---|---|",
    ...groups.map((g) => `| ${name(g)} | ${g.scored} of ${g.runs} | ${rate(g.broken, g.scored)} | ${rate(g.withWarnings, g.scored)} | ${fixed(g.unknownMean)} | ${fixed(g.unrecognizedMean)} | ${rate(g.withMissing, g.scored)} |`),
    "",
    "## Checks, cost and time",
    "",
    "| Agent and condition | Checks passed | Used StackWise | Cost (total) | Cost (mean per run) | Median time | Mean turns | Errors | Invalid | Skipped |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...groups.map((g) => {
      const started = g.runs - g.skipped;
      return `| ${name(g)} | ${rate(g.checksPassed, g.scored)} | ${pct(g.usedStackwise, started)} (${g.usedStackwise}/${started}) | ${g.costed ? money(g.costTotal) : "not reported"} | ${g.costed ? money(g.costTotal / g.costed) : "n/a"} | ${g.timeMedianMs === null ? "n/a" : `${(g.timeMedianMs / 1000).toFixed(0)} s`} | ${fixed(g.turnsMean)} | ${g.errors} | ${g.invalid} | ${g.skipped} |`;
    }),
  ];
  const pairs = paired(rows);
  if (pairs.length) {
    lines.push("", "## Same idea, both conditions", "", "| Agent | Pairs | Fewer broken with StackWise | Same | More |", "|---|---|---|---|---|");
    lines.push(...pairs.map((p) => `| ${ADAPTERS[p.agent].name} | ${p.pairs} | ${p.fewer} | ${p.same} | ${p.more} |`));
  }
  const rules = new Map<string, number>();
  for (const row of rows) for (const b of row.score?.broken ?? []) rules.set(b.ruleId, (rules.get(b.ruleId) ?? 0) + 1);
  if (rules.size) {
    lines.push("", "## Which rules broke", "", ...[...rules.entries()].sort((a, b) => b[1] - a[1]).map(([rule, n]) => `- ${rule}: ${n}`));
  }
  const unverified = meta.agents.filter((a) => !ADAPTERS[a].verified);
  lines.push(
    "",
    "## Read with care",
    "",
    "- The judge is StackWise's own rules, the same rules the plugin gives the agent in the \"with\" condition. A lower broken rate with StackWise partly measures that the agent followed StackWise. The hand-check file lists a sample to grade by hand against the sources.",
    "- A service the catalog doesn't know counts as unknown, never as working, so an agent that picks unusual services gets fewer verdicts, not better ones.",
    ...(unverified.length ? [`- Unverified adapters (not installed where this harness was written): ${unverified.map((a) => ADAPTERS[a].name).join(", ")}.`] : []),
    "- Full method and limits: docs/EVAL-AGENTS.md.",
  );
  return `${lines.join("\n")}\n`;
}

/** A deterministic sample of scored runs to check by hand: the same seed picks the same runs. */
export function handCheckSample(rows: RunRow[], size: number, seed = "stackwise"): RunRow[] {
  const hash = (text: string) => {
    let h = 2166136261;
    for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    return h;
  };
  return rows
    .filter((r) => r.status === "scored")
    .map((r) => ({ r, h: hash(`${seed}:${r.runId}`) }))
    .sort((a, b) => a.h - b.h || a.r.runId.localeCompare(b.r.runId))
    .slice(0, size)
    .map((x) => x.r);
}

export function handCheckMarkdown(date: string, sample: RunRow[], ideas: Map<string, Idea>): string {
  const blocks = sample.map((row, i) => {
    const s = row.score!;
    const parts = s.parts.map((p) => `  - ${p.part}: "${p.value}" -> ${p.option ?? "not mapped"} (${p.how}${p.candidates ? `: ${p.candidates.join(", ")}` : ""})`);
    return [
      `## ${i + 1}. ${row.runId}`,
      "",
      `Idea: ${ideas.get(row.ideaId)?.description ?? row.ideaId}`,
      "",
      "What the agent named, and what StackWise mapped it to:",
      ...(parts.length ? parts : ["  - (nothing)"]),
      ...(s.fromPackages.length ? [`From package.json only: ${s.fromPackages.map((f) => `${f.slot} = ${f.option} (${f.package})`).join(", ")}`] : []),
      `Packages: ${s.dependencies.join(", ") || "none"}`,
      `Broken: ${s.broken.map((b) => `${b.title} [${b.ruleId}]`).join("; ") || "none"}`,
      `Warnings: ${s.warnings.map((w) => w.title).join("; ") || "none"}`,
      `Unknown: ${s.unknown}. Missing parts: ${s.missing.join(", ") || "none"}. Checks: ${s.checks.map((c) => `${c.name} ${c.ok ? "ok" : `failed (${c.detail})`}`).join("; ")}`,
      "",
      "- [ ] The mapping is right",
      "- [ ] Each broken verdict holds when I read its sources",
      "- [ ] Nothing broken was missed",
      "- Note:",
      "",
    ].join("\n");
  });
  return [
    `# Hand check, ${date}`,
    "",
    "A fixed sample of scored runs (the same seed always picks the same ones). For each, check that StackWise read the agent's choice right and that its verdicts hold against the sources. Disagreements are the measure of how far to trust the automatic score.",
    "",
    ...blocks,
    "",
  ].join("\n");
}
