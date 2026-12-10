import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BuildTask } from "@/engine/buildplan";
import type { Loop, SharedPlan } from "@/engine/share";
import { fixtureIndex } from "@/engine/test-fixtures";
import { allowedTools, claudeArgs, listRuns, readEvent, runDone, startRun, stopRun, type RunOptions, type TaskOutcome } from "./runner";

/**
 * A fake `claude`: it reads the prompt, writes a file named after the task, commits it, and prints
 * Claude Code's stream-json. FAKE_COST sets what each task costs, FAKE_SLEEP makes it hang, and a
 * prompt containing FAIL ends with an error.
 */
const FAKE = `#!/usr/bin/env node
const fs = require("fs");
const { execSync } = require("child_process");
const prompt = process.argv[process.argv.indexOf("-p") + 1];
const id = /StackWise task (\\S+?)\\)/.exec(prompt)[1];
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ id, cwd: process.cwd(), prompt, args: process.argv.slice(2) }) + "\\n");
const say = (e) => process.stdout.write(JSON.stringify(e) + "\\n");
say({ type: "system", subtype: "init" });
const file = id.replace(/[^a-z]/gi, "_") + ".txt";
say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: file } }] } });
if (process.env.FAKE_SLEEP) { setTimeout(() => {}, 60000); return; }
fs.writeFileSync(file, id);
try { execSync("git add -A && git -c user.email=t@t -c user.name=t commit -qm " + JSON.stringify(id), { stdio: "ignore" }); } catch {}
const fail = prompt.includes("FAIL");
say({ type: "result", subtype: fail ? "error_max_turns" : "success", is_error: fail, num_turns: 3, total_cost_usd: Number(process.env.FAKE_COST || "0.02"), result: "Built " + id });
`;

const task = (id: string, after: string[] = []): BuildTask => ({ id, kind: "part", title: `Build ${id}`, task: `Make ${id}.`, env: [], after, doneWhen: ["it works"], watch: [], slot: "database" });
const tasks = [task("setup"), task("part:database", ["setup"]), task("part:login", ["setup"])];
const plan: SharedPlan = { v: 1, appName: "Fade", description: "", features: "", answers: {}, size: "up_to_100", priority: "spend_zero", builderId: "claude-code", pinned: {}, notes: {} };
const loop = (over: Partial<Loop> = {}): Loop => ({ name: "Build", goal: "", tasks: tasks.map((t) => t.id), checks: ["true"], maxTurns: 10, parallel: false, budgetUsd: 5, ...over });

let root: string;
let options: (over?: Partial<RunOptions>, env?: Record<string, string>) => RunOptions;
const calls = () =>
  fs
    .readFileSync(path.join(root, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { id: string; cwd: string; prompt: string; args: string[] });
const sh = (cwd: string, cmd: string) => spawnSync(cmd, { cwd, shell: true, encoding: "utf8" });

const GIT_IDENTITY = ["GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"] as const;

beforeEach(() => {
  // The runner's merges commit; a CI machine has no git identity of its own.
  process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "t";
  process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "t@t";
  root = fs.mkdtempSync(path.join(os.tmpdir(), "sw-runner-"));
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "stackwise.plan.json"), JSON.stringify({ stackwise: 1, id: "fade1", version: 1, updatedAt: "2026-12-09T00:00:00.000Z", plan }));
  fs.writeFileSync(path.join(project, ".gitignore"), ".stackwise/\nstackwise.plan.json\n");
  sh(project, "git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm init");
  const bin = path.join(root, "claude");
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  options = (over = {}, env = {}) => ({
    home: path.join(root, "home"),
    index: fixtureIndex(),
    planId: "fade1",
    plan,
    tasks,
    loopId: "loop-build",
    loop: loop(),
    projectDir: project,
    claudeBin: bin,
    pluginDir: null,
    checkRunner: () => ({ status: 0, output: "" }),
    env: { FAKE_LOG: path.join(root, "calls.jsonl"), ...env },
    ...over,
  });
});

