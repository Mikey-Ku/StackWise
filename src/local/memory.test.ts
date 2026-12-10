import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BuildTask } from "@/engine/buildplan";
import type { SharedPlan } from "@/engine/share";
import { fixtureIndex } from "@/engine/test-fixtures";
import { appendOutcome, lastTime, readLessons, readOutcomes, runnerMemory, saveLesson, serviceRecord, setLessonStatus, taskScope } from "./memory";
import type { RunRecord, RunTask } from "./runner";

const index = fixtureIndex();
const plan: SharedPlan = { v: 1, appName: "Fade", description: "", features: "", answers: { saves_data: "yes" }, size: "up_to_100", priority: "spend_zero", builderId: "claude-code", pinned: { hosting: "host-serverless" }, notes: {} };
const task: BuildTask = { id: "part:hosting", kind: "part", title: "Deploy", task: "Deploy it.", env: [], after: [], doneWhen: [], watch: [], slot: "hosting" };
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "sw-memory-"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe("memory on disk", () => {
  it("saves, pins and deletes lessons, and starts empty", () => {
    expect(readLessons(home)).toEqual([]);
    const { lesson } = saveLesson(home, { text: "Set env vars before the first build.", options: ["host-serverless"], source: "agent" });
    expect(readLessons(home).map((l) => l.id)).toEqual([lesson.id]);
    expect(setLessonStatus(home, lesson.id, "pinned")?.status).toBe("pinned");
    setLessonStatus(home, lesson.id, "delete");
    expect(readLessons(home)).toEqual([]);
    expect(setLessonStatus(home, "l-missing", "pinned")).toBeNull();
  });

  it("scopes a task to the plan's pick for its part", () => {
    expect(taskScope(index, plan, task)).toEqual({ options: ["host-serverless"], slots: ["hosting"] });
  });
});

describe("the runner's memory", () => {
  it("hands a task its lessons and the last outcome, then credits the lessons and logs the outcome", () => {
    const { lesson } = saveLesson(home, { text: "Set env vars before the first build.", options: ["host-serverless"], source: "agent" });
    appendOutcome(home, { at: "2026-12-08T10:00:00.000Z", run: "r0", planId: "p1", task: "part:hosting", slot: "hosting", options: ["host-serverless"], passed: false, error: "`pnpm test` still fails.", lessons: [] });
    const memory = runnerMemory(home, index, "p1", plan);
    const given = memory.lessonsFor!(task);
    expect(given.ids).toEqual([lesson.id]);
    expect(given.lines[0]).toBe("The last run of this task (2026-12-08) didn't pass: `pnpm test` still fails. Start by finding out why.");
    expect(given.lines[1]).toContain("Set env vars before the first build. (new)");

    const runTask: RunTask = { id: task.id, title: task.title, slot: "hosting", status: "passed", turns: 6, costUsd: 0.2 };
    memory.onTaskDone!({ run: { id: "r1" } as RunRecord, task: runTask, buildTask: task, lessonsUsed: given.ids });
    expect(readLessons(home)[0]).toMatchObject({ wins: 1, losses: 0, evidence: ["r1"] });
    const outcomes = readOutcomes(home);
    expect(outcomes.at(-1)).toMatchObject({ run: "r1", passed: true, turns: 6, options: ["host-serverless"], lessons: [lesson.id] });
    expect(lastTime(outcomes, "p1", "part:hosting")).toContain("passed its checks");
    expect(serviceRecord(outcomes, "host-serverless")).toEqual({ tasks: 2, passed: 1, avgTurns: 6, avgCostUsd: 0.2, lastError: "`pnpm test` still fails." });
  });
});
