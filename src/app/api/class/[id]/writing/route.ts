import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { publish } from "@/lib/live/bus";
import { db } from "@/lib/db";
import { classAccess, type LiveState } from "@/lib/live/access";
import { rateLimit } from "@/lib/rate-limit";
import { draftWriting, lessonWriting } from "@/lib/class/lesson-writing";
import { isEmptyPayload } from "@/lib/class/carry";
import { builderRevision } from "@/lib/tasks/builder-revision";
import { materialWriting } from "@/lib/tasks/image-answer";
import { classroomHomework } from "@/lib/class/homework-template";
import { sameAnswerScope } from "@/lib/class/lesson-answers";
import { isAssignedHomeworkTask } from "@/lib/homework-review";
import { readWritingWork, writingField, writingValues } from "@/lib/homework-writing";
import { suggestWritingEdits, WritingAiError } from "@/lib/homework-writing-ai";
import { AiError } from "@/lib/ai/gateway";

const command = z.object({
  homework: z.boolean().optional(),
  taskId: z.string().min(1).max(100), studentId: z.string().min(1).max(100),
  answerScope: z.object({ revision: z.string().nullable(), generation: z.number().int().nonnegative(), assigned: z.boolean() }),
  values: z.record(z.string().max(20000)),
}).and(z.discriminatedUnion("type", [
  z.object({ type: z.literal("read") }),
  z.object({ type: z.literal("ai") }),
  z.object({ type: z.literal("publish"), version: z.string().length(64), fields: z.record(writingField) }),
]));
const reply = (status: number, body: unknown = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return reply(401);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reply(415);
  if (!await rateLimit(`lesson-writing:${user.id}`, 90, 60)) return reply(429);
  const raw = await request.text();
  if (raw.length > 900000) return reply(413);
  let input: unknown;
  try { input = JSON.parse(raw); } catch { return reply(400); }
  const parsed = command.safeParse(input);
  if (!parsed.success) return reply(400);
  const action = parsed.data;
  if (action.type !== "read" && user.role !== "TEACHER") return reply(403);
  const { taskId, studentId } = action;
  const { id } = await params;
  const access = await classAccess(id, user);
  const member = access?.role === "teacher" ? access.slot.find(m => m.studentId === studentId) : access?.own;
  if (!access || !member?.student || member.studentId !== studentId || member.teacherId !== member.student.teacherId ||
      (!action.homework && (!access.host.templateId || (access.host.live as LiveState | null)?.hidden?.includes(taskId)))) return reply(404);

  const teacherId = member.student.teacherId;
  const scope = { lessonInstanceId: member.id, studentId, taskId };
  const task = await db.task.findFirst({ where: {
    id: taskId, hidden: false,
    ...(action.homework ? { section: { in: ["lesson", "homework"] } } : { templateId: access.host.templateId!, section: "lesson" }),
    template: { unit: { course: { teacherId } } },
  } });
  if (!task || !lessonWriting(task) || (task.options as { teacherOnly?: boolean } | null)?.teacherOnly) return reply(404);

  // The timer also updates Answer.updatedAt. Bind to the actual answer, attempt and exact slot contents.
  const where = { ...scope, teacherId, taskType: "lesson_writing", status: "published" };
  const snapshot = async (client: Prisma.TransactionClient) => {
    const current = await client.lessonInstance.findFirst({ where: {
      id: member.id, teacherId, studentId, slotId: member.slotId, student: { teacherId, ...(access.role === "student" ? { userId: user.id } : {}) },
    }, include: { homework: true } });
    const host = await client.lessonInstance.findUnique({ where: { id: access.host.id } });
    const latest = await client.task.findUnique({ where: { id: task.id } });
    if (!current || !host || host.teacherId !== teacherId || host.slotId !== member.slotId ||
        (!action.homework && (host.templateId !== task.templateId || (host.live as LiveState | null)?.hidden?.includes(taskId))) ||
        !isDeepStrictEqual(task, latest)) return null;
    const listed = classroomHomework(current.homework, current.live, current.templateId);
    const assigned = isAssignedHomeworkTask(task, listed);
    const generation = readWritingWork(current.live).history?.[taskId]?.length ?? 0;
    if (!sameAnswerScope(action.answerScope, {
      revision: builderRevision(task.options) ?? null, assigned, generation: assigned ? generation : 0,
    })) return null;
    let row = await client.answer.findUnique({ where: { lessonInstanceId_taskId_studentId: scope } });
    if (action.homework) {
      if (!current.homework || !assigned || (task.templateId !== current.templateId &&
          !listed.taskIds.includes(taskId) && !listed.extraTaskIds.includes(taskId)) ||
          !row || row.status === "REVIEWED" || row.teacherReview || !draftWriting(task, row.payload)) return null;
    }
    if (!assigned && isEmptyPayload(row?.payload)) {
      row = await client.answer.findFirst({ where: {
        taskId, studentId, lessonInstanceId: { notIn: access.slot.map(m => m.id) },
        lessonInstance: { teacherId, studentId, templateId: task.templateId, startsAt: { lt: access.host.startsAt } },
        NOT: { payload: { equals: {} } },
      }, orderBy: { lessonInstance: { startsAt: "desc" } } });
    }
    const values = writingValues(task, row?.payload);
    const last = await client.aiReview.findFirst({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, input: true, final: true } });
    const source = createHash("sha256").update(JSON.stringify([scope, action.answerScope, generation, row?.id, row?.attempts, values])).digest("hex");
    const version = createHash("sha256").update(JSON.stringify([source, last?.id])).digest("hex");
    const fields = (last?.input as { source?: string } | undefined)?.source === source ? last?.final : null;
    return { values, version, fields, source };
  };
  if (action.type === "publish") {
    const result = await db.$transaction(async tx => {
      // Same lock order as class input. Concurrent edits and other teacher tabs must not overwrite this review.
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id IN (${member.id}, ${access.host.id}) ORDER BY id FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${task.id} FOR SHARE`;
      const saved = await snapshot(tx);
      if (!saved) return reply(409);
      const { values, version, source } = saved;
      if (action.version !== version || !isDeepStrictEqual(values, action.values)) return reply(409);
      if (!Object.values(values).some(text => text.trim())) return reply(422);
      if (!isDeepStrictEqual(values, Object.fromEntries(Object.entries(action.fields).map(([k, f]) => [k, f.text]))) ||
          Object.values(action.fields).some(f => f.spans.some(span => span.ai))) return reply(400);
      // Append only the teacher's explicit publication. No grade, homework write or delivery.
      await tx.aiReview.create({ data: { ...where, input: { source }, draft: {}, model: "teacher", final: action.fields, approvedAt: new Date() } });
      return reply(200);
    });
    // Notify after commit. Only the authorized read endpoint returns the annotations.
    if (result.ok) publish("class:" + access.host.id, "writingPublished", { sid: studentId, taskId });
    return result;
  }
  const saved = await snapshot(db);
  if (!saved) return reply(409);
  const { values, version, fields } = saved;
  if (!isDeepStrictEqual(values, action.values)) return reply(409);
  if (!Object.values(values).some(text => text.trim())) return reply(422);
  if (action.type === "read") return reply(200, { version, fields });
  if (!await rateLimit(`hw-writing-ai:${user.id}`, 12, 60)) return reply(429);
  try {
    const result = await suggestWritingEdits(values, user.id,
      [user.name, user.lastName, member.student.name, member.student.lastName], user.lang === "EN" ? "en" : "ru",
      materialWriting(task) || task.type === "essay" || task.type === "image");
    if ((await snapshot(db))?.version !== version) return reply(409);
    return reply(200, { ...result, version, fields });
  } catch (error) {
    const reason = error instanceof WritingAiError || error instanceof AiError ? error.code :
      error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "provider";
    return reply(reason === "input_limit" ? 413 : reason === "tariff" ? 403 : reason === "limit" ? 429 : reason === "timeout" ? 504 : 503);
  }
}
