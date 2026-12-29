import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { speaking4Command } from "@/lib/ege-speaking-4";
import { speaking4Scope, speaking4State, readSpeaking4, confirmSpeaking4 } from "@/lib/ege-speaking-4-server";
import { egeConditionSourceRevision } from "@/lib/ege-condition-server";
import { boundedBody } from "@/lib/homework-condition-body";
import { rateLimit } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };
const reply = (status: number, value: unknown = { ok: false }) =>
  NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return reply(403);
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const taskId = query.get("task"), batchId = query.get("batch") ?? undefined;
  if (!taskId || taskId.length > 100 || (batchId?.length ?? 0) > 100) return reply(400);
  const scope = await speaking4Scope(db, id, user.id, { taskId, batchId, slot: query.get("slot") ?? undefined });
  return scope ? reply(200, await speaking4State(db, scope)) : reply(404);
}

export async function POST(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return reply(403);
  const parsed = speaking4Command.safeParse(await boundedBody(request));
  if (!parsed.success) return reply(400);
  const { id } = await params;
  const input = parsed.data;
  if (!await rateLimit(`ege-condition:${input.action}:${user.id}`, input.action === "read" ? 12 : 30)) return reply(429);
  if (input.action === "confirm") {
    const result = await db.$transaction((tx) => confirmSpeaking4(tx, id, user.id, input));
    return reply(result.status, result.confirmation);
  }
  const scope = await speaking4Scope(db, id, user.id, input);
  if (!scope) return reply(404);
  const preview = await readSpeaking4(db, scope, input.sourceId);
  if (!preview) return reply(422);
  const fresh = await speaking4Scope(db, id, user.id, input);
  return fresh && await egeConditionSourceRevision(db, fresh, input.sourceId) === preview.sourceRevision
    ? reply(200, preview) : reply(409);
}
