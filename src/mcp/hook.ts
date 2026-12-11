import fs from "node:fs";
import path from "node:path";
import type { CatalogIndex } from "@/engine/evaluate";
import { dependenciesIn, guardInstall, installedPackages, liveCommands, liveReason, type GuardDecision } from "@/engine/guard";
import { PLAN_FILE } from "@/engine/names";
import { planReport } from "@/engine/planops";
import { checkLabel, doneChecks, failReason, fingerprint, MAX_RETURNS, readState, runChecks, saveState, sessionChanged, visualCommand, type CheckRun, type Runner } from "./done";
import { projectPlanFileSchema, type ProjectPlanFile } from "./registry";
import { selectLessons, lessonLine, type Lesson } from "@/engine/lessons";
import { stackwiseHome } from "@/local/home";
import { appendOutcome, creditOutcome, planScope, readLessons } from "@/local/memory";

/**
 * The plugin's hooks. Each reads Claude Code's hook input from stdin and only acts in a project
 * with a stackwise.plan.json; anywhere else it says nothing. None of them fails a tool call by
 * crashing: an error is reported on stderr and Claude goes on.
 *
 *   guard  PreToolUse on Bash: stops installs that break the plan, holds live deploys for the person
 *   edit   PostToolUse on file edits: the same install check when package.json is edited by hand
 *   done   Stop: runs the project's checks and sends Claude back while one fails
 *   start  SessionStart: puts a short summary of the plan in front of Claude
 */

export type HookEvent = "guard" | "edit" | "done" | "start";
export const HOOK_EVENTS: HookEvent[] = ["guard", "edit", "done", "start"];

export interface HookInput {
  session_id?: string;
  tool_name?: string;
  tool_input?: { command?: string; file_path?: string };
  cwd?: string;
  stop_hook_active?: boolean;
}

type Read = (file: string) => string;
const readText: Read = (file) => fs.readFileSync(file, "utf8");

export function readPlanFile(dir: string | undefined, read: Read = readText): ProjectPlanFile | null {
  if (!dir) return null;
  try {
    return projectPlanFileSchema.parse(JSON.parse(read(path.join(dir, PLAN_FILE))));
  } catch {
    return null;
  }
}

export type GuardHookDecision = GuardDecision | { decision: "ask"; reason: string };

/** The guard's decision for one Bash call, or null to stay out of the way. Pure apart from reading the plan file. */
export function decideHook(index: CatalogIndex, input: HookInput, projectDir: string | undefined, read: Read = readText): GuardHookDecision | null {
  if (input.tool_name !== "Bash" || !input.tool_input?.command) return null;
  const command = input.tool_input.command;
  const packages = installedPackages(command);
  const live = liveCommands(command);
  if (!packages.length && !live.length) return null;
  const file = readPlanFile(projectDir ?? input.cwd, read);
  if (!file) return null;
  if (packages.length) {
    const decision = guardInstall(index, file.plan, packages);
    if (decision.decision === "deny") return decision;
  }
  if (live.length) return { decision: "ask", reason: liveReason(live) };
  return null;
}

/** Claude Code's PreToolUse output: deny or ask, with the reason the agent (or the person) reads. */
export function hookOutput(decision: GuardHookDecision | null): string {
  if (!decision || decision.decision === "allow") return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision.decision, permissionDecisionReason: decision.reason } });
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit"]);

/** After package.json is edited by hand, the packages it now lists go through the same check as an install. */
export function decideEdit(index: CatalogIndex, input: HookInput, projectDir: string | undefined, read: Read = readText): string {
  const file = input.tool_input?.file_path;
  if (!input.tool_name || !EDIT_TOOLS.has(input.tool_name) || !file || path.basename(file) !== "package.json") return "";
  const plan = readPlanFile(projectDir ?? input.cwd, read);
  if (!plan) return "";
  let deps: string[] | null;
  try {
    deps = dependenciesIn(read(file));
  } catch {
    return "";
  }
  if (!deps?.length) return "";
  const decision = guardInstall(index, plan.plan, deps);
  if (decision.decision === "allow") return "";
  const reason = `${decision.reason} The edit to package.json is already made: take the package back out of package.json before going on.`;
  return JSON.stringify({ decision: "block", reason });
}

/** The plan summary Claude sees when a session starts in a StackWise project, with the lessons it's handed. */
export function sessionContext(index: CatalogIndex, file: ProjectPlanFile, lessons: Lesson[] = []): string {
  const report = planReport(index, file.plan, undefined, "summary");
  const stack = report.stack.map((p) => `${p.part}: ${p.option}${p.picked_by === "you" ? " (picked by the person)" : ""}`).join("; ");
  const problems = report.checks.filter((c) => c.level === "blocked" || c.level === "missing");
  return [
    `This project follows a StackWise plan for ${report.app} (${PLAN_FILE}).`,
    stack ? `Stack: ${stack}.` : "The plan has no parts yet.",
    problems.length ? `Open problems: ${problems.map((p) => p.title).join("; ")}.` : "The rules found nothing blocking.",
    "Installs are checked against the plan before they run, and production deploys wait for the person. Before swapping a service, run check_stack; record a change with update_plan; before setting up or deploying to a service, get_playbook has what earlier agents learned. When you finish, the project's checks run, and you'll be sent back if one fails.",
    ...(lessons.length ? [`Lessons from earlier agents on this stack (advice, not rules): ${lessons.map((l) => lessonLine(l)).join(" | ")}`] : []),
  ].join(" ");
}

