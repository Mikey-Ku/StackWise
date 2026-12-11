import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { STATE_DIR } from "@/engine/names";
import { visualConfig } from "@/local/visual";

/**
 * The done check: when Claude tries to stop, run the project's checks, and if one fails, send
 * Claude back to work with what failed. This is what makes one prompt a loop: the agent keeps
 * going until the project's own checks pass, or until it has been sent back MAX_RETURNS times.
 *
 * Which checks: the commands in STACKWISE_DONE_CHECKS (a JSON array, set by StackWise's loop
 * runner), or else the project's own package.json scripts among typecheck, lint and test, run
 * with the project's package manager, then the visual check for a web app (`src/local/visual.ts`).
 * STACKWISE_DONE_CHECK=off turns it all off; STACKWISE_VISUAL=off only the visual check.
 */

export const MAX_RETURNS = 3;
const SCRIPTS = ["typecheck", "lint", "test"];
const CHECK_TIMEOUT_MS = 240_000;
const TAIL_LINES = 30;

/** In a list of checks, this means StackWise's visual check (start the app, open its pages). */
export const VISUAL_CHECK = "stackwise visual";

export interface Check {
  command: string;
}

export interface CheckRun {
  command: string;
  ok: boolean;
  /** The last lines of its output, when it failed. */
  tail?: string;
}

export type Runner = (command: string, cwd: string) => { status: number | null; output: string };

