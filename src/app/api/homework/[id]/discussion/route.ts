import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { changeHomeworkDiscussion, discussionCommand, discussionSelection, readHomeworkDiscussion } from "@/lib/homework-discussion-server";
import { publishHomeworkChange } from "@/lib/homework-events";
import { rateLimit } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };
const reply = (status: number) => NextResponse.json({ ok: false }, { status });

export async function GET(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (!user) return reply(401);
  const query = new URL(request.url).searchParams;
  const target = discussionSelection.safeParse({ taskId: query.get("taskId"), row: query.get("row") });
  if (!target.success) return reply(400);
  const result = await readHomeworkDiscussion((await params).id, user, target.data);
  return result ? NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } }) : reply(404);
}

export async function POST(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (!user) return reply(401);
  if (!(await rateLimit(`hw-discussion:${user.id}`, 90, 60))) return reply(429);
  const command = discussionCommand.safeParse(await request.json().catch(() => null));
  if (!command.success) return reply(400);
  const { id } = await params;
  const result = await changeHomeworkDiscussion(id, user, command.data);
  if (result.status !== 200) return reply(result.status);
  if (result.sent) await publishHomeworkChange(id, "graded" in result && !!result.graded);
  return NextResponse.json({ messages: result.messages, unread: result.unread });
}