afterEach(() => {
  for (const name of GIT_IDENTITY) delete process.env[name];
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the arguments and events", () => {
  it("runs Claude headless with the loop's limits, the plugin and a narrow tool list", () => {
    const args = claudeArgs(loop({ model: "haiku" }), "do it", "/p/plugin", 1.5);
    expect(args.slice(0, 4)).toEqual(["-p", "do it", "--output-format", "stream-json"]);
    expect(args).toEqual(expect.arrayContaining(["--max-turns", "10", "--plugin-dir", "/p/plugin", "--model", "haiku", "--max-budget-usd", "1.50", "--permission-mode", "acceptEdits"]));
    expect(allowedTools(loop())).toEqual(expect.arrayContaining(["Bash(pnpm:*)", "Bash(git commit:*)", "Bash(true)"]));
    expect(allowedTools(loop()).some((t) => t.includes("vercel") || t === "Bash")).toBe(false);
  });

  it("reads the last tool use and the result from stream-json", () => {
    expect(readEvent(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__plugin_stackwise_stackwise__check_stack", input: {} }] } })).activity).toBe("StackWise check_stack");
    expect(readEvent(JSON.stringify({ type: "result", subtype: "success", num_turns: 4, total_cost_usd: 0.3, result: "ok" })).result).toEqual({ ok: true, turns: 4, costUsd: 0.3, text: "ok" });
    expect(readEvent("not json")).toEqual({});
  });
});

describe("a run", () => {
  it("runs each task in order, passes on the checks, adds up the cost and tells memory", async () => {
    const outcomes: TaskOutcome[] = [];
    const run = startRun(options({ hooks: { lessonsFor: () => ({ ids: ["l1"], lines: ["Remember the thing."] }), onTaskDone: (o) => outcomes.push(o) } }));
    const done = await runDone(run.id)!;
    expect(done.status).toBe("passed");
    expect(done.costUsd).toBeCloseTo(0.06);
    expect(Object.values(done.tasks).map((t) => t.status)).toEqual(["passed", "passed", "passed"]);
    expect(calls().map((c) => c.id)).toEqual(["setup", "part:database", "part:login"]);
    expect(calls()[0].prompt).toContain("- Remember the thing.");
    expect(outcomes.map((o) => o.lessonsUsed)).toEqual([["l1"], ["l1"], ["l1"]]);
    expect(listRuns(options().home, "fade1")[0].id).toBe(run.id);
  });

  it("fails a task the agent called done when StackWise's own check fails, and skips the rest", async () => {
    const run = startRun(options({ checkRunner: () => ({ status: 1, output: "1 failed" }) }));
    const done = await runDone(run.id)!;
    expect(done.status).toBe("failed");
    expect(done.tasks.setup).toMatchObject({ status: "failed", error: "`true` still fails." });
    expect(done.tasks["part:login"].status).toBe("skipped");
  });

  it("stops when the budget is spent", async () => {
    const run = startRun(options({ loop: loop({ budgetUsd: 0.05 }) }, { FAKE_COST: "0.03" }));
    const done = await runDone(run.id)!;
    expect(done.status).toBe("over-budget");
    expect(Object.values(done.tasks).map((t) => t.status)).toEqual(["passed", "passed", "skipped"]);
    expect(calls()[1].args).toEqual(expect.arrayContaining(["--max-budget-usd", "0.02"]));
  });

  it("runs independent tasks at once in worktrees and merges their branches back", async () => {
    const run = startRun(options({ loop: loop({ parallel: true }) }));
    expect(run.waves).toEqual([["setup"], ["part:database", "part:login"]]);
    const done = await runDone(run.id)!;
    expect(done.status).toBe("passed");
    const cwds = calls().map((c) => c.cwd);
    expect(cwds[1]).not.toBe(cwds[2]);
    expect(cwds[1]).toContain(path.join("home", "worktrees"));
    const project = options().projectDir;
    expect(fs.existsSync(path.join(project, "part_database.txt")) && fs.existsSync(path.join(project, "part_login.txt"))).toBe(true);
    expect(sh(project, "git worktree list").stdout.trim().split("\n")).toHaveLength(1);
  });

  it("runs one at a time when the project has uncommitted work, and says why", async () => {
    fs.writeFileSync(path.join(options().projectDir, "wip.txt"), "x");
    const run = startRun(options({ loop: loop({ parallel: true }) }));
    expect(run.parallel).toBe(false);
    expect(run.note).toContain("uncommitted changes");
    await runDone(run.id);
  });

  it("can be stopped", async () => {
    const run = startRun(options({}, { FAKE_SLEEP: "1" }));
    await new Promise((r) => setTimeout(r, 400));
    stopRun(options().home, run.id);
    const done = await runDone(run.id)!;
    expect(done.status).toBe("stopped");
    expect(Object.values(done.tasks).map((t) => t.status)).toEqual(["stopped", "stopped", "stopped"]);
  });

  it("refuses a second run on a project while one is going", async () => {
    const run = startRun(options({}, { FAKE_SLEEP: "1" }));
    expect(() => startRun(options())).toThrow("is already running on this project");
    stopRun(options().home, run.id);
    await runDone(run.id);
  });

  it("refuses a loop with a blocking problem, or a project without its plan file", () => {
    expect(() => startRun(options({ loop: loop({ tasks: [] }) }))).toThrow("The loop can't run");
    fs.rmSync(path.join(options().projectDir, "stackwise.plan.json"));
    expect(() => startRun(options())).toThrow("has no stackwise.plan.json");
  });
});