/** The package manager a project uses, from its lockfile. */
export function packageManager(dir: string, exists = fs.existsSync): "pnpm" | "yarn" | "bun" | "npm" {
  if (exists(path.join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (exists(path.join(dir, "yarn.lock"))) return "yarn";
  if (exists(path.join(dir, "bun.lockb")) || exists(path.join(dir, "bun.lock"))) return "bun";
  return "npm";
}

/** The checks to run in a project, or none. */
/**
 * The checks to run in a project, or none. `visual` is the command that runs the visual check
 * (`node <plugin>/server/stackwise.mjs visual`), when the caller knows where the bundle is: it
 * replaces "stackwise visual" in a loop's list, and is added after the scripts for a web app.
 */
export function doneChecks(dir: string, env: Record<string, string | undefined> = process.env, read = (file: string) => fs.readFileSync(file, "utf8"), exists = fs.existsSync, visual: string | null = null): Check[] {
  if (env.STACKWISE_DONE_CHECK === "off") return [];
  if (env.STACKWISE_DONE_CHECKS) {
    try {
      const list = JSON.parse(env.STACKWISE_DONE_CHECKS) as unknown;
      if (Array.isArray(list))
        return list
          .filter((c): c is string => typeof c === "string" && c.trim() !== "")
          .map((command) => ({ command: visual && command.trim() === VISUAL_CHECK ? visual : command }));
    } catch {
      // A bad value falls back to the project's own scripts.
    }
  }
  let scripts: Record<string, unknown> = {};
  try {
    scripts = (JSON.parse(read(path.join(dir, "package.json"))) as { scripts?: Record<string, unknown> }).scripts ?? {};
  } catch {
    return [];
  }
  const pm = packageManager(dir, exists);
  const checks = SCRIPTS.filter((name) => typeof scripts[name] === "string").map((name) => ({ command: `${pm} run ${name}` }));
  if (visual && visualConfig(dir, env, read, exists)) checks.push({ command: visual });
  return checks;
}

/** The command that runs the visual check through the bundle at `bundle` (quoted for a shell). */
export const visualCommand = (bundle: string, node = process.execPath) => `"${node}" "${bundle}" visual`;

const tail = (text: string) => text.trimEnd().split("\n").slice(-TAIL_LINES).join("\n");

export const shellRunner: Runner = (command, cwd) => {
  const result = spawnSync(command, { cwd, shell: true, encoding: "utf8", timeout: CHECK_TIMEOUT_MS, env: { ...process.env, CI: "1", FORCE_COLOR: "0" }, maxBuffer: 20 * 1024 * 1024 });
  return { status: result.error ? null : result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}` };
};

/** Runs checks in order and stops at the first failure: later checks often fail for the same reason. */
export function runChecks(checks: Check[], cwd: string, run: Runner = shellRunner): CheckRun[] {
  const runs: CheckRun[] = [];
  for (const check of checks) {
    const { status, output } = run(check.command, cwd);
    const ok = status === 0;
    runs.push(ok ? { command: check.command, ok } : { command: check.command, ok, tail: tail(output) });
    if (!ok) break;
  }
  return runs;
}

/**
 * The state of a git project's files: HEAD, what's changed and the diff, hashed. The session start
 * saves it, so the done check runs only when the session itself changed something, not because of
 * work left uncommitted before it. Null outside git.
 */
export function fingerprint(dir: string): string | null {
  const git = (args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 50 * 1024 * 1024 });
  const head = git(["rev-parse", "HEAD"]);
  // StackWise's own state (this file's state included) is left out, or saving it would count as a change.
  const mine = `:(exclude)${STATE_DIR}`;
  const status = git(["status", "--porcelain", "--untracked-files=all", "--", ".", mine]);
  if (status.status !== 0) return null;
  const diff = git(["diff", "HEAD", "--", ".", mine]);
  return createHash("sha256")
    .update(`${head.stdout}\n${status.stdout}\n${diff.stdout}`)
    .digest("hex")
    .slice(0, 16);
}

export interface SessionState {
  session: string;
  returns: number;
  /** The fingerprint when the session started. */
  start?: string | null;
  /** Lessons the session start handed Claude, credited once with the session's outcome. */
  lessons?: string[];
  credited?: boolean;
}

const stateFile = (dir: string) => path.join(dir, STATE_DIR, "done-check.json");

export function readState(dir: string, session: string): SessionState {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile(dir), "utf8")) as SessionState;
    if (state.session === session) return state;
  } catch {
    // No state yet.
  }
  return { session, returns: 0 };
}

export function saveState(dir: string, state: SessionState) {
  try {
    fs.mkdirSync(path.dirname(stateFile(dir)), { recursive: true });
    fs.writeFileSync(stateFile(dir), `${JSON.stringify(state)}\n`);
  } catch {
    // Not being able to save only means the check may run or send the agent back once more.
  }
}

/** Whether the session changed anything: against its start fingerprint, or any change when there is none. Outside git, always. */
export function sessionChanged(dir: string, state: SessionState, now = fingerprint): boolean {
  const current = now(dir);
  if (current === null) return true;
  if (state.start) return current !== state.start;
  const status = spawnSync("git", ["status", "--porcelain", "--", ".", `:(exclude)${STATE_DIR}`], { cwd: dir, encoding: "utf8" });
  return status.status !== 0 || status.stdout.trim() !== "";
}

/** How a check is named to people and agents: the visual check by name, the rest as commands. */
export const checkLabel = (command: string) => (/stackwise\.mjs"? visual$/.test(command) || command.trim() === VISUAL_CHECK ? "the visual check" : `\`${command}\``);

/** What Claude reads when it is sent back. */
export function failReason(runs: CheckRun[], returns: number): string {
  const failed = runs.find((r) => !r.ok)!;
  const passed = runs.filter((r) => r.ok).map((r) => r.command);
  return [
    `StackWise's done check: ${checkLabel(failed.command)} failed, so the work isn't finished yet.`,
    passed.length ? `Passed first: ${passed.map(checkLabel).join(", ")}.` : "",
    `Fix the cause (not the check), then finish again. This is return ${returns} of ${MAX_RETURNS}. Once it passes, if the cause would trip up the next agent working with this service, save it with record_lesson.`,
    `Last lines of its output:\n${failed.tail ?? ""}`,
  ]
    .filter(Boolean)
    .join(" ");
}
