import { z } from "zod";
import { indexCatalog } from "@/engine/evaluate";
import { loadCatalog } from "@/engine/load";
import { SLOT_IDS } from "@/engine/schema";
import { localOnly, readJson } from "@/mcp/local";
import { homeRegistry } from "@/mcp/registry";
import { importFolder, realRepoAccess } from "@/mcp/repoaccess";

/**
 * Reading an existing project into a plan, for the Projects page: what StackWise found in the
 * folder, part by part, with the file and line each came from. With `write`, the plan is saved and
 * written as the folder's stackwise.plan.json (only into a folder without one). This computer only,
 * folders inside the home folder only, and no env value is ever read.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({
  path: z.string().min(1).max(1024),
  write: z.boolean().optional(),
  choices: z.partialRecord(z.enum(SLOT_IDS), z.string().regex(/^[a-z0-9-]*$/).max(80)).optional(),
  appName: z.string().max(200).optional(),
});

export async function POST(request: Request) {
  const blocked = localOnly(request);
  if (blocked) return blocked;
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return Response.json({ error: "That request wasn't one StackWise understands." }, { status: 400 });
  const body = parsed.data;
  const root = process.cwd();
  const result = importFolder(indexCatalog(loadCatalog()), realRepoAccess(root), homeRegistry(root), {
    folder: body.path,
    write: body.write,
    choices: body.choices,
    appName: body.appName,
    by: "browser",
    note: "Made from the project's files on the Projects page.",
  });
  if ("error" in result) return Response.json({ error: result.error }, { status: 400 });
  return Response.json({
    folder: result.dir,
    name: result.name,
    description: result.description,
    hasPlan: result.hasPlan,
    proposal: result.proposal,
    ...(result.written ? { written: { planId: result.written.planId, file: result.written.file } } : {}),
  });
}
