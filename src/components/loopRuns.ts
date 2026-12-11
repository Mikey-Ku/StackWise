import { LOOP_MODELS, loopSchema, type BuildTask, type Loop, type LoopProblem } from "@/engine";
import type { RunRecord, RunStatus, RunTask, TaskStatus } from "@/local/runner";

/**
 * What the Loops panel and the canvas show about loops and their runs, as plain functions: the
 * words, the money, the waves line, and which parts are working. The records come from
 * /api/runs (src/local/runner.ts, node-only, so only its types are imported here).
 */

export type LoopModel = (typeof LOOP_MODELS)[number];
/** What a part's card shows while a run goes: working, or a moment of passed or failed. */
export type CardRunState = "running" | "passed" | "failed";

/** Dollars the way the panel says them: "$0.42", "$12", and "under $0.01" for a run that has barely begun. */
export function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.01) return "under $0.01";
  if (amount >= 100 || (amount >= 10 && Number.isInteger(amount))) return `$${Math.round(amount)}`;
  return `$${amount.toFixed(2)}`;
}

/** A task's short name for the waves line: "setup", "database", "database.cache". */
export function shortTask(id: string, tasks: BuildTask[] = []): string {
  if (id.startsWith("custom:")) return tasks.find((t) => t.id === id)?.title ?? id.slice("custom:".length);
  return id.replace(/^(part|extra|link):/, "");
}

/** The waves as one line: "1. setup  2. framework  3. database + login". */
export function wavesLine(waves: string[][], tasks: BuildTask[] = []): string {
  return waves.map((wave, n) => `${n + 1}. ${wave.map((id) => shortTask(id, tasks)).join(" + ")}`).join("  ");
}

/** Checks as the person types them, one per line: blank lines dropped, spaces trimmed. */
export function parseChecks(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/** A budget field: empty is no budget; otherwise dollars from $0.05 to $500. */
export function parseBudget(text: string): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const clean = text.trim().replace(/^\$/, "");
  if (!clean) return { ok: true, value: undefined };
  const value = Number(clean);
  if (!Number.isFinite(value)) return { ok: false, error: "A budget is a number of dollars, like 5." };
  if (value < 0.05 || value > 500) return { ok: false, error: "A budget goes from $0.05 to $500." };
  return { ok: true, value: Math.round(value * 100) / 100 };
}

/** The turns field: a whole number from 1 to 200. */
export function parseTurns(text: string): { ok: true; value: number } | { ok: false; error: string } {
  const value = Number(text.trim());
  if (!text.trim() || !Number.isInteger(value) || value < 1 || value > 200) return { ok: false, error: "Turns are a whole number from 1 to 200." };
  return { ok: true, value };
}

/** The text fields of a loop as the editor holds them while the person types. */
export interface LoopDraft {
  name: string;
  goal: string;
  checks: string;
  turns: string;
  budget: string;
}

export function draftOf(loop: Loop): LoopDraft {
  return { name: loop.name, goal: loop.goal, checks: loop.checks.join("\n"), turns: String(loop.maxTurns), budget: loop.budgetUsd === undefined ? "" : String(loop.budgetUsd) };
}

/**
 * The loop with the typed fields applied, and what's wrong with any of them. Only a loop with no
 * errors is saved: the library on disk refuses a plan whose loop doesn't fit the schema, and that
 * would stop every plan from saving.
 */
export function applyDraft(loop: Loop, draft: LoopDraft): { loop: Loop; errors: Partial<Record<keyof LoopDraft, string>> } {
  const errors: Partial<Record<keyof LoopDraft, string>> = {};
  const next: Loop = { ...loop };
  const name = draft.name.replace(/\s+/g, " ").trim();
  if (!name) errors.name = "Give the loop a name.";
  else if (name.length > 80) errors.name = "Keep the name under 80 characters.";
  else next.name = name;
  if (draft.goal.length > 2000) errors.goal = "Keep the goal under 2,000 characters.";
  else next.goal = draft.goal.trim();
  const checks = parseChecks(draft.checks);
  if (checks.length > 10) errors.checks = "At most 10 checks.";
  else if (checks.some((c) => c.length > 300)) errors.checks = "Each check fits on one line of 300 characters.";
  else next.checks = checks;
  const turns = parseTurns(draft.turns);
  if (turns.ok) next.maxTurns = turns.value;
  else errors.turns = turns.error;
  const budget = parseBudget(draft.budget);
  if (!budget.ok) errors.budget = budget.error;
  else if (budget.value === undefined) delete next.budgetUsd;
  else next.budgetUsd = budget.value;
  if (!Object.keys(errors).length && !loopSchema.safeParse(next).success) errors.name = "This loop doesn't fit what StackWise can save.";
  return { loop: next, errors };
}

