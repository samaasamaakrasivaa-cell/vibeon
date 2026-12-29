import { recordHomeworkActions } from "@/lib/homework-evidence";
import { milestonesKey, markActivity } from "@/lib/homework-milestones";
import { Prisma } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { classTaskCanBeUsed } from "@/lib/class/apply-homework-template";
import { readWritingWork, writingLiveKey } from "@/lib/homework-writing";
import { classroomHomework } from "@/lib/class/homework-template";
import { isAssignedHomeworkTask } from "@/lib/homework-review";
import { db } from "@/lib/db";
import { classAccess } from "@/lib/live/access";
import { publish, withLock } from "@/lib/live/bus";
import { rateLimit } from "@/lib/rate-limit";
import { MAX_UPLOAD, readStored, removeStored, saveFile } from "@/lib/storage";
import type { TaskOptions } from "@/lib/tasks/catalog";
import { acceptsBuilderRevision } from "@/lib/tasks/builder-revision";

type Route = { params: Promise<{ id: string; file: string }> };
const privateDirectory = (lessonId: string) => `private/class-recordings/${lessonId}`;
const mimeByExtension = new Map([
  ["webm", "audio/webm"], ["ogg", "audio/ogg"], ["mp4", "audio/mp4"], ["wav", "audio/wav"],
]);
const failure = (status: number) => NextResponse.json({ ok: false }, { status });

