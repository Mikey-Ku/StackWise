import { buildPlan, taskBrief, type BuildTask } from "./buildplan";
import type { CatalogIndex } from "./evaluate";
import { liveCommands } from "./guard";
import { planInput } from "./planops";
import { recommend } from "./score";
import { LOOP_ID, type Loop, type SharedPlan } from "./share";
import { testPlan } from "./testplan";

/**
 * Agent loops as part of the plan. A loop names build tasks, how to prove they're done, and its
 * limits; this file checks it the way the rules check a stack (by plain rules a person can read,
 * never by asking an AI), orders its tasks into waves that can run together, and writes the
 * prompt each task's agent gets. Pure: the runner in src/local/runner.ts does the running.
 */

export type LoopProblemLevel = "blocked" | "warning";

export interface LoopProblem {
  level: LoopProblemLevel;
  title: string;
  fix?: string;
  task?: string;
}

/** The tasks of a plan, as the loop sees them: the same build plan TASKS.md and get_build_plan read. */
export function planTasks(index: CatalogIndex, plan: SharedPlan): BuildTask[] {
  const input = planInput(plan);
  return buildPlan(index, input, recommend(index, input, plan.pinned).selection, plan);
}

/** A loop id from a name: "Build the backend" becomes "loop-build-the-backend". */
export function loopId(name: string, taken: Iterable<string> = []): string {
  const base = `loop-${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 34) || "new"
  }`;
  const used = new Set(taken);
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return LOOP_ID.test(id) ? id : "loop-new";
}

/** The loop a new plan starts with: every task, the project's own checks, one at a time. */
export function defaultLoop(tasks: BuildTask[]): Loop {
  return { name: "Build the app", goal: "Build every part of the plan, in order, until the project's checks pass.", tasks: tasks.map((t) => t.id), checks: [], maxTurns: 40, parallel: false };
}

/** Everything wrong with a loop, worst first. "blocked" stops a run; a warning doesn't. */
export function checkLoop(tasks: BuildTask[], loop: Loop): LoopProblem[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const inLoop = new Set(loop.tasks);
  const problems: LoopProblem[] = [];

  if (!loop.tasks.length) problems.push({ level: "blocked", title: "The loop has no tasks.", fix: "Pick at least one task from the build plan." });
  for (const id of loop.tasks) {
    const task = byId.get(id);
    if (!task) {
      problems.push({ level: "blocked", title: `Task ${id} isn't in the build plan any more.`, fix: "The part it built was removed or renamed: take it out of the loop.", task: id });
      continue;
    }
    const missing = task.after.filter((dep) => byId.has(dep) && !inLoop.has(dep));
    if (missing.length) {
      const names = missing.map((dep) => byId.get(dep)!.title).join(", ");
      problems.push({ level: "warning", title: `${task.title} needs ${names} first, which this loop doesn't build.`, fix: "Add it, or build it before running this loop.", task: id });
    }
  }
  if (new Set(loop.tasks).size !== loop.tasks.length) problems.push({ level: "warning", title: "A task is in the loop twice.", fix: "It only runs once." });

  for (const check of loop.checks) {
    const live = liveCommands(check);
    if (live.length) problems.push({ level: "blocked", title: `The check \`${check}\` is ${live[0].what} on ${live[0].host}.`, fix: "A check runs every time the agent finishes: make it a local test, and deploy by hand." });
  }
  if (!loop.checks.length) problems.push({ level: "warning", title: "The loop uses the project's own typecheck, lint and test scripts as its check.", fix: "If the project has none, the agent decides when it's done: add a check that proves the goal." });
  if (loop.parallel && loop.maxTurns * Math.max(1, waves(tasks, loop).reduce((most, wave) => Math.max(most, wave.length), 0)) > 400)
    problems.push({ level: "warning", title: "Running this many tasks at once with this many turns each can spend a lot.", fix: "Set a budget, or lower the turns." });
  if (loop.budgetUsd === undefined) problems.push({ level: "warning", title: "No budget: the loop stops only on turns.", fix: "Set the most the run may spend." });

  return problems.sort((a, b) => (a.level === b.level ? 0 : a.level === "blocked" ? -1 : 1));
}

/**
 * The loop's tasks in waves: each wave holds the tasks whose dependencies inside the loop are all
 * in earlier waves, in build plan order. Without `parallel`, every wave is one task. A dependency
 * cycle (which the build plan never makes) puts what's left in one last wave rather than looping.
 */
export function waves(tasks: BuildTask[], loop: Loop): string[][] {
  const order = tasks.filter((t) => loop.tasks.includes(t.id));
  const inLoop = new Set(order.map((t) => t.id));
  const done = new Set<string>();
  const result: string[][] = [];
  let left = order;
  while (left.length) {
    const ready = left.filter((t) => t.after.every((dep) => !inLoop.has(dep) || done.has(dep)));
    const wave = ready.length ? ready : left;
    if (loop.parallel) result.push(wave.map((t) => t.id));
    else result.push(...wave.map((t) => [t.id]));
    for (const t of wave) done.add(t.id);
    left = left.filter((t) => !done.has(t.id));
  }
  return result;
}

/** What one task's agent is told: the loop's goal, the task brief with its test plan, and how it finishes. */
export function loopPrompt(index: CatalogIndex, plan: SharedPlan, tasks: BuildTask[], loop: Loop, taskId: string, lessons: string[] = []): string | null {
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return null;
  const input = planInput(plan);
  const selection = recommend(index, input, plan.pinned).selection;
  const brief = taskBrief(tasks, taskId, plan.appName, testPlan(index, input, selection, task, plan.appName || "the app"));
  const checks = loop.checks.length ? loop.checks.map((c) => `\`${c}\``).join(", ") : "the project's typecheck, lint and test scripts";
  return [
    `You're one step of the StackWise loop "${loop.name}".${loop.goal ? ` Its goal: ${loop.goal}` : ""}`,
    "",
    brief,
    ...(lessons.length ? ["", "What earlier runs on this kind of work learned (advice, not rules; the plan and the checks win):", ...lessons.map((l) => `- ${l}`)] : []),
    "",
    `Nobody is watching this session. Don't ask questions: decide, and say what you decided at the end. When you finish, StackWise runs ${checks}; if one fails you'll be sent back with its output. Commit your work with a short message when the checks pass. If something cost you real effort that the next agent on this service would hit too, save it with record_lesson. Production deploys and remote database changes are held for the person, so leave them out.`,
  ].join("\n");
}
