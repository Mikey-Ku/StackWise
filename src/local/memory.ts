import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BuildTask } from "@/engine/buildplan";
import type { CatalogIndex } from "@/engine/evaluate";
import { addLesson, creditLessons, lessonLine, memoryFileSchema, selectLessons, type Lesson, type LessonScope } from "@/engine/lessons";
import { planInput } from "@/engine/planops";
import { recommend } from "@/engine/score";
import type { SharedPlan } from "@/engine/share";
import type { RunnerHooks, TaskOutcome } from "./runner";

/**
 * StackWise's memory on this computer, in ~/.stackwise/memory/: the lessons agents wrote
 * (lessons.json) and every task's outcome (outcomes.jsonl). The runner hands each task the best
 * lessons for its services and the last outcome of the same task, and counts the result for the
 * lessons it handed out; the plugin's hooks do the same for an interactive session.
 */

export interface OutcomeLine {
  at: string;
  /** A run id, or "session:<id>" for an interactive session. */
  run: string;
  planId: string;
  task: string;
  slot: string;
  options: string[];
  passed: boolean;
  turns?: number;
  costUsd?: number;
  error?: string;
  lessons: string[];
}

const memoryDir = (home: string) => path.join(home, "memory");
const lessonsFile = (home: string) => path.join(memoryDir(home), "lessons.json");
const outcomesFile = (home: string) => path.join(memoryDir(home), "outcomes.jsonl");

export function readLessons(home: string): Lesson[] {
  try {
    return memoryFileSchema.parse(JSON.parse(fs.readFileSync(lessonsFile(home), "utf8"))).lessons;
  } catch {
    return [];
  }
}

export function writeLessons(home: string, lessons: Lesson[]) {
  fs.mkdirSync(memoryDir(home), { recursive: true });
  const file = lessonsFile(home);
  const temp = `${file}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify({ v: 1, lessons }, null, 2)}\n`);
  fs.renameSync(temp, file);
}

/** Changes the lessons file in one read and write. Two processes writing at the same moment can lose one count, never the file. */
export function updateLessons<T>(home: string, change: (lessons: Lesson[]) => { lessons: Lesson[]; result: T }): T {
  const { lessons, result } = change(readLessons(home));
  writeLessons(home, lessons);
  return result;
}

export const newLessonId = () => `l-${randomUUID().replace(/-/g, "").slice(0, 10)}`;

export function saveLesson(home: string, draft: Parameters<typeof addLesson>[1]): { lesson: Lesson; added: boolean } {
  return updateLessons(home, (lessons) => {
    const result = addLesson(lessons, draft, newLessonId(), new Date().toISOString());
    return { lessons: result.lessons, result: { lesson: result.lesson, added: result.added } };
  });
}

export function setLessonStatus(home: string, id: string, status: Lesson["status"] | "delete"): Lesson | null {
  return updateLessons(home, (lessons) => {
    const found = lessons.find((l) => l.id === id) ?? null;
    if (!found) return { lessons, result: null };
    if (status === "delete") return { lessons: lessons.filter((l) => l.id !== id), result: found };
    const next = { ...found, status };
    return { lessons: lessons.map((l) => (l.id === id ? next : l)), result: next };
  });
}

export function creditOutcome(home: string, used: string[], passed: boolean, evidence: string) {
  if (!used.length) return;
  updateLessons(home, (lessons) => ({ lessons: creditLessons(lessons, used, passed, evidence), result: null }));
}

export function appendOutcome(home: string, line: OutcomeLine) {
  fs.mkdirSync(memoryDir(home), { recursive: true });
  fs.appendFileSync(outcomesFile(home), `${JSON.stringify(line)}\n`);
}

export function readOutcomes(home: string): OutcomeLine[] {
  try {
    return fs
      .readFileSync(outcomesFile(home), "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as OutcomeLine];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/** The services and part a task is about: the plan's pick for its part and the extras in it. */
export function taskScope(index: CatalogIndex, plan: SharedPlan, task: Pick<BuildTask, "slot">): LessonScope {
  const input = planInput(plan);
  const selection = recommend(index, input, plan.pinned).selection;
  const options = [selection[task.slot], ...Object.values(plan.extras ?? {}).filter((e) => e.slot === task.slot).map((e) => e.option)].filter((o): o is string => Boolean(o));
  return { options: [...new Set(options)], slots: [task.slot] };
}

/** The scope of a whole plan: every service it uses and every part. For a session that isn't about one task. */
export function planScope(index: CatalogIndex, plan: SharedPlan): LessonScope {
  const input = planInput(plan);
  const selection = recommend(index, input, plan.pinned).selection;
  const options = [...Object.values(selection), ...Object.values(plan.extras ?? {}).map((e) => e.option)].filter((o): o is string => Boolean(o));
  return { options: [...new Set(options)], slots: Object.keys(selection).filter((s) => selection[s as keyof typeof selection]) };
}

/** The last outcome of the same task in the same plan, as a line for the prompt, so a run picks up where the last left off. */
export function lastTime(outcomes: OutcomeLine[], planId: string, task: string): string | null {
  const last = [...outcomes].reverse().find((o) => o.planId === planId && o.task === task);
  if (!last) return null;
  const when = last.at.slice(0, 10);
  return last.passed ? `This task passed its checks on ${when}; build on what's there rather than starting over.` : `The last run of this task (${when}) didn't pass: ${last.error ?? "its checks failed"} Start by finding out why.`;
}

/** The runner's memory: lessons into each task's prompt, outcomes back into the lessons. */
export function runnerMemory(home: string, index: CatalogIndex, planId: string, plan: SharedPlan): RunnerHooks {
  return {
    lessonsFor(task) {
      const chosen = selectLessons(readLessons(home), taskScope(index, plan, task));
      const previous = lastTime(readOutcomes(home), planId, task.id);
      return { ids: chosen.map((l) => l.id), lines: [...(previous ? [previous] : []), ...chosen.map(lessonLine)] };
    },
    onTaskDone(outcome: TaskOutcome) {
      const passed = outcome.task.status === "passed";
      creditOutcome(home, outcome.lessonsUsed, passed, outcome.run.id);
      appendOutcome(home, {
        at: new Date().toISOString(),
        run: outcome.run.id,
        planId,
        task: outcome.task.id,
        slot: outcome.task.slot,
        options: taskScope(index, plan, outcome.buildTask).options,
        passed,
        ...(outcome.task.turns !== undefined ? { turns: outcome.task.turns } : {}),
        ...(outcome.task.costUsd !== undefined ? { costUsd: outcome.task.costUsd } : {}),
        ...(outcome.task.error ? { error: outcome.task.error } : {}),
        lessons: outcome.lessonsUsed,
      });
    },
  };
}

/** How each service has gone across runs: tasks, passes, average turns and cost. The track record a playbook shows. */
export function serviceRecord(outcomes: OutcomeLine[], option: string): { tasks: number; passed: number; avgTurns: number | null; avgCostUsd: number | null; lastError?: string } {
  const mine = outcomes.filter((o) => o.options.includes(option));
  const avg = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100 : null);
  const failed = [...mine].reverse().find((o) => !o.passed);
  return {
    tasks: mine.length,
    passed: mine.filter((o) => o.passed).length,
    avgTurns: avg(mine.flatMap((o) => (o.turns !== undefined ? [o.turns] : []))),
    avgCostUsd: avg(mine.flatMap((o) => (o.costUsd !== undefined ? [o.costUsd] : []))),
    ...(failed?.error ? { lastError: failed.error } : {}),
  };
}
