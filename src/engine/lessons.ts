import { z } from "zod";
import { oneLine } from "./share";

/**
 * What StackWise's agents learn from their own runs. A lesson is a line one agent wrote for the
 * next ("Vercel needs every env var set before the first build, or the deploy fails"), tied to
 * the services or parts it's about. It never changes a verdict: the rules decide compatibility,
 * and a lesson that says a fact is wrong is marked for the person to review, never applied.
 *
 * Lessons earn their place. Each time one is handed to an agent, the outcome (the checks passing
 * or not, decided by StackWise, not the agent) counts for or against it. Selection is an upper
 * confidence bound: a lesson's pass rate plus a bonus that shrinks as it's tried, so a new lesson
 * gets tried and a lesson that keeps coming with failures sinks and is retired. Deterministic, so
 * the same history always picks the same lessons and tests can say which.
 */

export const LESSON_TEXT_MAX = 300;
/** How many lessons an agent is handed for one task. */
export const LESSONS_PER_TASK = 3;
/** A lesson tried this often whose pass rate is below RETIRE_BELOW is retired. */
export const RETIRE_AFTER = 5;
export const RETIRE_BELOW = 0.35;
const EVIDENCE_KEPT = 10;

export const lessonSchema = z.object({
  id: z.string().regex(/^l-[a-z0-9]{6,20}$/),
  text: oneLine(LESSON_TEXT_MAX),
  /** Option ids it's about ("vercel", "supabase-db"). */
  options: z.array(z.string().max(80)).max(8).default([]),
  /** Parts it's about ("hosting"), for lessons about a kind of service rather than one. */
  slots: z.array(z.string().max(40)).max(8).default([]),
  source: z.enum(["agent", "person"]),
  createdAt: z.string(),
  wins: z.number().int().min(0).default(0),
  losses: z.number().int().min(0).default(0),
  /** pinned: the person keeps it whatever its record; retired: no longer handed out. */
  status: z.enum(["active", "pinned", "retired"]).default("active"),
  /** Runs or sessions it was handed to, newest last. */
  evidence: z.array(z.string().max(80)).max(EVIDENCE_KEPT).default([]),
  /** Set when the lesson says one of StackWise's facts is wrong: for the person to check on /review. */
  disputes: z.object({ option: z.string().max(80), fact: z.string().max(80) }).optional(),
});
export type Lesson = z.infer<typeof lessonSchema>;

export const memoryFileSchema = z.object({ v: z.literal(1), lessons: z.array(lessonSchema).max(2000) });
export type MemoryFile = z.infer<typeof memoryFileSchema>;

export interface LessonScope {
  options: string[];
  slots: string[];
}

export function tries(lesson: Lesson): number {
  return lesson.wins + lesson.losses;
}

/** The pass rate, with one pass and one failure assumed, so a lesson tried once isn't 0 or 1. */
export function passRate(lesson: Lesson): number {
  return (lesson.wins + 1) / (tries(lesson) + 2);
}

/** Upper confidence bound: the pass rate plus a bonus for being tried little, against `total` tries of every lesson in reach. */
export function lessonScore(lesson: Lesson, total: number): number {
  return passRate(lesson) + Math.sqrt((2 * Math.log(Math.max(total, 1) + 1)) / (tries(lesson) + 1));
}

/** Whether a lesson is about anything in the scope. */
export function inScope(lesson: Lesson, scope: LessonScope): boolean {
  return lesson.options.some((o) => scope.options.includes(o)) || lesson.slots.some((s) => scope.slots.includes(s));
}

/** The lessons to hand an agent for a scope: pinned first, then by score; never retired ones, never ones that dispute a fact. */
export function selectLessons(lessons: Lesson[], scope: LessonScope, limit = LESSONS_PER_TASK): Lesson[] {
  const reach = lessons.filter((l) => l.status !== "retired" && !l.disputes && inScope(l, scope));
  const total = reach.reduce((sum, l) => sum + tries(l), 0);
  return [...reach]
    .sort((a, b) => {
      if ((a.status === "pinned") !== (b.status === "pinned")) return a.status === "pinned" ? -1 : 1;
      const diff = lessonScore(b, total) - lessonScore(a, total);
      return diff !== 0 ? diff : a.createdAt.localeCompare(b.createdAt);
    })
    .slice(0, limit);
}

/** Counts one outcome for every lesson that was handed out with it, and retires the ones that keep failing. */
export function creditLessons(lessons: Lesson[], used: string[], passed: boolean, evidence: string): Lesson[] {
  const ids = new Set(used);
  return lessons.map((lesson) => {
    if (!ids.has(lesson.id)) return lesson;
    const next = { ...lesson, wins: lesson.wins + (passed ? 1 : 0), losses: lesson.losses + (passed ? 0 : 1), evidence: [...lesson.evidence, evidence].slice(-EVIDENCE_KEPT) };
    if (next.status === "active" && tries(next) >= RETIRE_AFTER && passRate(next) < RETIRE_BELOW) next.status = "retired";
    return next;
  });
}

/** Words that mean nothing new: a lesson that repeats one already kept is merged into it. */
const normal = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export class LessonError extends Error {}

/**
 * Adds a lesson, or returns the one it repeats. Refuses empty or overlong text, text with an em
 * dash (StackWise's writing rule), and a lesson tied to nothing.
 */
export function addLesson(lessons: Lesson[], draft: { text: string; options?: string[]; slots?: string[]; source: Lesson["source"]; disputes?: Lesson["disputes"] }, id: string, now: string): { lessons: Lesson[]; lesson: Lesson; added: boolean } {
  const text = draft.text.trim().replace(/\s+/g, " ");
  if (text.length < 12) throw new LessonError("A lesson needs at least a short sentence.");
  if (text.length > LESSON_TEXT_MAX) throw new LessonError(`Keep a lesson under ${LESSON_TEXT_MAX} characters: one thing the next agent should know.`);
  if (text.includes("—")) throw new LessonError("Write it without em dashes: use a comma, a colon or two sentences.");
  const options = [...new Set(draft.options ?? [])];
  const slots = [...new Set(draft.slots ?? [])];
  if (!options.length && !slots.length) throw new LessonError("Say which services (options) or parts (slots) the lesson is about, so it reaches the next agent working on them.");
  const same = lessons.find((l) => normal(l.text) === normal(text));
  if (same) return { lessons, lesson: same, added: false };
  const lesson = lessonSchema.parse({ id, text, options, slots, source: draft.source, createdAt: now, ...(draft.disputes ? { disputes: draft.disputes } : {}) });
  return { lessons: [...lessons, lesson], lesson, added: true };
}

/** One line for an agent's prompt, with the lesson's record so the agent can weigh it. */
export function lessonLine(lesson: Lesson): string {
  const record = tries(lesson) ? ` (held up in ${lesson.wins} of ${tries(lesson)} runs)` : " (new)";
  return `${lesson.text}${lesson.status === "pinned" ? " (kept by the person)" : record}`;
}