export async function POST(req: NextRequest, { params }: Route) {
  const { id, file: taskId } = await params;
  const user = await getSessionUser();
  if (!user) return failure(401);
  const access = await classAccess(id, user);
  if (access?.role !== "student" || !access.own.studentId) return failure(403);
  const lesson = access.own;
  const sid = access.own.studentId;
  if (!(await rateLimit(`class-recording:${user.id}`, 30))) return failure(429);
  const task = await db.task.findUnique({ where: { id: taskId } });
  if (!task || !["record", "speak"].includes(task.type) ||
      (task.options as TaskOptions | null)?.teacherOnly ||
      (task.type === "speak" && (task.options as TaskOptions | null)?.aiTalk)) return failure(404);
  if (!await classTaskCanBeUsed(task, lesson.id, false)) return failure(403);
  const form = await req.formData().catch(() => null);
  const upload = form?.get("file");
  const generation = form?.get("generation") ?? "0";
  const taskRevision = form?.get("taskRevision");
  if (!acceptsBuilderRevision(task.options, taskRevision)) return failure(409);
  if (!(upload instanceof File) || !upload.size) return failure(400);
  if (upload.size > MAX_UPLOAD) return failure(413);
  const mime = upload.type.split(";")[0].trim().toLowerCase();
  if (![...mimeByExtension.values()].includes(mime)) return failure(415);

  return withLock(`answer:${lesson.id}:${taskId}`, async () => {
    if (!await classTaskCanBeUsed(task, lesson.id, false)) return failure(403);
    const where = { lessonInstanceId_taskId_studentId: { lessonInstanceId: lesson.id, taskId, studentId: sid } };

    // These private files deliberately have no Upload row and cannot be served by /api/files.
    const key = await saveFile(Buffer.from(await upload.arrayBuffer()), mime, privateDirectory(lesson.id));
    const recording = `/api/class/${lesson.id}/recording/${key.split("/").at(-1)}`;
    let hwDraft = false;
    try {
      const saved = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lesson.id} FOR UPDATE`;
        // Serialize with the Builder/history guard (lesson first, then Task).
        // A recording that began under an earlier prompt must never become
        // a response to a new exercise version while the upload was in flight.
        const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Task" WHERE id = ${taskId} FOR SHARE`;
        if (!locked.length) return false;
        const latest = await tx.task.findUnique({ where: { id: taskId } });
        if (!latest || latest.type !== task.type || latest.section !== task.section || !acceptsBuilderRevision(latest.options, taskRevision)) return false;
        const current = await tx.lessonInstance.findUniqueOrThrow({ where: { id: lesson.id }, include: { homework: true } });
        const assigned = isAssignedHomeworkTask(task, classroomHomework(current.homework, current.live, current.templateId));
        const work = readWritingWork(current.live);
        if (generation !== String(work.history?.[taskId]?.length ?? 0)) return false;
        hwDraft = assigned;
        const previous = await tx.answer.findUnique({ where });
        if ((task.section === "homework" && !assigned) || (assigned && previous?.status === "REVIEWED" &&
          (previous.teacherReview as { ok?: boolean } | null)?.ok !== false)) return false;
        const earlier = (previous?.payload ?? {}) as Prisma.JsonObject;
        if (assigned && previous?.status === "REVIEWED" && typeof earlier.recording === "string") {
          const recordings = (work.previousRecordings ??= {})[taskId] ??= [];
          recordings.push({ at: new Date().toISOString(), recording: earlier.recording, review: previous.teacherReview,
            comment: previous.shownToStudent ? (previous.teacherReview as { comment?: string } | null)?.comment : undefined });
          work.version++;
          await tx.lessonInstance.update({ where: { id: lesson.id }, data: {
            live: JSON.parse(JSON.stringify({ ...(current.live as object), [writingLiveKey]: work })),
          } });
        }
        if (assigned) await tx.lessonInstance.update({where:{id:lesson.id},data:{
          live: JSON.parse(JSON.stringify({...(current.live as object),[writingLiveKey]:work,
            [milestonesKey]:markActivity(current.live,[taskId],["started","filled","lastAction"],current.homework?.dueAt)})) }});
        const earlierRec = earlier.rec;
        const typed = earlierRec && typeof earlierRec === "object" && !Array.isArray(earlierRec)
          ? earlierRec as { transcript?: unknown; recording?: unknown } : null;
        const keepTyped = earlier.recording == null && typeof typed?.transcript === "string" && typed.transcript.trim() &&
          (typed.recording ?? null) == null ? typed.transcript : null;
        const payload = {
          ...earlier, recording, ...(assigned ? { hwDraft: true } : {}),
          rec: keepTyped ? { transcript: keepTyped, recording } : null,
        };
        const status = assigned ? "DRAFT" : previous?.status === "REVIEWED" ? "REVIEWED" : task.type === "record" ? "NEEDS_REVIEW" : "SUBMITTED";
        await tx.answer.upsert({ where, create: { lessonInstanceId: lesson.id, taskId, studentId: sid, payload, status },
          update: { payload, status, ...(assigned ? { teacherReview: Prisma.DbNull, shownToStudent: false, aiDraft: Prisma.DbNull } : {}) } });
        if (assigned) await recordHomeworkActions(tx, lesson.id, [
          ...(!previous || !earlier.recording ? [{ exerciseId: taskId, action: "started" as const }] : []),
          { exerciseId: taskId, action: "saved", recording: !!earlier.recording },
        ]);
        return true;
      });
      if (!saved) {
        await removeStored(key).catch(() => undefined);
        return failure(409);
      }
    } catch (error) {
      await removeStored(key).catch(() => undefined);
      throw error;
    }
    publish(`homework-review:${lesson.teacherId}`, "change", {});
    const channel = `class:${access.host.id}`;
    const writingChangedAt = Date.now();
    publish(channel, "answer", { taskId, key: "rec", value: null, by: user.id, sid, persisted: true, writingChangedAt });
    publish(channel, "answer", { taskId, key: "recording", value: recording, hwDraft, by: user.id, sid, persisted: true, writingChangedAt });
    return NextResponse.json({ ok: true, recording });
  });
}

export async function GET(req: NextRequest, { params }: Route) {
  const { id, file } = await params;
  const user = await getSessionUser();
  if (!user) return failure(401);
  const access = await classAccess(id, user);
  if (!access || (access.role === "student" && access.own.id !== id)) return failure(403);
  const match = /^[\w-]{24}\.(webm|ogg|mp4|wav)$/.exec(file);
  if (!match) return failure(404);
  const recording = await readStored(`${privateDirectory(id)}/${file}`);
  if (!recording) return failure(404);

  const headers = {
    "Content-Type": mimeByExtension.get(match[1])!,
    "Cache-Control": "private, no-store",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  };
  const range = req.headers.get("range");
  if (!range) return new NextResponse(new Uint8Array(recording.buf), { headers: { ...headers, "Content-Length": String(recording.size) } });
  const part = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = part?.[1] ? Number(part[1]) : Math.max(0, recording.size - Number(part?.[2]));
  const end = part?.[1] && part[2] ? Math.min(Number(part[2]), recording.size - 1) : recording.size - 1;
  if (!part || !(start <= end)) return new NextResponse(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${recording.size}` } });
  return new NextResponse(new Uint8Array(recording.buf.subarray(start, end + 1)), {
    status: 206,
    headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${recording.size}`, "Content-Length": String(end - start + 1) },
  });
}
