import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { classAccess, type LiveState } from "@/lib/live/access";
import { rateLimit } from "@/lib/rate-limit";
import { lessonWriting } from "@/lib/class/lesson-writing";
import { isEmptyPayload } from "@/lib/class/carry";
import { builderRevision } from "@/lib/tasks/builder-revision";
import { materialWriting } from "@/lib/tasks/image-answer";
import { writingField, writingValues } from "@/lib/homework-writing";
import { suggestWritingEdits, WritingAiError } from "@/lib/homework-writing-ai";
import { AiError } from "@/lib/ai/gateway";

const command = z.object({
  taskId: z.string().min(1).max(100), studentId: z.string().min(1).max(100),
  revision: z.string().optional(), values: z.record(z.string().max(20000)),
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
      !access.host.templateId || (access.host.live as LiveState | null)?.hidden?.includes(taskId)) return reply(404);

  const teacherId = member.student.teacherId;
  const scope = { lessonInstanceId: member.id, studentId, taskId };
  const task = await db.task.findFirst({ where: {
    id: taskId, templateId: access.host.templateId, section: "lesson", hidden: false,
    template: { unit: { course: { teacherId } } },
  } });
  if (!task || !lessonWriting(task) || (task.options as { teacherOnly?: boolean } | null)?.teacherOnly) return reply(404);
  if (builderRevision(task.options) !== action.revision) return reply(409);

  // The timer also updates Answer.updatedAt. Bind to the actual answer, attempt and exact slot contents.
  const snapshot = async () => {
    let row = await db.answer.findUnique({ where: { lessonInstanceId_taskId_studentId: scope } });
    if (isEmptyPayload(row?.payload)) {
      row = await db.answer.findFirst({ where: {
        taskId, studentId, lessonInstanceId: { notIn: access.slot.map(m => m.id) },
        lessonInstance: { teacherId, studentId, templateId: task.templateId, startsAt: { lt: access.host.startsAt } },
        NOT: { payload: { equals: {} } },
      }, orderBy: { lessonInstance: { startsAt: "desc" } } });
    }
    const values = writingValues(task, row?.payload);
    const version = createHash("sha256").update(JSON.stringify([scope, action.revision, row?.id, row?.attempts, values])).digest("hex");
    return { values, version };
  };
  const { values, version } = await snapshot();
  if (!isDeepStrictEqual(values, action.values)) return reply(409);
  if (!Object.values(values).some(text => text.trim())) return reply(422);
  const where = { ...scope, teacherId, taskType: "lesson_writing", status: "published" };
  if (action.type === "read") {
    const last = await db.aiReview.findFirst({ where, orderBy: { createdAt: "desc" }, select: { input: true, final: true } });
    return reply(200, { version, fields: (last?.input as { version?: string } | undefined)?.version === version ? last?.final : null });
  }
  if (action.type === "publish") {
    if (action.version !== version) return reply(409);
    if (!isDeepStrictEqual(values, Object.fromEntries(Object.entries(action.fields).map(([k, f]) => [k, f.text]))) ||
        Object.values(action.fields).some(f => f.spans.some(span => span.ai))) return reply(400);
    // Append only the teacher's explicit publication. No grade, homework write or delivery.
    await db.aiReview.create({ data: { ...where, input: { version }, draft: {}, model: "teacher", final: action.fields, approvedAt: new Date() } });
    return reply(200);
  }
  if (!await rateLimit(`hw-writing-ai:${user.id}`, 12, 60)) return reply(429);
  try {
    const result = await suggestWritingEdits(values, user.id,
      [user.name, user.lastName, member.student.name, member.student.lastName], user.lang === "EN" ? "en" : "ru",
      materialWriting(task) || task.type === "essay" || task.type === "image");
    if ((await snapshot()).version !== version) return reply(409);
    return reply(200, { ...result, version });
  } catch (error) {
    const reason = error instanceof WritingAiError || error instanceof AiError ? error.code :
      error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "provider";
    return reply(reason === "input_limit" ? 413 : reason === "tariff" ? 403 : reason === "limit" ? 429 : reason === "timeout" ? 504 : 503);
  }
}
