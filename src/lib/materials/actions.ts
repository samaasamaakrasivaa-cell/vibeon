"use server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { publicLearnerAnswer } from "@/lib/class/lesson-answers";
import type { Rubric, TaskOptions, TaskType } from "@/lib/tasks/catalog";
import { isFreeSort, validSort } from "@/lib/tasks/free-columns";
import { decodeSet, encodeSet } from "@/lib/tasks/wordset";
import { sha256 } from "@/lib/auth/crypto";
import { grant, libraryFor } from "./access";

const key = z.string().min(1).max(128);
async function student() {
  const me = await requireUser("STUDENT");
  return db.student.findUniqueOrThrow({ where: { userId: me.id }, select: { id: true, teacherId: true } });
}
export async function materials() {
  const s = await student();
  return libraryFor(s.id, s.teacherId);
}
export async function audiences() {
  const { id: teacherId } = await requireUser("TEACHER");
  const [students, groups] = await Promise.all([
    db.student.findMany({ where: { teacherId, status: { not: "ARCHIVED" } }, select: { id: true, name: true, lastName: true }, orderBy: { name: "asc" } }),
    db.group.findMany({ where: { teacherId }, select: { id: true, title: true, members: { where: { student: { teacherId, status: { not: "ARCHIVED" } } }, select: { studentId: true } } } }),
  ]);
  return [...students.map(s => ({ id: "s:"+s.id, name: [s.name,s.lastName].filter(Boolean).join(" "), members: [s.id] })),
    ...groups.filter(g => g.members.length).map(g => ({ id: "g:"+g.id, name: g.title+" · "+g.members.length, members: g.members.map(m => m.studentId).sort() }))];
}
export async function openMaterials(target: string, expected: string[], ids: string[]) {
  const { id: teacherId } = await requireUser("TEACHER");
  key.parse(target);
  z.array(key).min(1).max(100).parse(ids);
  z.array(key).min(1).parse(expected);
  return db.$transaction(async tx => {
    const students = await tx.student.findMany({ where: { teacherId, status: { not: "ARCHIVED" },
      ...(target.startsWith("g:") ? { groups: { some: { groupId: target.slice(2), group: { teacherId } } } } : { id: target.slice(2) }) },
      select: { id: true } });
    const actual = students.map(s => s.id).sort();
    if (!/^[gs]:/.test(target) || JSON.stringify(actual) !== JSON.stringify(expected)) return null;
    return grant(tx, teacherId, actual, ids, "manual");
  }, { isolationLevel: "Serializable" });
}

export async function previewMaterial(templateId: string) {
  const { id: teacherId } = await requireUser("TEACHER");
  return db.task.findMany({ where: { templateId: key.parse(templateId), template: { unit: { course: { teacherId } } }, section: "lesson" },
    select: { title: true, type: true, content: true, id: true, options: true }, orderBy: { order: "asc" } });
}

