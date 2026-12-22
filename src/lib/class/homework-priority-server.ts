import { syncHomeworkSeries } from "../homework-evidence";
import "server-only";
import { createHash } from "node:crypto";
import { Prisma, type User } from "@prisma/client";
import { z } from "zod";
import { db } from "../db";
import { examInProgress, lockedAssignments, priorityEnabled } from "../homework-priority-server";
import { isAssignedHomeworkTask } from "../homework-review";
import { readWritingWork } from "../homework-writing";
import { withLessonLifecycleLock } from "../live/lesson-session";
import { classroomHomework, homeworkTaskIds } from "./homework-template";
import {
  assignmentOverrides, priorities, priorityAllowed, priorityScope, recordPriorities,
  type PriorityHomework, type PrioritySnapshot,
} from "./homework-priority";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u);
const command = z.object({
  type: z.literal("hwGroupPriority"),
  taskIds: z.array(id).min(1).max(100),
  priority: z.enum(priorities),
  recipient: id.optional(),
  includePersonal: z.boolean().optional(),
  versions: z.record(id, z.string().regex(/^[a-f0-9]{64}$/u)),
}).strict();

/** Even before a grade is published, an exam may already have its own bound prompt. */
export async function lockedExamTasks(client: Prisma.TransactionClient, teacherId: string,
  tasks: { id: string; type: string; templateId: string | null }[]) {
  const protectedIds = await lockedAssignments(client,tasks.map(t=>t.id));
  const keys = new Map<string, string>();
  for (const task of tasks) {
    const prefix = task.type === "essay" || task.type === "image" ? "ege38" : ["record", "speak"].includes(task.type) ? "ege-speaking4" : null;
    if (prefix && task.templateId) keys.set(`${prefix}-condition:v1:${teacherId}:${task.templateId}:${task.id}`, task.id);
  }
  if (!keys.size) return [...protectedIds];
  const found = await client.aiCache.findMany({ where: { key: { in: [...keys.keys()] } }, select: { key: true } });
  for (const row of found) protectedIds.add(keys.get(row.key)!);
  return [...protectedIds];
}

/** Snapshot only the assignment. Typing, feedback, private planning, and the board do not change this version. */
export function prioritySnapshot(live: unknown, homework: PriorityHomework, templateId: string | null,
  studentId: string | null, exams: string[] = []): PrioritySnapshot {
  const selected = classroomHomework(homework, live, templateId);
  const state = priorityScope(live);
  const scope = assignmentOverrides(live, homework, templateId);
  const personal = new Set(state.personal);
  const choices = Object.keys(state.versions).sort().map(key => [key, state.versions[key], personal.has(key)]);
  const work = readWritingWork(live);
  // Approval keys contain private source and revision IDs. Only the task ID
  // is needed for the editor and server-side eligibility check.
  const approved = Object.keys(work.ege38Approvals ?? {}).map(key => key.split(":",1)[0]);
  const locked = new Set([...exams, ...approved,
    ...Object.keys(work.ege38ByTask ?? {}).map((key) => key.split(":", 1)[0]),
    ...Object.keys(work.speaking4ByTask ?? {}).map((key) => key.split(":", 1)[0])]);
  const generations = Object.entries(work.history ?? {}).sort(([a],[b]) => a.localeCompare(b))
    .map(([key, history]) => [key, history.length]);
  const version = createHash("sha256").update(JSON.stringify([
    templateId, studentId, state.revision, choices, Object.entries(scope).sort(), selected.manual, selected.taskIds, selected.extraTaskIds, selected.removedTaskIds,
    selected.batches.map(b => [b.id, b.taskIds, !!b.closed]), generations,
  ])).digest("hex");
  return { version, values: state.values, versions:state.versions, personal: state.personal, locked: [...locked], overrides:scope };
}

