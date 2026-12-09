import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { egeConditionCommand } from "@/lib/ege-condition";
import { confirmEgeCondition, egeConditionSourceRevision, egeConditionState, readEgeCondition } from "@/lib/ege-condition-server";
import { loadWritingHomework, writingEgeConditionScope } from "@/lib/homework-writing-server";
import { rateLimit } from "@/lib/rate-limit";

type Context = { params: Promise<{ id: string }> };
const reply = (status: number) => NextResponse.json({ ok: false }, { status });
const privateJson = (value: unknown) =>
  NextResponse.json(value, { headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (!user || user.role !== "TEACHER") return reply(403);
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const taskId = query.get("task");
  const batchId = query.get("batch") ?? undefined;
  if (!taskId || taskId.length > 100 || (batchId?.length ?? 0) > 100) return reply(400);
  const data = await loadWritingHomework(db, id, user, { taskId, batchId });
  const scope = data && await writingEgeConditionScope(db, data, taskId);
  return scope ? privateJson(await egeConditionState(db, scope)) : reply(404);
}

async function boundedBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  let bytes = 0;
  let text = "";
  const decode = new TextDecoder("utf-8", { fatal: true });
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) return JSON.parse(text + decode.decode()) as unknown;
      bytes += result.value.byteLength;
      if (bytes > 48_000) {
        await reader.cancel();
        return null;
      }
      text += decode.decode(result.value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (!user || user.role !== "TEACHER") return reply(403);
  const parsed = egeConditionCommand.safeParse(await boundedBody(request));
  if (!parsed.success) return reply(400);
  const { id } = await params;
  const command = parsed.data;
  if (!(await rateLimit(`ege-condition:${command.action}:${user.id}`, command.action === "read" ? 12 : 30))) return reply(429);
  const selection = { taskId: command.taskId, batchId: command.batchId };
  if (command.action === "read") {
    const data = await loadWritingHomework(db, id, user, selection);
    const scope = data && await writingEgeConditionScope(db, data, command.taskId);
    if (!scope) return reply(404);
    const preview = await readEgeCondition(db, scope, command.sourceId);
    if (!preview) return reply(404);
    const latest = await loadWritingHomework(db, id, user, selection);
    const currentScope = latest && await writingEgeConditionScope(db, latest, command.taskId);
    if (!currentScope || await egeConditionSourceRevision(db, currentScope, command.sourceId) !== preview.sourceRevision)
      return reply(409);
    return privateJson(preview);
  }
  const result = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${id} FOR SHARE`;
    const data = await loadWritingHomework(tx, id, user, selection);
    const scope = data && await writingEgeConditionScope(tx, data, command.taskId);
    return scope ? confirmEgeCondition(tx, scope, command) : { status: 404 } as const;
  });
  return "confirmation" in result ? privateJson(result.confirmation) : reply(result.status);
}
