BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '2s';
SET LOCAL jit = off;

WITH eligible AS (
  SELECT l."id", l."status", h."manual", l."templateId", l."teacherId", l."studentId", l."live",
         h."taskIds", h."extraTaskIds", h."removedTaskIds"
  FROM "LessonInstance" AS l
  LEFT JOIN "Homework" AS h ON h."lessonInstanceId" = l."id"
  WHERE l."status" IN ('DONE','PLANNED') AND h."id" IS NOT NULL
), archived AS (
  SELECT c."id",
         coalesce(array_agg(DISTINCT task_id) FILTER (WHERE key IN ('taskIds', 'extraTaskIds')), '{}') AS ids,
         coalesce(array_agg(DISTINCT task_id) FILTER (WHERE key = 'removedTaskIds'), '{}') AS removed
  FROM eligible AS c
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
  FROM eligible AS c
  LEFT JOIN archived AS a ON a."id" = c."id"
  CROSS JOIN LATERAL unnest(c."taskIds" || c."extraTaskIds" || coalesce(a.ids, '{}')) AS refs(task_id)
  WHERE NOT task_id = ANY(c."removedTaskIds" || coalesce(a.removed, '{}'))
  UNION
  SELECT c."id", t."id", c."templateId", c."teacherId"
  FROM eligible c
  JOIN "Task" t ON t."templateId" = c."templateId"
  LEFT JOIN archived a ON a."id" = c."id"
  WHERE c."manual" = false AND t.section = 'homework' AND NOT t.hidden
    AND (t.options->>'teacherOnly') IS DISTINCT FROM 'true'
    AND NOT t."id" = ANY(c."removedTaskIds" || coalesce(a.removed, '{}'))
), available AS (
  SELECT r.*, t."id" IS NOT NULL AS task_exists,
         co."teacherId" = r."teacherId" AS same_teacher,
         t."templateId" IS DISTINCT FROM r."templateId" AS other_template
  FROM refs AS r
  LEFT JOIN "Task" AS t ON t."id" = r.task_id
  LEFT JOIN "LessonTemplate" AS lt ON lt."id" = t."templateId"
  LEFT JOIN "Unit" AS u ON u."id" = lt."unitId"
  LEFT JOIN "Course" AS co ON co."id" = u."courseId"
), self_checks AS (
  SELECT t.type, t.content, a.payload
  FROM available r JOIN eligible c ON c.id = r.id
  JOIN "Task" t ON t.id = r.task_id
  JOIN "Answer" a ON a."lessonInstanceId" = r.id AND a."taskId" = r.task_id AND a."studentId" = c."studentId"
  WHERE r.same_teacher AND NOT t.hidden AND (t.options->>'teacherOnly') IS DISTINCT FROM 'true'
    AND (t.options->>'checkMode') IS DISTINCT FROM 'instant'
    AND a.payload->'hwDraft' IS DISTINCT FROM 'true'::jsonb AND a.payload->'checked' = 'true'::jsonb
    AND t.type IN ('gap','drag','dropdown','errors','test','tf','pairs','columns','picture','sentence',
                   'textorder','letters','translate','transform','dictation','crossword')
), skipped_lines AS (
  -- Count only unambiguous exercises with a reference on every line. No row data leaves PostgreSQL.
  SELECT s.type
  FROM self_checks s
  CROSS JOIN LATERAL (
    SELECT bool_and(s.type = 'dictation' OR line ~ '(→|->)[[:space:]/]*[^[:space:]/]') AS keyed,
           bool_or(coalesce(s.payload->'val'->>(idx::text), '') !~ '[^[:space:]]') AS skipped
    FROM (
      SELECT line, row_number() OVER (ORDER BY n) - 1 AS idx
      FROM regexp_split_to_table(s.content, E'\n') WITH ORDINALITY AS lines(line,n)
      WHERE line ~ '[^[:space:]]'
    ) numbered
  ) result
  WHERE s.type IN ('translate','transform','dictation') AND result.keyed AND result.skipped
)
SELECT count(DISTINCT "id") AS assigned_lessons,
       count(*) AS assigned_exercises,
       (SELECT count(*) FROM refs r JOIN eligible c ON c.id = r.id
        JOIN "Answer" a ON a."lessonInstanceId" = r.id AND a."taskId" = r.task_id AND a."studentId" = c."studentId"
        WHERE a.payload <> '{}'::jsonb) AS with_answer_data,
       (SELECT count(*) FROM refs r JOIN eligible c ON c.id = r.id
        JOIN "Answer" a ON a."lessonInstanceId" = r.id AND a."taskId" = r.task_id AND a."studentId" = c."studentId"
        WHERE a."teacherReview" IS NOT NULL) AS with_review,
       count(DISTINCT "id") FILTER (WHERE task_exists AND same_teacher AND other_template) AS lessons_with_saved_tasks_from_other_templates,
       count(DISTINCT "id") FILTER (WHERE NOT task_exists) AS lessons_with_missing_task_records,
       count(DISTINCT "id") FILTER (WHERE task_exists AND NOT same_teacher) AS lessons_with_references_outside_teacher,
       (SELECT count(*) FROM self_checks) AS button_checks,
       (SELECT count(*) FROM skipped_lines WHERE type = 'translate') AS skipped_translation,
       (SELECT count(*) FROM skipped_lines WHERE type = 'transform') AS skipped_transform,
       (SELECT count(*) FROM skipped_lines WHERE type = 'dictation') AS skipped_dictation
FROM available;

ROLLBACK;