async function visible(tx: Prisma.TransactionClient, s: Awaited<ReturnType<typeof student>>, templateId: string, taskId?: string) {
  const template = await tx.lessonTemplate.findFirst({ where: { id: key.parse(templateId), unit: { course: { teacherId: s.teacherId } },
    recipients: { some: { studentId: s.id, student: { teacherId: s.teacherId } } } },
    select: { title: true, sections: true, tasks: { where: { id: taskId, section: "lesson", hidden: false },
      orderBy: { order: "asc" }, select: { id: true, rubricId: true, title: true, type: true, content: true, options: true } } } });
  if (!template) return null;
  // A group stores visibility on the host. Do not read personal work from its state.
  const masks = await tx.$queryRaw<{ task: string }[]>`
    SELECT DISTINCT jsonb_array_elements_text(CASE WHEN jsonb_typeof(host.live->'hidden')='array'
      THEN host.live->'hidden' ELSE '[]'::jsonb END) AS task
    FROM "LessonInstance" host
    WHERE host."teacherId"=${s.teacherId} AND host.live ? 'hidden'
    AND (host."studentId"=${s.id} OR host."slotId" IN
      (SELECT m."slotId" FROM "LessonInstance" m WHERE m."studentId"=${s.id} AND m."teacherId"=${s.teacherId}))
  `;
  const hidden = new Set(masks.map(m=>m.task));
  const rubrics = (Array.isArray(template.sections) ? template.sections as Rubric[] : []).filter(x => x?.id);
  return { title: template.title, tasks: template.tasks.flatMap(task => {
    const o = (task.options ?? {}) as TaskOptions;
    if (hidden.has(task.id) || o.teacherOnly || o.hidden || task.type === "note") return [];
    // Only presentation fields. Private solutions, teacher prompts, hidden
    // helpers and builder lineage must not cross the server boundary.
    const { nonum, checkMode, mode, split, seriesSize, limitWords, limitSec, showScript,
      src, images, layout, pics, url, label, ns, check, multi, across, clipStart, clipEnd,
      markRequired, markable, answer, fixed, checkpointAudio } = o;
    const options: TaskOptions = { nonum, checkMode, mode, split, seriesSize, limitWords, limitSec,
      showScript, script: showScript ? o.script : undefined, src, images, layout, pics, url, label, ns, check,
      multi, across, clipStart, clipEnd, markRequired, markable, answer, fixed, checkpointAudio,
      help: o.help?.hidden ? undefined : o.help, noreveal: true };
    const set = task.type === "wordset" ? decodeSet(task.content) : undefined;
    const content = set ? encodeSet({ ...set, entries: set.entries.map(entry=>({
      word: entry.word, definition: set.definition ? entry.definition : "",
      translation: set.translation ? entry.translation : "", examples: set.examples ? entry.examples : [],
    })) }) : task.content;
    const rubric = rubrics.find(r => r.id === task.rubricId) ?? rubrics[0];
    return [{ ...task, content, type: task.type as TaskType, options, rubricId: rubric?.id ?? "", section: rubric?.title ?? "",
      revision: sha256(JSON.stringify(task)) }];
  }) };
}
export async function readMaterial(templateId: string) {
  const s = await student();
  return db.$transaction(async tx => {
    const view = await visible(tx, s, templateId);
    if (!view) return null;
    const taskId = { in: view.tasks.map(t => t.id) };
    const attempts = await tx.$queryRaw<{ taskId: string; revision: string; version: number; payload: Prisma.JsonValue }[]>`
      SELECT DISTINCT ON ("taskId",revision) "taskId",revision,version,payload
      FROM "MaterialAttempt" WHERE "studentId"=${s.id} AND "templateId"=${templateId}
      ORDER BY "taskId", revision, version DESC
    `;
    const past = await tx.answer.findMany({ where: { taskId, studentId: s.id, lessonInstance: { studentId: s.id, teacherId: s.teacherId },
      OR: [{ lessonMs: { gt: 0 } }, { lessonInstance: { homework: null } }], NOT: { payload: { equals: {} } } }, orderBy: { updatedAt: "desc" }, distinct: ["taskId"], select: { taskId: true, payload: true } });
    return { ...view, tasks: view.tasks.map(t => {
      const a = attempts.find(x => x.taskId === t.id && x.revision === t.revision);
      const old = isFreeSort(t.type) ? undefined : past.find(x => x.taskId === t.id);
      return { ...t, version: a?.version ?? 0, answer: publicLearnerAnswer((a?.payload ?? old?.payload ?? {}) as Record<string, unknown>) };
    }) };
  }, { isolationLevel: "RepeatableRead" });
}
export async function saveMaterial(templateId: string, taskId: string, revision: string, version: number, answer: Record<string, unknown>) {
  const s = await student();
  key.parse(taskId);
  z.number().int().min(0).max(2147483646).parse(version);
  if (!answer || typeof answer !== "object" || Array.isArray(answer) || JSON.stringify(answer).length > 150000) return false;
  return db.$transaction(async tx => {
    const task = (await visible(tx, s, templateId, taskId))?.tasks[0];
    if (!task || task.revision !== revision) return false;
    if (isFreeSort(task.type)) {
      if (!validSort(task, answer.place)) return false;
    }
    const result = await tx.materialAttempt.createMany({ data: [{ studentId: s.id, templateId, taskId, revision,
      version: version+1, payload: answer as Prisma.InputJsonObject }], skipDuplicates: true });
    return result.count === 1;
  });
}
