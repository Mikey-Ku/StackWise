import { z } from "zod";
import { stackwiseHome } from "@/local/home";
import { readLessons, readOutcomes, setLessonStatus } from "@/local/memory";
import { localOnly, readJson } from "@/mcp/local";

export const dynamic = "force-dynamic";

/**
 * What StackWise's agents have learned: GET lists the lessons (with their records) and the last
 * outcomes; PATCH lets the person pin, retire, bring back or delete one. Local only.
 */

const patchSchema = z.object({ id: z.string().regex(/^l-[a-z0-9]{6,20}$/), status: z.enum(["active", "pinned", "retired", "delete"]) });

export function GET(request: Request) {
  const blocked = localOnly(request);
  if (blocked) return blocked;
  const home = stackwiseHome();
  return Response.json({ lessons: readLessons(home), outcomes: readOutcomes(home).slice(-100).reverse() });
}

export async function PATCH(request: Request) {
  const blocked = localOnly(request);
  if (blocked) return blocked;
  const parsed = patchSchema.safeParse(await readJson(request).catch(() => null));
  if (!parsed.success) return Response.json({ error: "Send a lesson id and a status." }, { status: 400 });
  const lesson = setLessonStatus(stackwiseHome(), parsed.data.id, parsed.data.status);
  return lesson ? Response.json({ lesson }) : Response.json({ error: "No such lesson." }, { status: 404 });
}
