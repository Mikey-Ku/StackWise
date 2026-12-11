import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BuildTask } from "@/engine/buildplan";
import type { CatalogIndex } from "@/engine/evaluate";
import { checkLoop, loopPrompt, waves } from "@/engine/loops";
import { PLAN_FILE } from "@/engine/names";
import type { Loop, SharedPlan } from "@/engine/share";
import { checkLabel, doneChecks, runChecks, visualCommand, type CheckRun, type Runner } from "@/mcp/done";

/**
 * The loop runner: starts headless Claude Code (`claude -p`) for each task of a loop, wave by
 * wave, and keeps a record of the run in ~/.stackwise/runs/. StackWise starts the sessions and
 * watches them; Claude Code runs every command, under the plugin's hooks (the install guard, live
 * commands held, the done check). StackWise itself still never runs the project.
 *
 * A task passes only when Claude finished without an error and StackWise's own run of the loop's
 * checks passes afterwards: the outcome is decided by the checks, not by what the agent says.
 * Tasks that can run together go in parallel only when the loop asks for it and the project is a
 * clean git repo; each gets a worktree on its own branch, merged back when the wave passes.
 */

export type TaskStatus = "waiting" | "running" | "passed" | "failed" | "stopped" | "skipped";
export type RunStatus = "running" | "passed" | "failed" | "stopped" | "over-budget";

export interface RunTask {
  id: string;
  title: string;
  slot: string;
  status: TaskStatus;
  turns?: number;
  costUsd?: number;
  /** The folder it ran in: the project, or a worktree. */
  cwd?: string;
  branch?: string;
  /** The last thing the agent did, e.g. "Edit src/lib/auth.ts". */
  activity?: string;
  /** Claude's closing words, cut short. */
  summary?: string;
  /** Why it failed. */
  error?: string;
  checks?: CheckRun[];
  startedAt?: string;
  endedAt?: string;
}

export interface RunRecord {
  id: string;
  planId: string;
  loopId: string;
  loopName: string;
  projectDir: string;
  startedAt: string;
  endedAt?: string;
  status: RunStatus;
  costUsd: number;
  budgetUsd?: number;
  parallel: boolean;
  /** Why parallel was turned off, when the loop asked for it. */
  note?: string;
  waves: string[][];
  tasks: Record<string, RunTask>;
}

export interface TaskOutcome {
  run: RunRecord;
  task: RunTask;
  buildTask: BuildTask;
  /** The services the task's part uses, for memory. */
  lessonsUsed: string[];
}

export interface RunnerHooks {
  /** Lessons from earlier runs for this task, put into its prompt. */
  lessonsFor?: (task: BuildTask) => { ids: string[]; lines: string[] };
  /** Called once a task has an outcome. */
  onTaskDone?: (outcome: TaskOutcome) => void;
}

export interface RunOptions {
  home: string;
  index: CatalogIndex;
  planId: string;
  plan: SharedPlan;
  tasks: BuildTask[];
  loopId: string;
  loop: Loop;
  projectDir: string;
  /** The `claude` program; tests pass a fake. */
  claudeBin?: string;
  pluginDir?: string | null;
  checkRunner?: Runner;
  hooks?: RunnerHooks;
  env?: Record<string, string | undefined>;
}

const SUMMARY_MAX = 600;
const LIVE_RUNS = new Map<string, { record: RunRecord; children: Set<ChildProcess>; stopped: boolean; done: Promise<RunRecord> }>();

export const runsDir = (home: string) => path.join(home, "runs");
const runFile = (home: string, id: string) => path.join(runsDir(home), `${id}.json`);
const logFile = (home: string, id: string) => path.join(runsDir(home), `${id}.log.jsonl`);

function save(home: string, record: RunRecord) {
  fs.mkdirSync(runsDir(home), { recursive: true });
  const file = runFile(home, record.id);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
  fs.renameSync(temp, file);
}

export function readRun(home: string, id: string): RunRecord | null {
  if (!/^[a-z0-9-]{1,64}$/.test(id)) return null;
  try {
    return JSON.parse(fs.readFileSync(runFile(home, id), "utf8")) as RunRecord;
  } catch {
    return null;
  }
}

