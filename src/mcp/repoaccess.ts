import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { worstLevel, type CatalogIndex } from "@/engine/evaluate";
import { planInput } from "@/engine/planops";
import { planFromProposal, readProposal, RepoPlanError, type RepoProposal, type RepoReading, type RepoSignals } from "@/engine/repoplan";
import type { SlotId } from "@/engine/schema";
import { recommend } from "@/engine/score";
import { LEGACY_PLAN_FILE, PLAN_FILE } from "@/engine/names";
import { readRepo } from "@/project/readrepo";
import { readmeSummary } from "@/project/local";
import { toProjectPlanFile, type PlanRecord, type Registry } from "./registry";
import { resolveRealFolder } from "./writeproject";

/**
 * Node-only. How `read_repo` and `/api/repo` reach a project folder: the same folder rules as
 * export_project (inside the home folder, not hidden or system folders, never StackWise's own),
 * then the reader. The one write is a new stackwise.plan.json, and only into a folder without one.
 */

export interface ReadFolder {
  dir: string;
  /** The folder's name, the plan's name unless the person gives another. */
  name: string;
  /** The README's first paragraph, as the plan's description. */
  description: string;
  reading: RepoReading;
  hasPlan: boolean;
}

export interface RepoAccess {
  read(folder: string, signals: RepoSignals): ReadFolder | { error: string };
  /** Writes the plan file; null when it's written, or why it wasn't. */
  writePlanFile(dir: string, record: PlanRecord): string | null;
}

const hasPlanFile = (dir: string) => [PLAN_FILE, LEGACY_PLAN_FILE].some((name) => fs.existsSync(/* turbopackIgnore: true */ path.join(dir, name)));

export function realRepoAccess(stackwiseRoot: string): RepoAccess {
  return {
    read(folder, signals) {
      const resolved = resolveRealFolder(folder, stackwiseRoot);
      if ("error" in resolved) return resolved;
      const dir = resolved.path;
      try {
        if (!fs.statSync(/* turbopackIgnore: true */ dir).isDirectory()) return { error: "That isn't a folder." };
      } catch {
        return { error: "That folder doesn't exist." };
      }
      let readme: string | null = null;
      for (const name of ["README.md", "readme.md", "Readme.md"]) {
        try {
          readme = fs.readFileSync(/* turbopackIgnore: true */ path.join(dir, name), "utf8").slice(0, 64 * 1024);
          break;
        } catch {
          // Try the next spelling.
        }
      }
      return { dir, name: path.basename(dir), description: readmeSummary(readme) ?? "", reading: readRepo(dir, signals), hasPlan: hasPlanFile(dir) };
    },
    writePlanFile(dir, record) {
      if (hasPlanFile(dir)) return `${PLAN_FILE} is already in ${dir}; open that plan instead.`;
      try {
        fs.writeFileSync(/* turbopackIgnore: true */ path.join(dir, PLAN_FILE), `${JSON.stringify(toProjectPlanFile(record), null, 2)}\n`, { flag: "wx" });
        return null;
      } catch {
        return `StackWise couldn't write ${PLAN_FILE} in ${dir}.`;
      }
    },
  };
}

export interface ImportRequest {
  folder: string;
  /** Save the plan and write stackwise.plan.json. Left out, nothing is written. */
  write?: boolean;
  /** Answers to the questions, or overrides, by part ("" keeps a part empty). */
  choices?: Partial<Record<SlotId, string>>;
  appName?: string;
  by: PlanRecord["updatedBy"];
  note?: string;
}

export interface ImportResult {
  dir: string;
  name: string;
  description: string;
  hasPlan: boolean;
  proposal: RepoProposal;
  written?: { planId: string; file: string; record: PlanRecord };
}

/**
 * Reads a folder into a proposal and, when asked, makes it the project's plan: saved where the
 * StackWise app sees it, and written as the folder's stackwise.plan.json. `writeFile` replaces the
 * plain file write (the stdio server keeps its own sync state for its project's file).
 */
export function importFolder(
  index: CatalogIndex,
  access: RepoAccess,
  registry: Registry,
  request: ImportRequest,
  writeFile: (dir: string, record: PlanRecord) => string | null = access.writePlanFile,
): ImportResult | { error: string } {
  const signals = index.catalog.repoSignals;
  if (!signals) return { error: "This copy of StackWise has no repo-signals.json, so it can't read projects." };
  const read = access.read(request.folder, signals);
  if ("error" in read) return read;
  const proposal = readProposal(index, signals, read.reading);
  const result: ImportResult = { dir: read.dir, name: read.name, description: read.description, hasPlan: read.hasPlan, proposal };
  if (!request.write) return result;
  if (read.hasPlan) return { error: `${read.dir} already has ${PLAN_FILE}. Open that plan instead; change it with update_plan.` };

  let plan;
  try {
    plan = planFromProposal(index, proposal, { appName: request.appName ?? read.name, description: read.description, choices: request.choices });
  } catch (error) {
    if (error instanceof RepoPlanError) return { error: error.message };
    throw error;
  }
  const rec = recommend(index, planInput(plan), plan.pinned);
  const parts = Object.entries(plan.pinned).filter(([, id]) => id).map(([slot, id]) => `${index.slotsById.get(slot as SlotId)?.label ?? slot}: ${index.optionsById.get(id!)?.name ?? id}`);
  const id = randomUUID().replace(/-/g, "").slice(0, 16);
  const record = registry.savePlan(id, plan, request.by, {
    tool: "read_repo",
    summary: request.note ?? `Made from the files in ${read.name}.`,
    changes: parts.length ? [`Read from the folder: ${parts.join(", ")}`] : ["Read from the folder: no parts found"],
    verdict: worstLevel(rec.results),
  });
  const problem = writeFile(read.dir, record);
  if (problem) {
    registry.remove(id);
    return { error: problem };
  }
  registry.setSynced(id, record.plan);
  return { ...result, written: { planId: id, file: path.join(read.dir, PLAN_FILE), record } };
}