/** Why Run is off, or null when it can go. Blocked problems first, then the folder, then a run already going. */
export function runBlocker({ problems, folder, running, draftErrors }: { problems: LoopProblem[]; folder?: string; running: boolean; draftErrors: boolean }): string | null {
  if (draftErrors) return "Fix the fields marked above first.";
  const blocked = problems.find((p) => p.level === "blocked");
  if (blocked) return `Blocked: ${blocked.title}`;
  if (!folder) return "Link the project folder in the Project panel first.";
  if (running) return "A run is going for this plan. Stop it or let it finish first.";
  return null;
}

/** A folder with the home folder shortened to ~, the way the Project panel shows it. */
export function shortFolder(folder: string): string {
  return folder.replace(/^\/Users\/[^/]+/, "~").replace(/^\/home\/[^/]+/, "~");
}

/** What the confirm step says before a run spends money. */
export function confirmText(folder: string, budgetUsd: number | undefined): string {
  return budgetUsd === undefined ? `Runs Claude Code on ${shortFolder(folder)}. No budget set: it stops only on turns.` : `Runs Claude Code on ${shortFolder(folder)}, up to ${formatUsd(budgetUsd)}.`;
}

export const RUN_STATUS_WORDS: Record<RunStatus, string> = {
  running: "Running",
  passed: "Passed",
  failed: "Failed",
  stopped: "Stopped",
  "over-budget": "Out of budget",
};

export const TASK_STATUS: Record<TaskStatus, { glyph: string; words: string }> = {
  waiting: { glyph: "○", words: "Waiting" },
  running: { glyph: "◐", words: "Working" },
  passed: { glyph: "✓", words: "Passed" },
  failed: { glyph: "×", words: "Failed" },
  stopped: { glyph: "■", words: "Stopped" },
  skipped: { glyph: "–", words: "Skipped" },
};

/** One line about a run: "Running, 2 of 5 tasks done, $0.42 of $5.00". */
export function runSummary(run: Pick<RunRecord, "status" | "costUsd" | "budgetUsd" | "tasks">): string {
  const tasks = Object.values(run.tasks);
  const done = tasks.filter((t) => t.status === "passed").length;
  const money = run.budgetUsd !== undefined ? `${formatUsd(run.costUsd)} of ${formatUsd(run.budgetUsd)}` : `${formatUsd(run.costUsd)}, no budget`;
  return `${RUN_STATUS_WORDS[run.status]}, ${done} of ${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} done, ${money}`;
}

/** How much of the budget is spent, 0 to 1, or null without a budget. */
export function budgetShare(run: Pick<RunRecord, "costUsd" | "budgetUsd">): number | null {
  if (run.budgetUsd === undefined || run.budgetUsd <= 0) return null;
  return Math.min(1, Math.max(0, run.costUsd / run.budgetUsd));
}

/** A run's tasks in the order they run: wave by wave. */
export function tasksInOrder(run: Pick<RunRecord, "waves" | "tasks">): RunTask[] {
  return run.waves.flat().flatMap((id) => (run.tasks[id] ? [run.tasks[id]] : []));
}

/** "2 min ago", "just now", or the date for anything older than a day. */
export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return iso.slice(0, 10);
}

/** The parts with a task working right now, by the part on the canvas each task belongs to. */
export function workingSlots(run: Pick<RunRecord, "status" | "tasks"> | null): Record<string, CardRunState> {
  if (!run || run.status !== "running") return {};
  const out: Record<string, CardRunState> = {};
  for (const task of Object.values(run.tasks)) if (task.status === "running") out[task.slot] = "running";
  return out;
}

/** Tasks that passed or failed between two looks at the same run: their parts flash for a moment. */
export function finishedBetween(before: Pick<RunRecord, "id" | "tasks"> | null, after: Pick<RunRecord, "id" | "tasks">): { slot: string; status: "passed" | "failed" }[] {
  if (!before || before.id !== after.id) return [];
  return Object.values(after.tasks).flatMap((task) => {
    const was = before.tasks[task.id]?.status;
    return (task.status === "passed" || task.status === "failed") && was !== task.status ? [{ slot: task.slot, status: task.status }] : [];
  });
}

/** Working beats a flash, and a failure beats a pass, when two tasks share a part. */
export function cardStates(working: Record<string, CardRunState>, flashes: Record<string, "passed" | "failed">): Record<string, CardRunState> {
  return { ...flashes, ...working };
}

export function mergeFlash(flashes: Record<string, "passed" | "failed">, finished: { slot: string; status: "passed" | "failed" }[]): Record<string, "passed" | "failed"> {
  const next = { ...flashes };
  for (const { slot, status } of finished) if (next[slot] !== "failed" || status === "failed") next[slot] = status;
  return next;
}
