import { describe, expect, it } from "vitest";
import type { BuildTask } from "./buildplan";
import { checkLoop, defaultLoop, loopId, loopPrompt, planTasks, waves } from "./loops";
import type { Loop, SharedPlan } from "./share";
import { fixtureIndex } from "./test-fixtures";

const task = (id: string, after: string[] = []): BuildTask => ({ id, kind: "part", title: `Build ${id}`, task: `Make ${id}.`, env: [], after, doneWhen: [`${id} works`], watch: [], slot: "database" });
const tasks = [task("setup"), task("part:database", ["setup"]), task("part:login", ["setup"]), task("link:login>database", ["part:login", "part:database"])];
const loop = (over: Partial<Loop> = {}): Loop => ({ name: "Build", goal: "", tasks: tasks.map((t) => t.id), checks: ["pnpm test"], maxTurns: 30, parallel: false, budgetUsd: 5, ...over });

describe("loop ids", () => {
  it("makes a readable id and never reuses one", () => {
    expect(loopId("Build the backend!")).toBe("loop-build-the-backend");
    expect(loopId("Build the backend", ["loop-build-the-backend"])).toBe("loop-build-the-backend-2");
    expect(loopId("???")).toBe("loop-new");
  });
});

describe("checking a loop", () => {
  it("finds nothing wrong with a complete loop that has a check and a budget", () => {
    expect(checkLoop(tasks, loop())).toEqual([]);
  });

  it("blocks a loop with no tasks, a task that's gone, or a check that deploys", () => {
    expect(checkLoop(tasks, loop({ tasks: [] }))[0]).toMatchObject({ level: "blocked", title: "The loop has no tasks." });
    expect(checkLoop(tasks, loop({ tasks: ["part:payments"] })).some((p) => p.level === "blocked" && p.task === "part:payments")).toBe(true);
    const deploy = checkLoop(tasks, loop({ checks: ["vercel --prod"] }));
    expect(deploy[0]).toMatchObject({ level: "blocked" });
    expect(deploy[0].title).toContain("production deploy on Vercel");
  });

  it("warns when a task needs one the loop leaves out, and when there's no check or budget", () => {
    const problems = checkLoop(tasks, loop({ tasks: ["part:login"], checks: [], budgetUsd: undefined }));
    expect(problems.map((p) => p.level)).toEqual(["warning", "warning", "warning"]);
    expect(problems[0].title).toBe("Build part:login needs Build setup first, which this loop doesn't build.");
  });
});

describe("waves", () => {
  it("runs one task at a time in build plan order without parallel", () => {
    expect(waves(tasks, loop())).toEqual([["setup"], ["part:database"], ["part:login"], ["link:login>database"]]);
  });

  it("groups tasks whose dependencies are done when parallel", () => {
    expect(waves(tasks, loop({ parallel: true }))).toEqual([["setup"], ["part:database", "part:login"], ["link:login>database"]]);
  });

  it("treats dependencies outside the loop as done", () => {
    expect(waves(tasks, loop({ parallel: true, tasks: ["part:database", "part:login"] }))).toEqual([["part:database", "part:login"]]);
  });
});

describe("the task prompt", () => {
  const index = fixtureIndex();
  const plan: SharedPlan = { v: 1, appName: "Fade", description: "", features: "", answers: { saves_data: "yes" }, size: "up_to_100", priority: "spend_zero", builderId: "claude-code", pinned: {}, notes: {} };
  const real = planTasks(index, plan);

  it("carries the loop's goal, the task brief, the lessons and how it finishes", () => {
    const l = { ...defaultLoop(real), checks: ["pnpm test"] };
    const prompt = loopPrompt(index, plan, real, l, real[0].id, ["Set env vars before the first deploy."])!;
    expect(prompt).toContain('StackWise loop "Build the app"');
    expect(prompt).toContain(`StackWise task ${real[0].id}`);
    expect(prompt).toContain("- Set env vars before the first deploy.");
    expect(prompt).toContain("StackWise runs `pnpm test`");
    expect(prompt).toContain("Don't ask questions");
    expect(loopPrompt(index, plan, real, l, "nope")).toBeNull();
  });
});
