import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type Task } from "@prisma/client";
import { readWritingWork } from "../homework-writing";
import { taskHasCriteriaWork } from "../homework-writing-publication";
import { isAssignedHomeworkTask } from "../homework-review";
import { classroomHomework } from "../class/homework-template";
import { revisionSlots } from "../tasks/revision-slots";
import { isArchivedMaterial } from "../tasks/archived-material";
import { lockBuilderTemplates } from "./builder-history";

export type Edit = Pick<Task, "type" | "content" | "title"> & { options: unknown };
export type RevisionChoice = { proof: string; clear: number[]; homework: boolean; blank: boolean };
export type Impact = {
  proof: string;
  changed: number[];
  uncertain: boolean;
  open: number;
  frozen: number;
  homework: number;
  fixedHomework: number;
};
const object = (v: unknown) => (v ?? {}) as Prisma.JsonObject;
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

// Keep every original row and reference on the old card. Only an explicit,
// still-current preview can fork the active material and copy unfinished work.
export async function cardRevision(
  tx: Prisma.TransactionClient,
  teacherId: string,
  templateId: string,
  id: string,
  edit: Edit,
  initial?: Edit,
  choice?: RevisionChoice,
) {
  if (choice) await lockBuilderTemplates(tx, [templateId]);
  const card = await tx.task.findFirst({ where: { id, templateId, template: { unit: { course: { teacherId } } } } });
  if (!card || isArchivedMaterial(card.section)) return null;
  const old = object(card.options);
  if (
    initial &&
    (initial.title !== card.title ||
      initial.type !== card.type ||
      initial.content !== card.content ||
      !isDeepStrictEqual(initial.options, old))
  )
    return null;
  const options = object(edit.options);
  if (!!old.teacherOnly !== !!options.teacherOnly || !!old.hidden !== !!options.hidden) return null;
  if (choice) {
    // A classroom write can already hold the instance lock before requesting
    // a task lock. Fail fast and ask for a fresh preview in that case.
    await tx.$queryRaw`SELECT l.id FROM "LessonInstance" l WHERE l."teacherId"=${teacherId} AND (
      l."templateId"=${templateId} OR EXISTS (SELECT 1 FROM "Homework" h WHERE h."lessonInstanceId"=l.id
        AND (${id}=ANY(h."taskIds") OR ${id}=ANY(h."extraTaskIds"))))
      ORDER BY l.id FOR UPDATE OF l NOWAIT`;
    await tx.$queryRaw`SELECT id FROM "Answer" WHERE "taskId"=${id} ORDER BY id FOR UPDATE NOWAIT`;
    await tx.$queryRaw`SELECT h.id FROM "Homework" h JOIN "LessonInstance" l ON h."lessonInstanceId"=l.id
      WHERE l."teacherId"=${teacherId} AND (l."templateId"=${templateId} OR
        ${id}=ANY(h."taskIds") OR ${id}=ANY(h."extraTaskIds")) ORDER BY h.id FOR UPDATE OF h NOWAIT`;
  }
  const lessons = await tx.lessonInstance.findMany({
    where: {
      teacherId,
      OR: [{ templateId }, { homework: { OR: [{ taskIds: { has: id } }, { extraTaskIds: { has: id } }] } }],
    },
    orderBy: { id: "asc" },
    select: {
      id: true,
      slotId: true,
      studentId: true,
      templateId: true,
      status: true,
      finishedAt: true,
      live: true,
      homework: true,
      answers: {
        where: { taskId: id },
        select: {
          id: true,
          studentId: true,
          payload: true,
          status: true,
          teacherReview: true,
          shownToStudent: true,
          aiDraft: true,
          attempts: true,
        },
      },
    },
  });
  // Lesson writing publishes separately from Answer. The publisher locks
  // the same lesson before writing, so a new publication invalidates preview.
  const reviews = await tx.aiReview.findMany({
    where: { teacherId, taskId: id, taskType: "lesson_writing", status: { in: ["published", "approved"] },
      lessonInstanceId: { in: lessons.map((l) => l.id) } },
    select: { id: true, lessonInstanceId: true, studentId: true, status: true },
    orderBy: { id: "asc" },
  });
  const reviewed = new Set(reviews.map((r) => JSON.stringify([r.lessonInstanceId, r.studentId])));
  const plan = lessons.map((l) => {
    const annotated = reviewed.has(JSON.stringify([l.id, l.studentId]));
    const hw = l.homework,
      live = object(l.live);
    const assigned = isAssignedHomeworkTask(card, classroomHomework(hw, live, l.templateId));
    const answer = l.answers.find(
      (a) =>
        a.studentId === l.studentId &&
        (Object.keys(object(a.payload)).length ||
          a.status !== "DRAFT" ||
          a.shownToStudent ||
          a.attempts ||
          a.teacherReview ||
          a.aiDraft),
    );
    const payload = object(answer?.payload);
    const thread = JSON.stringify(live.homeworkWritingV1 ?? {}).includes(JSON.stringify(id));
    const protectedWork =
      annotated || thread || taskHasCriteriaWork(readWritingWork(live), id) ||
      !!(
        answer &&
        (answer.shownToStudent ||
          answer.teacherReview ||
          answer.aiDraft ||
          answer.attempts ||
          payload.checked ||
          payload.talkFinished ||
          payload.gnotes ||
          payload.corr ||
          payload.corrSent ||
          payload.rounds ||
          ["REVIEWED", "AUTO_CHECKED"].includes(answer.status) ||
          (assigned && answer.status !== "DRAFT" && !payload.hwDraft))
      );
    const transferable =
      assigned &&
      hw?.status === "ASSIGNED" &&
      !protectedWork &&
      (hw.taskIds.includes(id) || hw.extraTaskIds.includes(id) || !hw.manual);
    const active = assigned
      ? transferable
      : l.templateId === templateId && l.status === "PLANNED" && !l.finishedAt && !protectedWork;
    return { l, hw, assigned, transferable, active, answer, payload, annotated };
  });
  const slots = revisionSlots(card, edit);
  const proof = digest([
    card,
    edit,
    reviews,
    plan.map(({ l, active, assigned, transferable, answer }) => [
      l.id,
      l.studentId,
      answer,
      l.homework,
      active,
      assigned,
      transferable,
    ]),
  ]);
  const impact: Impact = {
    proof,
    changed: slots.changed,
    uncertain: slots.uncertain,
    open: plan.filter((p) => p.active && p.answer).length,
    frozen: plan.filter((p) => !p.active && (p.answer || p.annotated)).length,
    homework: plan.filter((p) => p.transferable).length,
    fixedHomework: plan.filter((p) => p.assigned && !p.transferable).length,
  };
  if (!choice) return { impact };
  if (
    proof !== choice.proof ||
    !Array.isArray(choice.clear) ||
    choice.clear.some((i) => !slots.changed.includes(i)) ||
    typeof choice.homework !== "boolean" ||
    typeof choice.blank !== "boolean"
  )
    return null;
  const next = await tx.task.create({
    data: {
      templateId,
      section: card.section,
      rubricId: card.rubricId,
      hidden: card.hidden,
      order: card.order,
      type: edit.type,
      title: edit.title,
      content: edit.content,
      options: { ...options, builderRevision: randomUUID(), previousCardId: id },
    },
  });
  await tx.task.update({ where: { id }, data: { section: "archived:" + card.section } });
  for (const { l, hw, assigned, transferable, active, answer, payload } of plan) {
    const move = transferable && choice.homework;
    const live = object(l.live);
    const patch: Prisma.JsonObject = {};
    if (Array.isArray(live.hidden) && live.hidden.includes(id)) patch.hidden = [...live.hidden, next.id];
    if (move && Array.isArray(live.homeworkBatchesV1))
      patch.homeworkBatchesV1 = live.homeworkBatchesV1.map((b) => {
        const row = object(b);
        return Array.isArray(row.taskIds) && row.taskIds.includes(id)
          ? { ...row, taskIds: row.taskIds.map((x) => (x === id ? next.id : x)) }
          : b;
      });
    if (Object.keys(patch).length)
      await tx.lessonInstance.update({ where: { id: l.id }, data: { live: { ...live, ...patch } } });
    if (hw && move) {
      const replace = (ids: string[]) => ids.map((x) => (x === id ? next.id : x));
      await tx.homework.update({
        where: { id: hw.id },
        data: {
          taskIds: replace(hw.taskIds),
          extraTaskIds: replace(hw.extraTaskIds),
          taskOrder: replace(hw.taskOrder),
        },
      });
    } else if (hw && l.templateId === templateId && !hw.manual && card.section === "homework") {
      // Freeze the legacy automatic selection, including prior exclusions.
      await tx.homework.update({
        where: { id: hw.id },
        data: {
          ...(assigned && !hw.taskIds.includes(id) && !hw.extraTaskIds.includes(id) ? { taskIds: { push: id } } : {}),
          removedTaskIds: { push: next.id },
        },
      });
    }
    if (!active || !answer || choice.blank || (assigned && !move)) continue;
    const draft = slots.carry(payload, choice.clear);
    if (Object.keys(draft).length)
      await tx.answer.create({
        data: {
          lessonInstanceId: l.id,
          studentId: answer.studentId,
          taskId: next.id,
          payload: draft as Prisma.InputJsonObject,
          status: "DRAFT",
        },
      });
  }
  // A group subscribes to its first instance, even when only one member has this homework.
  const slotsInUse = [...new Set(lessons.flatMap((l) => (l.slotId ? [l.slotId] : [])))];
  const hosts = slotsInUse.length
    ? await tx.lessonInstance.groupBy({
        by: ["slotId"],
        where: { teacherId, slotId: { in: slotsInUse } },
        _min: { id: true },
      })
    : [];
  const channels = lessons.filter((l) => !l.slotId).map((l) => l.id);
  for (const host of hosts) if (host._min.id) channels.push(host._min.id);
  return { impact, id: next.id, channels };
}
