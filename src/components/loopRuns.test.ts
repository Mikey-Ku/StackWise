import { describe, expect, it } from "vitest";
import type { BuildTask, Loop, LoopProblem } from "@/engine";
import type { RunRecord, RunTask } from "@/local/runner";
import { ago, applyDraft, budgetShare, cardStates, confirmText, draftOf, finishedBetween, formatUsd, mergeFlash, parseBudget, parseChecks, parseTurns, runBlocker, runSummary, shortTask, tasksInOrder, wavesLine, workingSlots } from "./loopRuns";

const task = (id: string, title = `Build ${id}`): BuildTask => ({ id, kind: "part", title, task: "", env: [], after: [], doneWhen: [], watch: [], slot: "database" });
const loop: Loop = { name: "Build the app", goal: "Ship it.", tasks: ["setup", "part:database"], checks: ["pnpm test"], maxTurns: 40, parallel: false, budgetUsd: 5 };
const runTask = (id: string, slot: string, status: RunTask["status"]): RunTask => ({ id, title: `Build ${id}`, slot, status });
const run = (over: Partial<RunRecord> = {}): RunRecord => ({
  id: "2026-12-09-abc",
  planId: "p1",
  loopId: "loop-build-the-app",
  loopName: "Build the app",
  projectDir: "/Users/me/Projects/app",
  startedAt: "2026-12-09T12:00:00.000Z",
  status: "running",
  costUsd: 0.42,
  budgetUsd: 5,
  parallel: false,
  waves: [["setup"], ["part:database", "part:login"]],
  tasks: { setup: runTask("setup", "framework", "passed"), "part:database": runTask("part:database", "database", "running"), "part:login": runTask("part:login", "login", "waiting") },
  ...over,
});

describe("loop panel words", () => {
  it("says money plainly", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.004)).toBe("under $0.01");
    expect(formatUsd(0.42)).toBe("$0.42");
    expect(formatUsd(5)).toBe("$5.00");
    expect(formatUsd(20)).toBe("$20");
    expect(formatUsd(12.5)).toBe("$12.50");
    expect(formatUsd(250.4)).toBe("$250");
  });

  it("writes the waves as one line with short task names", () => {
    const tasks = [task("setup"), task("custom:custom-abc", "Build the scheduler")];
    expect(shortTask("part:database")).toBe("database");
    expect(shortTask("extra:database.cache")).toBe("database.cache");
    expect(shortTask("custom:custom-abc", tasks)).toBe("Build the scheduler");
    expect(wavesLine([["setup"], ["part:database", "part:login"], ["custom:custom-abc"]], tasks)).toBe("1. setup  2. database + login  3. Build the scheduler");
  });

  it("reads the checks, the turns and the budget the way they're typed", () => {
    expect(parseChecks("pnpm test\n\n  pnpm lint  \n")).toEqual(["pnpm test", "pnpm lint"]);
    expect(parseBudget("")).toEqual({ ok: true, value: undefined });
    expect(parseBudget("$2.505")).toEqual({ ok: true, value: 2.51 });
    expect(parseBudget("0.01").ok).toBe(false);
    expect(parseBudget("lots").ok).toBe(false);
    expect(parseTurns("12")).toEqual({ ok: true, value: 12 });
    expect(parseTurns("0").ok).toBe(false);
    expect(parseTurns("2.5").ok).toBe(false);
  });

  it("applies only the fields that are valid, and says what's wrong with the rest", () => {
    const draft = { ...draftOf(loop), name: "  Login   first ", budget: "", turns: "abc" };
    const { loop: next, errors } = applyDraft(loop, draft);
    expect(next.name).toBe("Login first");
    expect(next.budgetUsd).toBeUndefined();
    expect("budgetUsd" in next).toBe(false);
    expect(next.maxTurns).toBe(40);
    expect(Object.keys(errors)).toEqual(["turns"]);
    expect(applyDraft(loop, { ...draftOf(loop), name: " " }).errors.name).toBeTruthy();
    expect(applyDraft(loop, { ...draftOf(loop), checks: Array.from({ length: 11 }, (_, n) => `check ${n}`).join("\n") }).errors.checks).toBeTruthy();
    expect(applyDraft(loop, draftOf(loop))).toEqual({ loop, errors: {} });
  });

  it("keeps Run off with the first reason that applies", () => {
    const blocked: LoopProblem = { level: "blocked", title: "The loop has no tasks.", fix: "Pick one." };
    const warning: LoopProblem = { level: "warning", title: "No budget." };
    expect(runBlocker({ problems: [warning], folder: "/a", running: false, draftErrors: true })).toBe("Fix the fields marked above first.");
    expect(runBlocker({ problems: [blocked, warning], folder: "/a", running: false, draftErrors: false })).toBe("Blocked: The loop has no tasks.");
    expect(runBlocker({ problems: [warning], running: false, draftErrors: false })).toBe("Link the project folder in the Project panel first.");
    expect(runBlocker({ problems: [warning], folder: "/a", running: true, draftErrors: false })).toMatch(/A run is going/);
    expect(runBlocker({ problems: [warning], folder: "/a", running: false, draftErrors: false })).toBeNull();
  });

  it("states the money before a run starts", () => {
    expect(confirmText("/Users/me/Projects/app", 5)).toBe("Runs Claude Code on ~/Projects/app, up to $5.00.");
    expect(confirmText("/Users/me/Projects/app", undefined)).toBe("Runs Claude Code on ~/Projects/app. No budget set: it stops only on turns.");
  });
});

