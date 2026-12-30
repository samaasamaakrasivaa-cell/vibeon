import { getSessionUser } from "@/lib/auth/session";
import { classAccess, type LiveState } from "@/lib/live/access";
import { db } from "@/lib/db";
import { readWritingWork } from "@/lib/homework-writing";
import { builderRevision } from "@/lib/tasks/builder-revision";
import { buttonTest, testRoundToken } from "@/lib/tasks/test-result";
import { cleanTags } from "@/lib/tasks/tags";
import { carriedOne, isEmptyPayload } from "@/lib/class/carry";
import { classroomHomework, homeworkTaskIds } from "@/lib/class/homework-template";
import { isAssignedHomeworkTask } from "@/lib/homework-review";
import { parse } from "@/lib/tasks/parse";
import { attemptKey, difficultyItems, wholeDifficulty } from "@/lib/class/difficulties";
import { displayDifficulties, itemIdentities, readDifficulties, recordDifficulty } from "@/lib/class/difficulty-store";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };
const error = (status: number) => new Response(null, { status, headers });

async function teacher(ctx: Context) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return;
  const access = await classAccess((await ctx.params).id, user);
  if (access?.role === "teacher") return { userId: user.id, ...access };
}

// The normal homework panel only projects history for currently assigned
// exercises. A removed/reassigned exercise still has a generation.
function generations(slot: { id: string; live: unknown }[]) {
  return Object.fromEntries(slot.map(member => [member.id, Object.fromEntries(
    Object.entries(readWritingWork(member.live).history ?? {}).map(([task, entries]) => [task, entries.length])
  )]));
}

export async function GET(_req: Request, ctx: Context) {
  const access = await teacher(ctx);
  if (!access) return error(403);
  const snapshot = await displayDifficulties(db, access.userId, access.slot.map(l => l.id));
  return Response.json({ ...snapshot, generations: generations(access.slot) }, { headers });
}

export async function POST(req: Request, ctx: Context) {
  const access = await teacher(ctx);
  if (!access) return error(403);
  if (!req.headers.get("content-type")?.startsWith("application/json")) return error(400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body.on !== "boolean" || !Number.isSafeInteger(body.index) || body.index < 0 ||
      typeof body.task !== "string" || typeof body.sid !== "string") return error(400);
  const { userId, slot, host } = access;
  const member = slot.find(l => l.studentId === body.sid && l.id === body.lesson);
  if (!member?.studentId || member.student?.teacherId !== userId) return error(403);
  const sid = member.studentId;
  return db.$transaction(async tx => {
    // Same lock order as reset/retry. Never write to Answer or the public event bus.
    await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${member.id} FOR UPDATE`;
    const lesson = await tx.lessonInstance.findUnique({ where: { id: member.id }, include: { homework: true } });
    const current = member.id === host.id ? lesson : await tx.lessonInstance.findUnique({ where: { id: host.id } });
    if (!lesson || !current?.templateId || lesson.studentId !== sid || lesson.teacherId !== userId ||
        current.teacherId !== userId || lesson.slotId !== current.slotId || lesson.slotId !== member.slotId) return error(409);
    const template = body.template;
    if (typeof template !== "string" || !template) return error(400);
    await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${body.task} AND "templateId" = ${template} FOR SHARE`;
    const task = await tx.task.findFirst({ where: { id: body.task, templateId: template, section: { in: ["lesson", "homework"] }, hidden: false,
      template: { unit: { course: { teacherId: userId } } } } });
    if (!task || (task.options as { teacherOnly?: boolean } | null)?.teacherOnly) return error(409);
    const homework = classroomHomework(lesson.homework, lesson.live, lesson.templateId);
    // Automatic assignment only covers the pinned template. An older template needs explicit evidence.
    const assigned = !!lesson.homework && isAssignedHomeworkTask(task, homework) &&
      (template === current.templateId || homeworkTaskIds(homework).includes(task.id));
    if ((body.homework || task.section === "homework" || template !== current.templateId) && !assigned) return error(409);
    if (body.whole !== undefined && (body.whole !== true || body.index !== 0 || !wholeDifficulty(task))) return error(400);
    const items = difficultyItems(task);
    if (body.index >= items.length) return error(409);
    const saved = await readDifficulties(tx, userId, [lesson.id]);
    const answer = await tx.answer.findUnique({ where: { lessonInstanceId_taskId_studentId: {
      lessonInstanceId: lesson.id, studentId: sid, taskId: task.id,
    } }, select: { payload: true } });
    const previous = !assigned && (!answer || isEmptyPayload(answer.payload)) && lesson.templateId === template
      ? await carriedOne(lesson.id, sid, task.id) : null;
    const scope = { lesson: lesson.id, sid, task: task.id, template, pin: (current.live as LiveState)?.templatePinnedAt ?? 0,
      generation: readWritingWork(lesson.live).history?.[task.id]?.length ?? 0,
      round: testRoundToken((previous?.payload ?? answer?.payload) as Record<string, unknown> | undefined),
      revision: builderRevision(task.options) ?? null, reset: saved.resets[JSON.stringify([lesson.id, task.id])] ?? "" };
    if (attemptKey(scope) !== attemptKey(body)) return error(409);
    const itemId = itemIdentities(task.type, body.whole ? [items] : items)[body.index];
    const option = body.option;
    const active = saved.flags.find(f => attemptKey(f) === attemptKey(scope) && f.itemId === itemId &&
      f.option === option && f.whole === body.whole);
    if (option !== undefined && body.on && !active) {
      const parsed = task.type === "test" && parse("test", task.content);
      const question = parsed && parsed.kind === "test" && parsed.qs[body.index];
      const result = (previous?.payload ?? answer?.payload) as { ans?: number[][]; checked?: boolean } | null;
      const selected = result?.ans?.[body.index];
      if (!question || !Number.isSafeInteger(option) || option < 0 || option >= question.options.length ||
          question.correct.includes(option) || !Array.isArray(selected) || !selected.includes(option) ||
          (buttonTest(task) && result?.checked !== true)) return error(409);
    }
    if (!body.on && active) {
      if (active.id !== body.id) return error(409);
      await tx.note.update({ where: { id: active.id, userId }, data: { done: true } });
    } else if (body.on && !active) {
      const tags = cleanTags((task.options as { tags?: unknown })?.tags);
      await recordDifficulty(tx, userId, { ...scope, itemId, option, whole: body.whole, index: body.index, type: task.type, title: task.title,
        topic: tags?.topic, topicName: tags?.topicName, itemTopic: body.whole ? undefined : tags?.items?.[body.index] });
    }
    const snapshot = await displayDifficulties(tx, userId, slot.map(l => l.id));
    return Response.json({ ...snapshot, generations: generations(slot) }, { headers });
  });
}