type Result = { status: 200 | 400 | 403 | 409 };
export async function changeHomeworkPriority(lessonId: string, user: Pick<User,"id"|"role">, body: unknown): Promise<Result> {
  if (!priorityEnabled() || user.role !== "TEACHER") return { status: 403 };
  const parsed = command.safeParse(body);
  if (!parsed.success) return { status: 400 };
  const { taskIds, recipient, includePersonal, priority, versions } = parsed.data;
  if (new Set(taskIds).size !== taskIds.length || (recipient && includePersonal)) return { status: 400 };
  const origin = await db.lessonInstance.findFirst({
    where: { id: lessonId, teacherId: user.id }, select: { id: true, slotId: true },
  });
  if (!origin) return { status: 403 };
  try {
    return await withLessonLifecycleLock(user.id, origin, () => db.$transaction<Result>(async tx => {
      const where = { teacherId: user.id, ...(origin.slotId ? { slotId: origin.slotId } : { id: lessonId, slotId: null }) };
      const target = origin.slotId ? Prisma.sql`"slotId" = ${origin.slotId}` : Prisma.sql`id = ${lessonId} AND "slotId" IS NULL`;
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE "teacherId" = ${user.id} AND ${target} ORDER BY id FOR UPDATE`;
      const rows = await tx.lessonInstance.findMany({ where, orderBy: { id: "asc" },
        select: { id:true, status:true, templateId:true, live:true, homework:true, studentId:true,
          student: { select: { teacherId:true, status:true, userId:true } } },
      });
      const participants = rows.filter(r => r.studentId);
      const grouped = !!origin.slotId && participants.length > 1;
      if (!rows.some(row => row.id === lessonId) || participants.length !== Object.keys(versions).length) return { status: 409 };
      const tasks = await tx.task.findMany({
        where: { id: { in: taskIds }, template: { unit: { course: { teacherId: user.id } } } },
        select: { id:true, type:true, options:true, section:true, content:true, templateId:true, hidden:true },
      });
      if (tasks.length !== taskIds.length) return { status: 403 };
      if (!tasks.every(priorityAllowed) || (await lockedExamTasks(tx, user.id, tasks)).length) return { status: 400 };
      const changes: { id: string; live: Prisma.InputJsonValue; uid:string|null; retire:string[] }[] = [];
      const now = Date.now();
      for (const row of rows) {
        if (!row.studentId) continue;
        const snapshot = prioritySnapshot(row.live, row.homework, row.templateId, row.studentId);
        if (versions[row.id] !== snapshot.version) return { status: 409 };
        if (recipient && row.studentId !== recipient) continue;
        if (!row.student || row.student.teacherId !== user.id || row.student.status === "ARCHIVED") return { status: 403 };
        if (!["PLANNED","DONE"].includes(row.status)) return { status: 409 };
        const selection = classroomHomework(row.homework, row.live, row.templateId);
        const explicit = new Set(homeworkTaskIds(selection));
        const affected = new Map<string,string>();
        const retire: string[] = [];
        for (const task of tasks) {
          if (grouped && !recipient && !includePersonal && snapshot.personal.includes(task.id)) continue;
          if (snapshot.locked.includes(task.id) || examInProgress(row.live,task.id)) return { status: 400 };
          const current = task.templateId === rows[0].templateId;
          if (!current && !explicit.has(task.id)) return { status: 409 };
          const issued = isAssignedHomeworkTask(task, selection);
          const batch = selection.batches.find(b=>b.taskIds.includes(task.id));
          affected.set(task.id, issued ? batch?.id ?? "legacy" : "prepared");
          if (issued && priority !== "essential" && snapshot.values[task.id] !== priority) retire.push(task.id);
        }
        if (affected.size) changes.push({
          id: row.id, uid:row.student.userId, retire,
          live: recordPriorities(row.live, affected, priority, !!recipient && grouped, row.homework?.dueAt ?? null, now),
        });
      }
      if (!changes.length) return { status: recipient ? 403 : 409 };
      // No writes until the entire audience, including skipped exceptions, passed the version check.
      for (const change of changes) {
        await tx.lessonInstance.update({ where: { id: change.id }, data: { live: change.live }, select: { id: true } });
        await syncHomeworkSeries(tx, change.id);
        if (!change.uid || !change.retire.length) continue;
        // The same retirement policy as Homework's single-recipient editor.
        const where = { userId:change.uid, kind:{ in:["hw_due","homework_reminder"] },
          link:{ startsWith:"/class/"+change.id+"?" }, OR:change.retire.map(id=>({ link:{ endsWith:"#task-"+id } })) };
        await tx.delivery.updateMany({ where:{ userId:change.uid, status:"pending", notification:{ is:where } },
          data:{ status:"cancelled" } });
        await tx.notification.updateMany({ where, data:{ kind:"hw_retired", readAt:new Date(now) } });
      }
      return { status: 200 };
    }, { isolationLevel: "Serializable" }));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return { status: 409 };
    throw error;
  }
}
