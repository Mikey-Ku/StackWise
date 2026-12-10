import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { indexCatalog } from "@/engine/evaluate";
import { loadCatalog } from "@/engine/load";
import { checkLoop, planTasks, waves } from "@/engine/loops";
import { PLAN_FILE } from "@/engine/names";
import { LOOP_ID } from "@/engine/share";
import { stackwiseHome } from "@/local/home";
import { runnerMemory } from "@/local/memory";
import { listRuns, readRun, startRun, stopRun } from "@/local/runner";
import { localOnly, readJson } from "@/mcp/local";
import { homeRegistry, PLAN_ID, toProjectPlanFile } from "@/mcp/registry";
import { resolveRealFolder } from "@/mcp/writeproject";

export const dynamic = "force-dynamic";

/**
 * Loop runs. GET lists a plan's runs (`?plan=`), or one run (`?id=`), or checks a loop without
 * running it (`?plan=&loop=`: its problems and waves). POST starts a run, DELETE stops one. Local
 * only: a run starts Claude Code on this computer and spends the person's credit.
 */

const startSchema = z.object({ planId: z.string().regex(PLAN_ID), loopId: z.string().regex(LOOP_ID), folder: z.string().min(1).max(1000) });

function pluginDir(): string | null {
  const dir = process.env.STACKWISE_PLUGIN_DIR || path.join(process.cwd(), "plugin");
  return fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json")) ? dir : null;
}

/** `STACKWISE_CLAUDE_BIN` swaps the `claude` program, so the app can be tried against a fake that spends nothing. */
function claudeBin(): { claudeBin?: string } {
  const bin = process.env.STACKWISE_CLAUDE_BIN?.trim();
  return bin ? { claudeBin: bin } : {};
}

export function GET(request: Request) {
  const blocked = localOnly(request);
  if (blocked) return blocked;
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  if (id) {
    const run = readRun(stackwiseHome(), id);
    return run ? Response.json({ run }) : Response.json({ error: "No such run." }, { status: 404 });
  }
  const planId = url.searchParams.get("plan") ?? undefined;
  const loopId = url.searchParams.get("loop");
  if (planId && loopId) {
    const record = homeRegistry(process.cwd()).read(planId);
    const loop = record?.plan.loops?.[loopId];
    if (!record || !loop) return Response.json({ error: "No such loop." }, { status: 404 });
    const tasks = planTasks(indexCatalog(loadCatalog()), record.plan);
    return Response.json({ problems: checkLoop(tasks, loop), waves: waves(tasks, loop), tasks: tasks.map((t) => ({ id: t.id, title: t.title, slot: t.slot, after: t.after })) });
  }
  return Response.json({ runs: listRuns(stackwiseHome(), planId) });
}

export async function POST(request: Request) {
  const blocked = localOnly(request);
  if (blocked) return blocked;
  const parsed = startSchema.safeParse(await readJson(request).catch(() => null));
  if (!parsed.success) return Response.json({ error: "Send planId, loopId and folder." }, { status: 400 });
  const { planId, loopId, folder } = parsed.data;
  const registry = homeRegistry(process.cwd());
  const record = registry.read(planId);
  const loop = record?.plan.loops?.[loopId];
  if (!record || !loop) return Response.json({ error: "No such loop: save the plan first." }, { status: 404 });
  const resolved = resolveRealFolder(folder, process.cwd());
  if ("error" in resolved) return Response.json({ error: resolved.error }, { status: 400 });
  if (!fs.statSync(resolved.path, { throwIfNoEntry: false })?.isDirectory()) return Response.json({ error: "That folder doesn't exist." }, { status: 400 });

  // The hooks read the plan from the project; write it there if the project doesn't have it yet.
  const planFile = path.join(resolved.path, PLAN_FILE);
  if (!fs.existsSync(planFile)) fs.writeFileSync(planFile, `${JSON.stringify(toProjectPlanFile(record), null, 2)}\n`);

  const index = indexCatalog(loadCatalog());
  try {
    const run = startRun({ home: stackwiseHome(), index, planId, plan: record.plan, tasks: planTasks(index, record.plan), loopId, loop, projectDir: resolved.path, pluginDir: pluginDir(), ...claudeBin(), hooks: runnerMemory(stackwiseHome(), index, planId, record.plan) });
    return Response.json({ run });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 409 });
  }
}

export function DELETE(request: Request) {
  const blocked = localOnly(request);
  if (blocked) return blocked;
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const run = stopRun(stackwiseHome(), id);
  return run ? Response.json({ run }) : Response.json({ error: "No such run." }, { status: 404 });
}