/** Runs for a plan (or all), newest first. A run left "running" by a StackWise that quit is shown as stopped. */
export function listRuns(home: string, planId?: string): RunRecord[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(runsDir(home)).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  return names
    .map((n) => readRun(home, n.slice(0, -5)))
    .filter((r): r is RunRecord => Boolean(r) && (!planId || r!.planId === planId))
    .map((r) => (r.status === "running" && !LIVE_RUNS.has(r.id) ? { ...r, status: "stopped" as const } : r))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** The Bash commands a headless task may run without asking. Anything else is refused, since nobody can answer. */
export function allowedTools(loop: Loop): string[] {
  const prefixes = ["npm", "pnpm", "yarn", "bun", "npx", "node", "tsc", "git status", "git diff", "git log", "git add", "git commit", "ls", "mkdir", "cat", "grep", "find"];
  const checks = loop.checks.map((c) => `Bash(${c})`);
  return ["Read", "Edit", "Write", "MultiEdit", "Glob", "Grep", "TodoWrite", "mcp__plugin_stackwise_stackwise", ...prefixes.map((p) => `Bash(${p}:*)`), ...checks];
}

/** The arguments for one task's `claude -p`. */
export function claudeArgs(loop: Loop, prompt: string, pluginDir: string | null | undefined, budgetLeft?: number): string[] {
  return [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--max-turns",
    String(loop.maxTurns),
    "--permission-mode",
    "acceptEdits",
    ...(pluginDir ? ["--plugin-dir", pluginDir] : []),
    ...(loop.model ? ["--model", loop.model] : []),
    ...(budgetLeft !== undefined ? ["--max-budget-usd", budgetLeft.toFixed(2)] : []),
    "--allowedTools",
    ...allowedTools(loop),
  ];
}

/** What one line of Claude Code's stream-json says, for the task's record. */
export function readEvent(line: string): { activity?: string; result?: { ok: boolean; turns?: number; costUsd?: number; text?: string } } {
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return {};
  }
  if (event.type === "assistant") {
    const content = ((event.message as { content?: unknown[] } | undefined)?.content ?? []) as Record<string, unknown>[];
    const use = [...content].reverse().find((c) => c.type === "tool_use");
    if (use) {
      const input = (use.input ?? {}) as Record<string, unknown>;
      const what = input.file_path ?? input.command ?? input.pattern ?? input.path ?? "";
      const name = String(use.name).replace(/^mcp__plugin_stackwise_stackwise__/, "StackWise ");
      return { activity: `${name}${what ? ` ${String(what).slice(0, 120)}` : ""}` };
    }
    return {};
  }
  if (event.type === "result") {
    return {
      result: {
        ok: event.subtype === "success" && event.is_error !== true,
        turns: typeof event.num_turns === "number" ? event.num_turns : undefined,
        costUsd: typeof event.total_cost_usd === "number" ? event.total_cost_usd : undefined,
        text: typeof event.result === "string" ? event.result.slice(0, SUMMARY_MAX) : typeof event.subtype === "string" ? event.subtype : undefined,
      },
    };
  }
  return {};
}

