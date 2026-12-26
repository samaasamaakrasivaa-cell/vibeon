import { materialWriting, materialContext } from "@/lib/tasks/image-answer";
import { savedPracticeStep } from "@/lib/study/practice-completion";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { rateLimit } from "@/lib/rate-limit";
import { changeWritingHomework, loadWritingHomework, startHomeworkEge38, writingCommand, writingView } from "@/lib/homework-writing-server";
import { suggestWritingEdits, WritingAiError } from "@/lib/homework-writing-ai";
import { AiError } from "@/lib/ai/gateway";
import { writingValues } from "@/lib/homework-writing";
import { publishHomeworkChange } from "@/lib/homework-events";

type Context = { params: Promise<{ id: string }> };
const reply = (status: number) => NextResponse.json({ ok: false }, { status });

export async function GET(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (!user) return reply(401);
  const { id } = await params;
  const batchId = new URL(request.url).searchParams.get("batch") ?? undefined;
  const data = await db.$transaction((client) => loadWritingHomework(client, id, user, { batchId }), { isolationLevel: "RepeatableRead" });
  return data ? NextResponse.json(writingView(data, user.role === "TEACHER"), { headers: { "Cache-Control": "private, no-store" } }) : reply(404);
}

export async function POST(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (!user) return reply(401);
  if (!(await rateLimit(`hw-writing:${user.id}`, 90, 60))) return reply(429);
  const body = await request.text();
  if (body.length > 900_000) return reply(413);
  let input: unknown;
  try { input = JSON.parse(body); } catch { return reply(400); }
  const parsed = writingCommand.safeParse(input);
  if (!parsed.success) return reply(400);
  const { id } = await params;
  const command = parsed.data;
  if (!command.answerKey) return reply(400);
  if (command.type === "ai") {
    if (user.role !== "TEACHER") return reply(403);
    if (!(await rateLimit(`hw-writing-ai:${user.id}`, 12, 60))) return reply(429);
    const data = await loadWritingHomework(db, id, user, { batchId: command.batchId });
    const task = data?.tasks.find(({ id }) => id === command.taskId);
    if (!data || !task) return reply(404);
    if (data.work.version !== command.version || data.answerKey !== command.answerKey) return reply(409);
    const values = writingValues(task, data.answerById.get(task.id)?.payload);
    if (!Object.values(values).some((text) => text.trim())) return reply(422);
    try {
      const result = await suggestWritingEdits(values, user.id,
        [user.name, user.lastName, data.lesson.student?.name ?? null, data.lesson.student?.lastName ?? null], user.lang === "EN" ? "en" : "ru", materialWriting(task) || task.type === "essay" || task.type === "image", task.type === "essay" && command.speaking4,
        materialWriting(task) ? materialContext(task) : undefined);
      return NextResponse.json({ values, ...result });
    } catch (error) {
      const reason = error instanceof WritingAiError || error instanceof AiError ? error.code
        : error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "provider";
      const status = reason === "input_limit" ? 413 : reason === "tariff" ? 403 : reason === "limit" ? 429 : reason === "timeout" ? 504 : 503;
      console.warn("[homework:writing-ai]", reason, error instanceof WritingAiError ? error.detail ?? "" : "");
      return NextResponse.json({ ok: false, reason }, { status });
    }
  }
  if (command.type === "assessEge38") {
    if (user.role !== "TEACHER") return reply(403);
    if (!(await rateLimit(`hw-writing-ai:${user.id}`, 12, 60))) return reply(429);
    const result = await startHomeworkEge38(id, user, command);
    return NextResponse.json(result, { status: result.status });
  }
  const result = await changeWritingHomework(id, user, command);
  if (result.status === 200 && command.type !== "save" && (command.type !== "revision" || command.submit)) {
    if (user.role === "STUDENT" && command.type === "revision" && command.submit)
      savedPracticeStep(user.id, id, command.taskId, "submit");
    await publishHomeworkChange(id, command.type !== "comment");
  }
  return NextResponse.json(result, { status: result.status });
}
