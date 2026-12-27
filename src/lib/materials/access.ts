import "server-only";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";

export async function grant(tx: Prisma.TransactionClient, teacherId: string, students: string[], ids: string[], source: string) {
  const recipients = [...new Set(students)], templates = [...new Set(ids)];
  if (!recipients.length || !templates.length) return 0;
  const [count, owned] = await Promise.all([
    tx.student.count({ where: { id: { in: recipients }, teacherId } }),
    tx.lessonTemplate.count({ where: { id: { in: templates }, unit: { course: { teacherId } } } }),
  ]);
  if (count !== recipients.length || owned !== templates.length) throw new Error("Invalid material scope");
  const result = await tx.materialAccess.createMany({ data: recipients.flatMap(studentId =>
    templates.map(templateId => ({ studentId, templateId, source }))), skipDuplicates: true });
  return result.count;
}

export async function pinAccess(tx: Prisma.TransactionClient, teacherId: string, slotIds: string[], templateId: string,
  previous: string | null, progress: "done" | "paused" | null) {
  const slot = await tx.lessonInstance.findMany({ where: { id: { in: slotIds }, teacherId, status: { not: "CANCELLED" } },
    select: { studentId: true, startedAt: true, status: true, startsAt: true } });
  const students = slot.flatMap(x => x.studentId ? [x.studentId] : []);
  await grant(tx, teacherId, students, [templateId], "pin");
  if (previous && previous !== templateId && progress) {
    // Explicit teacher decision about the previous material. Never infer it from a meeting end.
    // A template on a planned meeting may have never been issued. Match classAccess:
    // only actual attendees need a missing receipt. Other recipients already have one.
    const attended = slot.flatMap(x => x.studentId && (x.startedAt || (x.status === "DONE" && x.startsAt <= new Date())) ? [x.studentId] : []);
    await grant(tx, teacherId, attended, [previous], "pin");
    await tx.materialAccess.updateMany({ where: { templateId: previous, studentId: { in: students } }, data: { progress } });
  }
}

export async function libraryFor(studentId: string, teacherId: string) {
  const rows = await db.materialAccess.findMany({
    where: { studentId, student: { teacherId }, template: { unit: { course: { teacherId } } } },
    orderBy: [{ template: { unit: { course: { order: "asc" } } } }, { template: { unit: { order: "asc" } } },
      { template: { order: "asc" } }, { templateId: "asc" }],
    select: { progress: true, attempts: { take: 1, select: { taskId: true } },
      template: { select: { id: true, title: true, unit: { select: { id: true, title: true, course: { select: { id: true, title: true } } } } } } },
  });
  const worked = await db.answer.findMany({ where: { studentId, lessonInstance: { studentId, teacherId },
    task: { templateId: { in: rows.map(r => r.template.id) }, section: "lesson" }, OR: [{ lessonMs: { gt: 0 } }, { lessonInstance: { homework: null } }], NOT: { payload: { equals: {} } } },
    select: { task: { select: { templateId: true } } } });
  const started = new Set(worked.map(r => r.task.templateId));
  return rows.map(({ template: t, progress, attempts }) => ({
    id: t.id, title: t.title, unit: t.unit.title, uid: t.unit.id, course: t.unit.course.title, cid: t.unit.course.id,
    status: progress === "done" ? "done" : progress === "paused" || attempts.length || started.has(t.id) ? "started" : "open",
  }));
}
