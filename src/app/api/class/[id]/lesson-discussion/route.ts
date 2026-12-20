import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { classAccess } from "@/lib/live/access";
import { publishHomeworkChange } from "@/lib/homework-events";
import { rateLimit } from "@/lib/rate-limit";
import { assignmentTopics, changeLessonDiscussion, lessonQueue, lessonTopic, topicCommand } from "@/lib/class/lesson-discussion-server";
import { GET as recording } from "../recording/[file]/route";

type Route = { params: Promise<{ id: string }> };
const reply = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
const fail = (status: number) => reply({ ok: false }, status);

export async function GET(req: NextRequest, { params }: Route) {
  const { id } = await params;
  const user = await getSessionUser();
  if (!user) return fail(401);
  if ((await classAccess(id, user))?.lesson.id !== id) return fail(404);
  const query = req.nextUrl.searchParams;
  if (query.has("topic") || query.has("audio")) {
    const detail = await lessonTopic(id, user, query.get("audio") ?? query.get("topic") ?? "");
    if (!detail) return fail(404);
    // Re-check the assignment and the exact attempt for every range request.
    // The client never receives the private storage name, a redirect or an archive.
    if (query.has("audio")) return detail.file
      ? recording(req, { params: Promise.resolve({ id, file: detail.file }) }) : fail(404);
    return reply({ topic: detail.topic, context: detail.context });
  }
  const result = query.has("queue") ? await lessonQueue(id, user) : await assignmentTopics(id, user);
  return result ? reply(result) : fail(404);
}

export async function POST(req: NextRequest, { params }: Route) {
  const { id } = await params;
  const user = await getSessionUser();
  if (!user) return fail(401);
  if (!(await rateLimit(`lesson-discussion:${user.id}`, 60))) return fail(429);
  if ((await classAccess(id, user))?.lesson.id !== id) return fail(404);
  const command = topicCommand.safeParse(await req.json().catch(() => null));
  if (!command.success) return fail(400);
  const result = await changeLessonDiscussion(id, user, command.data);
  if (result.status !== 200) return fail(result.status);
  if ("changed" in result && result.changed) await publishHomeworkChange(id, false);
  return reply({ ok: true });
}