const git = (cwd: string, args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" });

/** Whether the project can run tasks in worktrees: a git repo with a commit and nothing uncommitted (StackWise's files aside). */
export function worktreeReady(dir: string): string | null {
  if (git(dir, ["rev-parse", "HEAD"]).status !== 0) return "The project isn't a git repository with a commit, so tasks run one at a time.";
  const status = git(dir, ["status", "--porcelain", "--", ".", ":(exclude).stackwise", `:(exclude)${PLAN_FILE}`]);
  if (status.stdout.trim()) return "The project has uncommitted changes, which a worktree wouldn't see, so tasks run one at a time.";
  return null;
}

const slug = (id: string) =>
  id
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()
    .slice(0, 40) || "task";

/** Starts a run and returns its record at once; the run goes on in the background. */
export function startRun(options: RunOptions): RunRecord {
  const busy = [...LIVE_RUNS.values()].find((r) => path.resolve(r.record.projectDir) === path.resolve(options.projectDir));
  if (busy) throw new Error(`A loop (${busy.record.loopName}) is already running on this project. Stop it or wait for it to finish.`);
  const blocked = checkLoop(options.tasks, options.loop).filter((p) => p.level === "blocked");
  if (blocked.length) throw new Error(`The loop can't run: ${blocked.map((p) => p.title).join(" ")}`);
  if (!fs.existsSync(path.join(options.projectDir, PLAN_FILE))) throw new Error(`The project has no ${PLAN_FILE}, so the plugin's hooks wouldn't know the plan. Save the plan to the project first.`);

  const byId = new Map(options.tasks.map((t) => [t.id, t]));
  const notReady = options.loop.parallel ? worktreeReady(options.projectDir) : null;
  const parallel = options.loop.parallel && !notReady;
  const plan = waves(options.tasks, { ...options.loop, parallel });
  const id = `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
  const record: RunRecord = {
    id,
    planId: options.planId,
    loopId: options.loopId,
    loopName: options.loop.name,
    projectDir: options.projectDir,
    startedAt: new Date().toISOString(),
    status: "running",
    costUsd: 0,
    ...(options.loop.budgetUsd !== undefined ? { budgetUsd: options.loop.budgetUsd } : {}),
    parallel,
    ...(notReady ? { note: notReady } : {}),
    waves: plan,
    tasks: Object.fromEntries(plan.flat().map((taskId) => [taskId, { id: taskId, title: byId.get(taskId)!.title, slot: byId.get(taskId)!.slot, status: "waiting" as const }])),
  };
  save(options.home, record);
  const live = { record, children: new Set<ChildProcess>(), stopped: false, done: Promise.resolve(record) };
  LIVE_RUNS.set(id, live);
  live.done = drive(options, live).finally(() => LIVE_RUNS.delete(id));
  return record;
}

/** Waits for a run started here to end (tests, and the API's stop). */
export function runDone(id: string): Promise<RunRecord> | null {
  return LIVE_RUNS.get(id)?.done ?? null;
}

/** Stops a running run: every Claude it started is ended, and the tasks left are marked stopped. */
export function stopRun(home: string, id: string): RunRecord | null {
  const live = LIVE_RUNS.get(id);
  if (!live) return readRun(home, id);
  live.stopped = true;
  for (const child of live.children) killTree(child);
  return live.record;
}

function killTree(child: ChildProcess) {
  try {
    if (child.pid) process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

async function drive(options: RunOptions, live: { record: RunRecord; children: Set<ChildProcess>; stopped: boolean }): Promise<RunRecord> {
  const { record } = live;
  const byId = new Map(options.tasks.map((t) => [t.id, t]));
  const update = (taskId: string, change: Partial<RunTask>) => {
    record.tasks[taskId] = { ...record.tasks[taskId], ...change };
    save(options.home, record);
  };

  let failed = false;
  for (const wave of record.waves) {
    if (failed || live.stopped) break;
    const left = record.budgetUsd !== undefined ? record.budgetUsd - record.costUsd : undefined;
    if (left !== undefined && left <= 0.01) {
      record.status = "over-budget";
      break;
    }
    const inWorktrees = record.parallel && wave.length > 1;
    const share = left !== undefined ? left / wave.length : undefined;
    const results = await Promise.all(
      wave.map(async (taskId) => {
        const task = byId.get(taskId)!;
        let cwd = options.projectDir;
        let branch: string | undefined;
        if (inWorktrees) {
          branch = `stackwise/${record.id}/${slug(taskId)}`;
          cwd = path.join(options.home, "worktrees", record.id, slug(taskId));
          const added = git(options.projectDir, ["worktree", "add", "-b", branch, cwd, "HEAD"]);
          if (added.status !== 0) {
            update(taskId, { status: "failed", error: `Couldn't make a worktree: ${added.stderr.trim()}` });
            return false;
          }
          fs.copyFileSync(path.join(options.projectDir, PLAN_FILE), path.join(cwd, PLAN_FILE));
        }
        return runTask(options, live, task, cwd, branch, share, update);
      }),
    );
    if (results.some((ok) => !ok)) failed = true;
    else if (inWorktrees) {
      // Bring the wave's branches into the project, one at a time; a conflict stops the run and keeps the branches.
      for (const taskId of wave) {
        const branch = record.tasks[taskId].branch!;
        const merged = git(options.projectDir, ["merge", "--no-ff", "-m", `StackWise loop ${record.loopName}: ${record.tasks[taskId].title}`, branch]);
        if (merged.status !== 0) {
          git(options.projectDir, ["merge", "--abort"]);
          update(taskId, { status: "failed", error: `Its branch ${branch} didn't merge cleanly into the project; it's kept for you to merge. (${(merged.stderr || merged.stdout).trim().split("\n")[0]})` });
          failed = true;
          break;
        }
        git(options.projectDir, ["worktree", "remove", "--force", record.tasks[taskId].cwd!]);
      }
    }
  }

  for (const task of Object.values(record.tasks)) {
    if (task.status === "waiting") task.status = live.stopped ? "stopped" : "skipped";
    if (task.status === "running") task.status = "stopped";
  }
  if (record.status === "running") record.status = live.stopped ? "stopped" : failed ? "failed" : "passed";
  record.endedAt = new Date().toISOString();
  save(options.home, record);
  return record;
}