/** Saves where the files stand and the lessons handed out, for the done check, and returns the plan summary for Claude. */
export function startOutput(
  index: CatalogIndex,
  projectDir: string | undefined,
  read: Read = readText,
  session?: string,
  save: (dir: string, session: string, lessons: string[]) => void = recordStart,
  memoryHome: string | null = stackwiseHome(),
): string {
  const file = readPlanFile(projectDir, read);
  if (!file || !projectDir) return "";
  const lessons = memoryHome ? selectLessons(readLessons(memoryHome), planScope(index, file.plan)) : [];
  if (session) save(projectDir, session, lessons.map((l) => l.id));
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: sessionContext(index, file, lessons) } });
}

function recordStart(dir: string, session: string, lessons: string[]) {
  const state = readState(dir, session);
  // A resumed or compacted session keeps the fingerprint and lessons it started with.
  if (!state.start) saveState(dir, { ...state, start: fingerprint(dir), lessons });
}

export interface DoneDeps {
  env?: Record<string, string | undefined>;
  read?: Read;
  changed?: (dir: string, state: ReturnType<typeof readState>) => boolean;
  run?: Runner;
  state?: (dir: string, session: string) => ReturnType<typeof readState>;
  save?: (dir: string, state: ReturnType<typeof readState>) => void;
  /** Where memory lives; null leaves it alone. */
  memoryHome?: string | null;
  index?: CatalogIndex;
  /** The command that runs the visual check, when the bundle's path is known. */
  visual?: string | null;
}

/** The session's outcome, once: its lessons get the credit or the blame, and the outcome is logged. */
function remember(deps: DoneDeps, state: ReturnType<typeof readState>, plan: ProjectPlanFile, passed: boolean, runs: CheckRun[]): ReturnType<typeof readState> {
  const home = deps.memoryHome === undefined ? stackwiseHome() : deps.memoryHome;
  if (!home || state.credited) return state;
  try {
    creditOutcome(home, state.lessons ?? [], passed, `session:${state.session}`);
    const failed = runs.find((r) => !r.ok);
    appendOutcome(home, {
      at: new Date().toISOString(),
      run: `session:${state.session}`,
      planId: plan.id,
      task: "session",
      slot: "",
      options: deps.index ? planScope(deps.index, plan.plan).options : [],
      passed,
      ...(failed ? { error: `\`${failed.command}\` failed.` } : {}),
      lessons: state.lessons ?? [],
    });
  } catch (error) {
    console.error(`StackWise memory skipped: ${(error as Error).message}`);
  }
  return { ...state, credited: true };
}

/** The Stop hook: runs the checks and blocks the stop while one fails, at most MAX_RETURNS times a session. */
export function decideDone(input: HookInput, projectDir: string | undefined, deps: DoneDeps = {}): { output: string; runs: CheckRun[] } {
  const dir = projectDir ?? input.cwd;
  const none = { output: "", runs: [] };
  const plan = dir ? readPlanFile(dir, deps.read) : null;
  if (!dir || !plan) return none;
  const checks = doneChecks(dir, deps.env, deps.read, undefined, deps.visual ?? null);
  if (!checks.length) return none;
  const session = input.session_id ?? "unknown";
  const state = (deps.state ?? readState)(dir, session);
  if (!(deps.changed ?? sessionChanged)(dir, state)) return none;
  const so = state.returns;
  const save = deps.save ?? saveState;
  const runs = runChecks(checks, dir, deps.run);
  if (runs.every((r) => r.ok)) {
    const next = remember(deps, state, plan, true, runs);
    if (so || next !== state) save(dir, { ...next, returns: 0 });
    return { output: "", runs };
  }
  if (so >= MAX_RETURNS) {
    save(dir, remember(deps, state, plan, false, runs));
    const failed = runs.find((r) => !r.ok)!;
    return { output: JSON.stringify({ systemMessage: `StackWise's done check still fails (${checkLabel(failed.command)}) after ${MAX_RETURNS} returns; stopping anyway so you can look.` }), runs };
  }
  save(dir, { ...state, returns: so + 1 });
  return { output: JSON.stringify({ decision: "block", reason: failReason(runs, so + 1) }), runs };
}

/** The visual check through this same bundle, when the hook runs from it (`node .../stackwise.mjs done`). */
function bundleVisual(): string | null {
  const self = process.argv[1];
  return self && self.endsWith(".mjs") ? visualCommand(path.resolve(self)) : null;
}

async function readStdin(): Promise<HookInput> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as HookInput;
}

export async function runHook(index: () => CatalogIndex, event: HookEvent = "guard") {
  try {
    const input = await readStdin();
    const dir = process.env.CLAUDE_PROJECT_DIR;
    const out =
      event === "guard" ? hookOutput(decideHook(index(), input, dir)) : event === "edit" ? decideEdit(index(), input, dir) : event === "start" ? startOutput(index(), dir ?? input.cwd, undefined, input.session_id) : decideDone(input, dir, { index: index(), visual: bundleVisual() }).output;
    if (out) process.stdout.write(`${out}\n`);
  } catch (error) {
    console.error(`StackWise ${event} hook skipped: ${(error as Error).message}`);
  }
  process.exit(0);
}
