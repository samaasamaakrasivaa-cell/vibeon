BEGIN TRANSACTION READ ONLY;

WITH completed AS (
  SELECT l."id", l."templateId", l."teacherId", l."studentId", l."live",
         h."taskIds", h."extraTaskIds", h."removedTaskIds"
  FROM "LessonInstance" AS l
  LEFT JOIN "Homework" AS h ON h."lessonInstanceId" = l."id"
  WHERE l."status" = 'DONE'
), archived AS (
  SELECT c."id",
         coalesce(array_agg(DISTINCT task_id) FILTER (WHERE key IN ('taskIds', 'extraTaskIds')), '{}') AS ids,
         coalesce(array_agg(DISTINCT task_id) FILTER (WHERE key = 'removedTaskIds'), '{}') AS removed
  FROM completed AS c
  CROSS JOIN LATERAL jsonb_each(
    CASE WHEN jsonb_typeof(c."live"->'hwByTemplate') = 'object'
         AND c."live"->'hwHistoryRestored' IS DISTINCT FROM 'true'::jsonb
         THEN c."live"->'hwByTemplate' ELSE '{}'::jsonb END
  ) AS entries(template_id, fields)
  CROSS JOIN (VALUES ('taskIds'), ('extraTaskIds'), ('removedTaskIds')) AS keys(key)
  CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE WHEN jsonb_typeof(fields->key) = 'array' THEN fields->key ELSE '[]'::jsonb END
  ) AS tasks(task_id)
  WHERE entries.template_id IS DISTINCT FROM c."templateId"
  GROUP BY c."id"
), refs AS (
  SELECT DISTINCT c."id", task_id, c."templateId", c."teacherId"
  FROM completed AS c
  LEFT JOIN archived AS a ON a."id" = c."id"
  CROSS JOIN LATERAL unnest(c."taskIds" || c."extraTaskIds" || coalesce(a.ids, '{}')) AS refs(task_id)
  WHERE NOT task_id = ANY(c."removedTaskIds" || coalesce(a.removed, '{}'))
), available AS (
  SELECT r.*, t."id" IS NOT NULL AS task_exists,
         co."teacherId" = r."teacherId" AS same_teacher,
         t."templateId" IS DISTINCT FROM r."templateId" AS other_template
  FROM refs AS r
  LEFT JOIN "Task" AS t ON t."id" = r.task_id
  LEFT JOIN "LessonTemplate" AS lt ON lt."id" = t."templateId"
  LEFT JOIN "Unit" AS u ON u."id" = lt."unitId"
  LEFT JOIN "Course" AS co ON co."id" = u."courseId"
)
SELECT (SELECT count(*) FROM completed) AS completed_lessons,
       count(DISTINCT "id") FILTER (WHERE task_exists AND same_teacher AND other_template) AS lessons_with_saved_tasks_from_other_templates,
       count(DISTINCT "id") FILTER (WHERE NOT task_exists) AS lessons_with_missing_task_records,
       count(DISTINCT "id") FILTER (WHERE task_exists AND NOT same_teacher) AS lessons_with_references_outside_teacher
FROM available;

ROLLBACK;