describe("a run in the panel", () => {
  it("sums a run up in a line, with the budget when there is one", () => {
    expect(runSummary(run())).toBe("Running, 1 of 3 tasks done, $0.42 of $5.00");
    expect(runSummary(run({ budgetUsd: undefined, status: "over-budget" }))).toBe("Out of budget, 1 of 3 tasks done, $0.42, no budget");
    expect(budgetShare(run())).toBeCloseTo(0.084);
    expect(budgetShare(run({ costUsd: 9 }))).toBe(1);
    expect(budgetShare(run({ budgetUsd: undefined }))).toBeNull();
  });

  it("lists tasks wave by wave", () => {
    expect(tasksInOrder(run()).map((t) => t.id)).toEqual(["setup", "part:database", "part:login"]);
  });

  it("says when, roughly", () => {
    const now = Date.parse("2026-12-09T12:00:00.000Z");
    expect(ago("2026-12-09T11:59:40.000Z", now)).toBe("just now");
    expect(ago("2026-12-09T11:50:00.000Z", now)).toBe("10 min ago");
    expect(ago("2026-12-09T09:00:00.000Z", now)).toBe("3 h ago");
    expect(ago("2026-12-01T09:00:00.000Z", now)).toBe("2026-12-01");
  });
});

describe("a run on the canvas", () => {
  it("marks the parts with a task working, only while the run goes", () => {
    expect(workingSlots(run())).toEqual({ database: "running" });
    expect(workingSlots(run({ status: "stopped" }))).toEqual({});
    expect(workingSlots(null)).toEqual({});
  });

  it("flashes the parts whose task just passed or failed, once", () => {
    const before = run();
    const after = run({ tasks: { ...before.tasks, "part:database": runTask("part:database", "database", "failed"), "part:login": runTask("part:login", "login", "skipped") } });
    expect(finishedBetween(before, after)).toEqual([{ slot: "database", status: "failed" }]);
    expect(finishedBetween(after, after)).toEqual([]);
    expect(finishedBetween(null, after)).toEqual([]);
    expect(finishedBetween({ ...before, id: "other" }, after)).toEqual([]);
  });

  it("lets working beat a flash and a failure beat a pass on a shared part", () => {
    const flashes = mergeFlash({ framework: "failed" }, [
      { slot: "framework", status: "passed" },
      { slot: "database", status: "passed" },
    ]);
    expect(flashes).toEqual({ framework: "failed", database: "passed" });
    expect(cardStates({ database: "running" }, flashes)).toEqual({ framework: "failed", database: "running" });
  });
});
