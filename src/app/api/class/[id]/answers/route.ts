import { getSessionUser } from "@/lib/auth/session";
import { classAccess } from "@/lib/live/access";
import { loadLearnerAnswers } from "@/lib/class/learner-answers";
import { loadTeacherAnswers } from "@/lib/class/teacher-answers";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/** Read-only recovery for the teacher when a live answer event is missed.
 * Same classroom ownership and per-member storage as the initial view. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return new Response(null, { status: 401, headers });
  const { id } = await params;
  const access = await classAccess(id, user);
  const query = new URL(req.url).searchParams;
  const templateId = query.get("templateId") || null;
  if (query.get("scope") === "own") {
    if (access?.role !== "student") return new Response(null, { status: 403, headers });
    if (access.host.templateId !== templateId) return new Response(null, { status: 409, headers });
    const snapshot = await loadLearnerAnswers(access, templateId);
    return snapshot ? Response.json(snapshot, { headers }) : new Response(null, { status: 409, headers });
  }
  if (access?.role !== "teacher") return new Response(null, { status: 403, headers });
  if (access.host.templateId !== templateId) return new Response(null, { status: 409, headers });
  const answers = await loadTeacherAnswers(access);
  return Response.json(answers, { headers });
}
