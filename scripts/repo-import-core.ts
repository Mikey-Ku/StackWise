import { z } from "zod";
import { SLOT_IDS, type SlotId } from "@/engine/schema";

/**
 * Scoring for the repo import eval (evals/repo-import). Each case is a public repo at a fixed
 * commit with hand labels: for each part, the StackWise option that fills it. A part left out of
 * `labels` means nothing in StackWise's catalog fills it (unused, or a service StackWise has no
 * option for). This file only compares labels with what the reader picked; it never labels.
 */

export const repoCaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  description: z.string(),
  labels: z.partialRecord(z.enum(SLOT_IDS), z.string().regex(/^[a-z0-9-]+$/)),
  notes: z.string().default(""),
  /** False until Michael has checked the labels against the repo. */
  reviewed: z.boolean(),
});
export const repoCasesSchema = z.array(repoCaseSchema);
export type RepoCase = z.infer<typeof repoCaseSchema>;

/** What the reader said for one case: the option picked per part, and the parts it asked about instead. */
export interface CaseRun {
  id: string;
  picks: Partial<Record<SlotId, string>>;
  questions: SlotId[];
}

export interface Tally {
  /** Picked, and the label agrees. */
  right: number;
  /** Picked, and the label says something else or nothing. */
  wrongPick: number;
  /** Labeled, and the reader picked nothing or something else. */
  missed: number;
}

export interface RepoScore {
  cases: number;
  unreviewed: number;
  labeled: number;
  overall: Tally;
  /** Labeled parts the reader asked about instead of picking. */
  askedOnLabeled: number;
  perSlot: Partial<Record<SlotId, Tally>>;
  mistakes: { id: string; slot: SlotId; label: string | null; picked: string | null; asked: boolean }[];
}

const empty = (): Tally => ({ right: 0, wrongPick: 0, missed: 0 });

export function scoreRepoCases(cases: RepoCase[], runs: CaseRun[]): RepoScore {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const score: RepoScore = { cases: 0, unreviewed: 0, labeled: 0, overall: empty(), askedOnLabeled: 0, perSlot: {}, mistakes: [] };
  for (const c of cases) {
    const run = byId.get(c.id);
    if (!run) continue;
    score.cases++;
    if (!c.reviewed) score.unreviewed++;
    for (const slot of SLOT_IDS) {
      const label = c.labels[slot] ?? null;
      const picked = run.picks[slot] ?? null;
      if (!label && !picked) continue;
      const tally = (score.perSlot[slot] ??= empty());
      const asked = run.questions.includes(slot);
      if (label) score.labeled++;
      if (label && asked) score.askedOnLabeled++;
      if (picked && picked === label) {
        tally.right++;
        score.overall.right++;
        continue;
      }
      if (picked) {
        tally.wrongPick++;
        score.overall.wrongPick++;
      }
      if (label) {
        tally.missed++;
        score.overall.missed++;
      }
      score.mistakes.push({ id: c.id, slot, label, picked, asked });
    }
  }
  return score;
}

/** "a/b (p%)", or "n/a" with nothing to divide by. The fraction is the figure; the percent is its one-decimal reading. */
export function ratio(part: number, whole: number): string {
  return whole === 0 ? "n/a" : `${part}/${whole} (${((100 * part) / whole).toFixed(1)}%)`;
}

export function precisionOf(t: Tally): string {
  return ratio(t.right, t.right + t.wrongPick);
}
export function recallOf(t: Tally): string {
  return ratio(t.right, t.right + t.missed);
}

export function formatRepoScore(score: RepoScore): string {
  const lines: string[] = [];
  if (score.unreviewed) lines.push(`PROVISIONAL: ${score.unreviewed} of ${score.cases} cases have labels nobody has reviewed yet.`, "");
  lines.push(`Cases: ${score.cases}. Labeled parts: ${score.labeled}.`);
  lines.push(`Parts named correctly: ${ratio(score.overall.right, score.labeled)}`);
  lines.push(`Precision (picks that match the label): ${precisionOf(score.overall)}`);
  lines.push(`Recall (labeled parts picked correctly): ${recallOf(score.overall)}`);
  lines.push(`Wrong picks: ${score.overall.wrongPick}. Labeled parts it asked about instead of picking: ${score.askedOnLabeled}.`);
  lines.push("", "Per part:", "part        precision           recall");
  for (const slot of SLOT_IDS) {
    const t = score.perSlot[slot];
    if (!t) continue;
    lines.push(`${slot.padEnd(12)}${precisionOf(t).padEnd(20)}${recallOf(t)}`);
  }
  if (score.mistakes.length) {
    lines.push("", "Every miss and wrong pick:");
    for (const m of score.mistakes) lines.push(`  ${m.id} ${m.slot}: label ${m.label ?? "(none)"}, picked ${m.picked ?? (m.asked ? "(asked)" : "(none)")}`);
  }
  return lines.join("\n");
}
