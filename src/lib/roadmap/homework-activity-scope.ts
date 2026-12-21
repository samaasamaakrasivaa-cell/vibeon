import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { homeworkBatchesForTasks, readHomeworkBatches } from "../class/homework-batches";
import { homeworkTaskIds, homeworkWithHistory } from "../class/homework-template";
import { homeworkPlanVersion } from "../homework-milestones";
import { isAssignedHomeworkTask } from "../homework-review";
import { lockedFormat } from "../homework-priority";
import { homeworkTargetVersion, isHomeworkTarget, type HomeworkTarget } from "../study/homework-target";
import type { LessonScope } from "../class/lesson-discussion";
import type { HomeworkPeriod } from "./homework-completion";

type Topic = LessonScope & { id: string; taskId: string; batch?: string; generation: number };
type Lesson = LessonScope & {
  id: string; templateId: string | null;
  taskIds: string[]; extraTaskIds: string[]; removedTaskIds: string[]; manual: boolean;
  live: unknown;
  generations: Record<string, number>;
  topics: Topic[];
};

export async function homeworkActivityScopes(
  teacherId: string, studentIds: string[], planLessons: string[], period: HomeworkPeriod,
) {
  if (!studentIds.length) return [];
  const lessons = await db.$queryRaw<Lesson[]>`
    SELECT l.id, l."teacherId", l."studentId", l."groupId", l."templateId",
      coalesce(h."taskIds", ARRAY[]::text[]) AS "taskIds",
      coalesce(h."extraTaskIds", ARRAY[]::text[]) AS "extraTaskIds",
      coalesce(h."removedTaskIds", ARRAY[]::text[]) AS "removedTaskIds", h.manual,
      jsonb_build_object('homeworkBatchesV1', l.live->'homeworkBatchesV1',
        'homeworkMilestonesV1', l.live->'homeworkMilestonesV1',
        'hwHistoryRestored', l.live->'hwHistoryRestored',
        'hwByTemplate', old.assignments) AS live,
      history.generations, topics.items AS topics
    FROM "LessonInstance" l JOIN "Homework" h ON h."lessonInstanceId" = l.id
      JOIN "Student" s ON s.id = l."studentId" AND s."teacherId" = l."teacherId"
    CROSS JOIN LATERAL (
      SELECT coalesce(jsonb_object_agg(a.key, jsonb_build_object('taskIds', a.value->'taskIds',
        'extraTaskIds', a.value->'extraTaskIds', 'removedTaskIds', a.value->'removedTaskIds')), '{}'::jsonb) AS assignments
      FROM jsonb_each(CASE WHEN jsonb_typeof(l.live->'hwByTemplate') = 'object'
        THEN l.live->'hwByTemplate' ELSE '{}'::jsonb END) a
    ) old
    CROSS JOIN LATERAL (
      SELECT coalesce(jsonb_object_agg(e.key, jsonb_array_length(e.value)), '{}'::jsonb) AS generations
      FROM jsonb_each(CASE WHEN jsonb_typeof(l.live->'homeworkWritingV1'->'history') = 'object'
        THEN l.live->'homeworkWritingV1'->'history' ELSE '{}'::jsonb END) e
      WHERE jsonb_typeof(e.value) = 'array'
    ) history
    CROSS JOIN LATERAL (
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', t->>'id', 'teacherId', t->>'teacherId',
        'studentId', t->>'studentId', 'groupId', t->>'groupId', 'taskId', t->>'taskId',
        'batch', t->>'batch', 'generation', t->'generation')), '[]'::jsonb) AS items
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.live->'homeworkWritingV1'->'lessonDiscussionV1') = 'array'
        THEN l.live->'homeworkWritingV1'->'lessonDiscussionV1' ELSE '[]'::jsonb END) t
      WHERE t->>'reason' = 'help' AND t->'resolved' = 'true'::jsonb
        AND CASE WHEN jsonb_typeof(t->'resolvedAt') = 'number'
          THEN (t->>'resolvedAt')::numeric >= ${period.from} AND (t->>'resolvedAt')::numeric < ${period.to}
          ELSE false END
    ) topics
    WHERE l."teacherId" = ${teacherId} AND l."studentId" IN (${Prisma.join(studentIds)})
      AND l.status IN ('DONE', 'PLANNED')
      AND (topics.items <> '[]'::jsonb ${planLessons.length
        ? Prisma.sql`OR l.id IN (${Prisma.join(planLessons)})` : Prisma.empty})
  `;
  if (!lessons.length) return [];
  const assignments = lessons.map(lesson => ({
    ...lesson, assignment: homeworkWithHistory({ ...lesson, wordTraining: [], taskOrder: [], teacherComment: null },
      lesson.live, lesson.templateId),
  }));
  const taskIds = [...new Set(assignments.flatMap(lesson => homeworkTaskIds(lesson.assignment)))];
  const implicitTemplates = [...new Set(assignments.flatMap(lesson => !lesson.manual && lesson.templateId ? [lesson.templateId] : []))];
  const tasks = await db.$queryRaw<{ id: string; templateId: string; type: string; section: string; hidden: boolean; options: unknown; category: string | null }[]>`
    SELECT t.id, t."templateId", t.type, t.section, t.hidden, c.category,
      jsonb_build_object('teacherOnly', t.options->'teacherOnly', 'hidden', t.options->'hidden',
        'limitSec', t.options->'limitSec', 'checkpointAudio', t.options->'checkpointAudio',
        'checkpoint', t.options->'checkpoint', 'placement', t.options->'placement',
        'fixedVolume', t.options->'fixedVolume', 'exam', t.options->'exam',
        'ege38', t.options->'ege38', 'speaking4', t.options->'speaking4') AS options
    FROM "Task" t JOIN "LessonTemplate" tpl ON tpl.id = t."templateId"
      JOIN "Unit" u ON u.id = tpl."unitId" JOIN "Course" c ON c.id = u."courseId"
    WHERE c."teacherId" = ${teacherId}
      AND (false ${taskIds.length ? Prisma.sql`OR t.id IN (${Prisma.join(taskIds)})` : Prisma.empty}
        ${implicitTemplates.length ? Prisma.sql`OR (t."templateId" IN (${Prisma.join(implicitTemplates)}) AND t.section = 'homework')` : Prisma.empty})
  `;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const implicit = new Map(implicitTemplates.map(id => [id, tasks.filter(task => task.templateId === id && task.section === "homework")]));
  return assignments.map(({ assignment, ...lesson }) => {
    const pool = new Set([
      ...homeworkTaskIds(assignment).flatMap(id => byId.get(id) ?? []),
      ...(!lesson.manual && lesson.templateId ? implicit.get(lesson.templateId) ?? [] : []),
    ]);
    const visible = [...pool].filter(task => isAssignedHomeworkTask(task, assignment));
    const batches = homeworkBatchesForTasks(readHomeworkBatches(lesson.live), visible.map(task => task.id));
    const byTask = new Map(batches.flatMap(batch => batch.taskIds.map(id => [id, batch.id])));
    const steps = visible.map(task => {
      const generation = lesson.generations[task.id] ?? 0;
      const options = task.options as { hidden?: boolean; limitSec?: number } | null;
      const canPlan = !lockedFormat(options, task.category) && !options?.hidden &&
        (!options?.limitSec || task.type === "speak" || task.type === "record");
      return { id: task.id, batch: byTask.get(task.id), type: task.type, generation,
        planVersion: homeworkPlanVersion(lesson.live, task.id, generation), canPlan };
    });
    return { id: lesson.id, studentId: lesson.studentId, teacherId: lesson.teacherId, groupId: lesson.groupId, topics: lesson.topics, steps };
  });
}

type ActivityScope = Awaited<ReturnType<typeof homeworkActivityScopes>>[number];

export function matchesActivityTarget(row: ActivityScope, target: HomeworkTarget, format?: string) {
  if (target.lessonId !== row.id || !isHomeworkTarget(target)) return false;
  const steps = row.steps.filter(step => step.batch === target.batch && (target.taskId === null || step.id === target.taskId));
  return steps.length > 0 && homeworkTargetVersion(steps) === target.version &&
    steps.some(step => step.canPlan && (!format || target.taskId && step.type === format));
}