function runTask(
  options: RunOptions,
  live: { record: RunRecord; children: Set<ChildProcess>; stopped: boolean },
  task: BuildTask,
  cwd: string,
  branch: string | undefined,
  budgetLeft: number | undefined,
  update: (taskId: string, change: Partial<RunTask>) => void,
): Promise<boolean> {
  const { record } = live;
  const lessons = options.hooks?.lessonsFor?.(task) ?? { ids: [], lines: [] };
  const prompt = loopPrompt(options.index, options.plan, options.tasks, options.loop, task.id, lessons.lines)!;
  const env = { ...process.env, ...options.env, ...(options.loop.checks.length ? { STACKWISE_DONE_CHECKS: JSON.stringify(options.loop.checks) } : {}) };
  update(task.id, { status: "running", cwd, ...(branch ? { branch } : {}), startedAt: new Date().toISOString() });

  return new Promise((resolve) => {
    const child = spawn(options.claudeBin ?? "claude", claudeArgs(options.loop, prompt, options.pluginDir, budgetLeft), { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    live.children.add(child);
    let buffer = "";
    let stderr = "";
    let result: ReturnType<typeof readEvent>["result"];
    let lastSave = 0;
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      fs.appendFileSync(logFile(options.home, record.id), chunk);
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const event = readEvent(line);
        if (event.result) result = event.result;
        if (event.activity) {
          record.tasks[task.id].activity = event.activity;
          // Saving on every event would write the file many times a second.
          if (Date.now() - lastSave > 500) {
            lastSave = Date.now();
            save(options.home, record);
          }
        }
      }
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-2000);
    });
    child.on("error", (error) => {
      stderr += error.message;
    });
    child.on("close", () => {
      live.children.delete(child);
      if (buffer) {
        const event = readEvent(buffer);
        if (event.result) result = event.result;
      }
      const cost = result?.costUsd ?? 0;
      record.costUsd = Math.round((record.costUsd + cost) * 10000) / 10000;
      const base = { turns: result?.turns, costUsd: cost, summary: result?.text, endedAt: new Date().toISOString() };
      if (live.stopped) {
        update(task.id, { ...base, status: "stopped" });
        return resolve(false);
      }
      if (!result) {
        update(task.id, { ...base, status: "failed", error: `Claude Code ended without a result. ${stderr.trim().slice(-400)}`.trim() });
        options.hooks?.onTaskDone?.({ run: record, task: record.tasks[task.id], buildTask: task, lessonsUsed: lessons.ids });
        return resolve(false);
      }
      // The outcome is the checks', run by StackWise itself, not the agent's word.
      const checks = runChecks(doneChecks(cwd, { ...env, STACKWISE_DONE_CHECK: undefined }, undefined, undefined, options.pluginDir ? visualCommand(path.join(options.pluginDir, "server", "stackwise.mjs")) : null), cwd, options.checkRunner);
      const passed = result.ok && checks.every((c) => c.ok);
      const error = !result.ok ? `Claude Code stopped: ${(result.text ?? "error").trim().replace(/[.!?]+$/, "")}.` : passed ? undefined : `${checkLabel(checks.find((c) => !c.ok)!.command)} still fails.`;
      update(task.id, { ...base, status: passed ? "passed" : "failed", checks, ...(error ? { error } : {}) });
      options.hooks?.onTaskDone?.({ run: record, task: record.tasks[task.id], buildTask: task, lessonsUsed: lessons.ids });
      resolve(passed);
    });
  });
}
