import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { rateLimit } from "@/lib/rate-limit";
import { changeWritingHomework, loadWritingHomework, writingCommand, writingView } from "@/lib/homework-writing-server";
import { suggestWritingEdits } from "@/lib/homework-writing-ai";
import { writingValues } from "@/lib/homework-writing";
import { publish } from "@/lib/live/bus";

type Context = { params: Promise<{ id: string }> };
const reply = (status: number) => NextResponse.json({ ok: false }, { status });

export async function GET(_request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (!user) return reply(401);
  const data = await loadWritingHomework(db, (await params).id, user);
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
    const data = await loadWritingHomework(db, id, user);
    const task = data?.tasks.find(({ id }) => id === command.taskId);
    if (!data || !task) return reply(404);
    if (data.work.version !== command.version || data.answerKey !== command.answerKey) return reply(409);
    const values = writingValues(task, data.answerById.get(task.id)?.payload);
    if (!Object.values(values).some((text) => text.trim())) return reply(422);
    try {
      return NextResponse.json({ values, suggestions: await suggestWritingEdits(values, user.id,
        [user.name, user.lastName, data.lesson.student?.name ?? null, data.lesson.student?.lastName ?? null], user.lang === "EN" ? "en" : "ru") });
    } catch { return reply(503); }
  }
  const result = await changeWritingHomework(id, user, command);
  if (result.status === 200 && command.type !== "save" && (command.type !== "revision" || command.submit)) {
    const lesson = await db.lessonInstance.findUnique({ where: { id }, select: { slotId: true, teacherId: true } });
    const host = lesson?.slotId ? await db.lessonInstance.findFirst({
      where: { slotId: lesson.slotId, teacherId: lesson.teacherId }, orderBy: { id: "asc" }, select: { id: true },
    }) : null;
    publish(`class:${host?.id ?? id}`, "reload", {});
    if (lesson?.teacherId && command.type !== "comment") publish(`homework-review:${lesson.teacherId}`, "change", {});
  }
  return NextResponse.json(result, { status: result.status });
}
