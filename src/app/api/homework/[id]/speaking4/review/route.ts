import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { speaking4Action } from "@/lib/speaking4-review";
import { changeSpeaking4, getSpeaking4Review } from "@/lib/speaking4-review-server";
import { publishHomeworkChange } from "@/lib/homework-events";
import { boundedBody } from "@/lib/homework-condition-body";
import { rateLimit } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };
const reply = (status: number, data: unknown = {}) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return reply(403);
  const query = new URL(request.url).searchParams;
  const taskId = query.get("task"),
    batchId = query.get("batch") ?? undefined,
    slot = query.get("slot") ?? undefined;
  if (!taskId || taskId.length > 100 || (batchId?.length ?? 0) > 100 || (slot?.length ?? 0) > 20) return reply(400);
  const review = await getSpeaking4Review((await params).id, user.id, { taskId, batchId, slot });
  return review ? reply(200, review) : reply(404);
}

export async function POST(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return reply(403);
  const body = speaking4Action.safeParse(await boundedBody(request, 192_000));
  if (!body.success) return reply(400, { error: "format" });
  const { id } = await params;
  if (!(await rateLimit(`speaking4:${body.data.action}:${user.id}`, body.data.action === "analyze" ? 6 : 30)))
    return reply(429);
  const result = await changeSpeaking4(id, user.id, body.data);
  if (result.status === 200 && body.data.action === "publish") await publishHomeworkChange(id, true);
  return reply(result.status, {
    ...("data" in result ? result.data : {}),
    error: "error" in result ? result.error : undefined,
  });
}
