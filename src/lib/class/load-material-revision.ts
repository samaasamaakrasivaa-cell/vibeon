import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { roomChannel } from "../live/bus";
import { db } from "../db";
import type { classAccess, LiveState } from "../live/access";
import { classroomHomework, homeworkTaskIds } from "./homework-template";
import { materialRevision, type MaterialTask } from "./material-revision";

type Access = NonNullable<Awaited<ReturnType<typeof classAccess>>>;

/** Metadata only by default. The live room also requests its own scoped state. */
export async function loadMaterialRevision(access: Access, preview: boolean, known: string | null = null) {
  const role = access.role === "teacher" && !preview ? "teacher" : "student";
  const ids = role === "teacher" ? access.slot.map(member => member.id) : [access.lesson.id];
  const teacherId = access.host.teacherId;
  return db.$transaction(async tx => {
    const host = await tx.lessonInstance.findFirst({
      where: { id: access.host.id, teacherId },
      select: { templateId: true, live: true, note: known !== null },
    });
    if (!host) return null;
    const templateId = host.templateId;
    const live = (host.live ?? {}) as LiveState;
    const members = await tx.lessonInstance.findMany({
      where: { id: { in: ids }, teacherId },
      select: { id: true, studentId: true, templateId: true, live: true, homework: true, studentNote: known !== null },
      orderBy: { id: "asc" },
    });
    if (!members.some(member => member.id === access.lesson.id && member.studentId === access.lesson.studentId))
      return null;
    const assignments = members.map(member => classroomHomework(member.homework, member.live, member.templateId));
    const earlierIds = [...new Set(assignments.flatMap(homeworkTaskIds))];
    const template = templateId && teacherId ? await tx.lessonTemplate.findFirst({
      where: { id: templateId, unit: { course: { teacherId } } },
      select: { id: true, title: true, sections: true },
    }) : null;
    if (templateId && !template) return null;
    // The poll reads metadata and the database computes the content digest. An
    // unrelated note/timing/answer update is not part of this query or revision.
    // Keep ownership in the SQL even for earlier-template homework references.
    const tasks = teacherId && (templateId || earlierIds.length) ? await tx.$queryRaw<MaterialTask[]>(Prisma.sql`
      SELECT t.id, t."templateId", t.type, t.title, t.section, t."rubricId", t.hidden, t."order", t.options,
        encode(sha256(convert_to(t.content, 'UTF8')), 'hex') AS "contentDigest"
      FROM "Task" AS t
      JOIN "LessonTemplate" AS l ON l.id = t."templateId"
      JOIN "Unit" AS u ON u.id = l."unitId"
      JOIN "Course" AS c ON c.id = u."courseId"
      WHERE c."teacherId" = ${teacherId}
        AND (t."templateId" = ${templateId}${earlierIds.length
          ? Prisma.sql` OR t.id IN (${Prisma.join(earlierIds)})`
          : Prisma.empty})
    `) : [];
    let room;
    if (known !== null && !preview) {
      // Do not expose raw live JSON, other pupils' notes or transient pointers.
      const state = {
        teacher: host.note ?? "",
        notes: members.map(m => ({ sid: m.studentId ?? "_", text: m.studentNote ?? "" })),
        navigation: role === "student" ? { spotlight: live.spotlight, classNavigation: live.classNavigation } : undefined,
      };
      const tag = createHash("sha256").update(JSON.stringify([access.host.id, role, templateId, live.templatePinnedAt, state])).digest("hex");
      room = { tag, channel: roomChannel(access.host.id), now: Date.now(), state: known === tag ? undefined : state };
    }
    return {
      room, templateId, pinnedAt: live.templatePinnedAt ?? 0,
      materialRevision: materialRevision({
        role, template, tasks, assignments, liveHidden: live.hidden,
      }),
    };
  }, { isolationLevel: "RepeatableRead" });
}
