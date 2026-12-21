import "server-only";
import { Prisma, type User } from "@prisma/client";
import { db } from "../db";
import { publish } from "./bus";
import { lessonOccurrence, withLessonLifecycleLock } from "./lesson-session";
import { changeMeeting, type MeetingAction, type MeetingVersion, type SessionMeeting } from "./session-meeting";

export function meetingsEnabled() {
  return process.env.CLASS_MEETINGS !== "off";
}

type Lesson = { id: string; slotId: string | null; startsAt: Date; live: unknown };

// Automatic schedule accounting marks past slots DONE without finishing
// the classroom. Allow a short overrun and explicit continuation on that record.
export function meetingAvailable(lesson:Pick<Lesson,"startsAt"|"live"> & {
  status:string; finishedAt:Date|null; durationMin:number;
}) {
  // Moving a previously finished slot back to PLANNED gives it a new
  // revision. Keep finishedAt as history, just as the normal finish flow does.
  if (lesson.status === "PLANNED") return !lesson.finishedAt || lessonOccurrence(lesson).revision !== null;
  if (lesson.finishedAt) return false;
  const end = +lesson.startsAt + lesson.durationMin * 60000;
  return lesson.status === "DONE" && Date.now() >= end &&
    (Date.now() <= end + 30*60000 || readMeeting(lesson).endedAt !== null || readMeeting(lesson).sequence > 0);
}

export function readMeeting(lesson: Pick<Lesson, "startsAt" | "live">): SessionMeeting {
  const occurrence = lessonOccurrence(lesson);
  const state = (lesson.live as { lessonSession?: Partial<SessionMeeting> & { startedFor?: number } } | null)?.lessonSession;
  if (!state || state.startsAt !== occurrence.startsAt) {
    return { ...occurrence, sequence: 0, endedAt: null,
      startedAt: state?.startedFor === occurrence.startsAt ? occurrence.startsAt : null };
  }
  return {
    ...occurrence, sequence: state.sequence ?? 0,
    startedAt: state.startedAt ?? null, endedAt: state.endedAt ?? null,
  };
}

export async function transitionMeeting(
  teacher: Pick<User, "id" | "role">, host: Pick<Lesson, "id" | "slotId">, version: MeetingVersion, action: MeetingAction,
) {
  if (!meetingsEnabled() || teacher.role !== "TEACHER") return null;
  return withLessonLifecycleLock(teacher.id, host, async () => {
    const changed = await db.$transaction(async tx => {
      const [profile] = await tx.$queryRaw<{userId:string}[]>`
        SELECT "userId" FROM "TeacherProfile" WHERE "userId"=${teacher.id} AND "blockedAt" IS NULL FOR SHARE`;
      if (!profile) return null;
      const match = host.slotId ? Prisma.sql`"slotId" = ${host.slotId}` : Prisma.sql`id = ${host.id} AND "slotId" IS NULL`;
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "LessonInstance" WHERE "teacherId" = ${teacher.id} AND ${match} ORDER BY id FOR UPDATE
      `;
      if (locked[0]?.id !== host.id) return null;
      const roster = await tx.lessonInstance.findMany({
        where: { id: { in: locked.map(l => l.id) } },
        select: { id: true, live: true, status: true, startsAt: true, finishedAt:true, durationMin:true, student: { select: { status: true, userId: true, teacherId: true } } },
      });
      const source = roster.find(l => l.id === host.id);
      // A cancelled member can still be the storage host for an active group.
      const current = roster.filter(meetingAvailable);
      if (!source || !current.length || roster.some(l => l.status === "DONE" && !meetingAvailable(l)) ||
          current.some(l => +l.startsAt !== version.startsAt)) return null;
      const result = changeMeeting(readMeeting(source), version, action, Date.now());
      if (result.status === "stale") return null;
      const recipients = current.flatMap(({ student, id }) =>
        student?.userId && student.status === "ACTIVE" && student.teacherId === teacher.id ? [[student.userId,id] as const] : []);
      if (result.status === "updated") {
        const session = result.session;
        const state = { ...session, startedFor: session.startedAt === null ? null : session.startsAt };
        await tx.$executeRaw`
          UPDATE "LessonInstance" SET live = jsonb_set(coalesce(nullif(live,'null'::jsonb),'{}'::jsonb),
            '{lessonSession}', ${JSON.stringify(state)}::jsonb)
          WHERE id IN (${Prisma.join([...new Set([source.id, ...current.map(l => l.id)])])})
        `;
      }
      return { result, recipients };
    });
    if (!changed) return null;
    if (changed.result.status === "updated") {
      for (const [userId,lessonId] of new Map(changed.recipients)) {
        // Each group member can only navigate to their own instance.
        publish("practice:" + userId, "meeting", action === "end" ? { endedId:lessonId } : { readyId:lessonId });
      }
      publish("meeting:" + host.id, "meeting", changed.result.session);
    }
    return changed.result.session;
  });
}

export async function invalidatePracticeSchedule(teacherId:string, lesson:Pick<Lesson,"id"|"slotId">) {
  const rows = await db.lessonInstance.findMany({
    where:{teacherId,...(lesson.slotId ? {slotId:lesson.slotId} : {id:lesson.id})},
    orderBy:{id:"asc"}, select:{id:true,student:{select:{userId:true}}},
  });
  for (const row of rows) if (row.student?.userId) publish("practice:"+row.student.userId,"meeting",{endedId:row.id});
  if (rows.length) publish("meeting:"+rows[0].id,"reload",{});
}
