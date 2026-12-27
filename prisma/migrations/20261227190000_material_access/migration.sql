BEGIN;
CREATE TABLE "MaterialAccess" (
  "studentId" TEXT NOT NULL REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "templateId" TEXT NOT NULL REFERENCES "LessonTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "source" TEXT NOT NULL, "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "progress" TEXT, PRIMARY KEY ("studentId","templateId")
);
CREATE INDEX "MaterialAccess_templateId_idx" ON "MaterialAccess"("templateId");
CREATE TABLE "MaterialAttempt" (
  "studentId" TEXT NOT NULL, "templateId" TEXT NOT NULL, "taskId" TEXT NOT NULL,
  "revision" TEXT NOT NULL, "version" INTEGER NOT NULL,
  "payload" JSONB NOT NULL, "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("studentId","templateId","taskId","revision","version"),
  FOREIGN KEY ("studentId","templateId") REFERENCES "MaterialAccess"("studentId","templateId") ON DELETE CASCADE ON UPDATE CASCADE
);
-- No course-wide or present-day group expansion. Only recorded recipients.
WITH hosts AS (
 SELECT DISTINCT ON ("teacherId","slotId") "teacherId","slotId","templateId",live,"startedAt"
 FROM "LessonInstance" WHERE "slotId" IS NOT NULL ORDER BY "teacherId","slotId",id
), facts AS (
 SELECT l."studentId" sid, CASE WHEN l."slotId" IS NULL THEN l."templateId" ELSE h."templateId" END tid, l."teacherId" teacher, l."groupId" gid
 FROM "LessonInstance" l LEFT JOIN hosts h USING ("teacherId","slotId")
 WHERE l."status" <> 'CANCELLED' AND
   ((l."status" = 'DONE' AND l."startsAt" <= CURRENT_TIMESTAMP) OR l."startedAt" IS NOT NULL
    OR (COALESCE(h.live,l.live)->>'templatePinnedAt') ~ '^[1-9][0-9]+$')
 UNION
 SELECT a."studentId", t."templateId", l."teacherId", l."groupId"
 FROM "Answer" a JOIN "Task" t ON t.id=a."taskId"
 JOIN "LessonInstance" l ON l.id=a."lessonInstanceId" AND l."studentId"=a."studentId"
 WHERE t.section='lesson' AND a.payload NOT IN ('{}'::jsonb,'null'::jsonb) AND (a."lessonMs">0 OR NOT EXISTS
   (SELECT 1 FROM "Homework" hw WHERE hw."lessonInstanceId"=l.id))
   AND NOT t.hidden AND t.options->>'teacherOnly' IS DISTINCT FROM 'true'
 UNION
 SELECT s.id,p."templateId",s."teacherId",NULL FROM "LessonProgress" p JOIN "Student" s ON p.owner='s:'||s.id
 WHERE p.state IN ('paused','done')
)
INSERT INTO "MaterialAccess" ("studentId","templateId",source,progress)
SELECT f.sid,f.tid,'history',CASE WHEN bool_or(p.state='done') THEN 'done' WHEN bool_or(p.state='paused') THEN 'paused' END
FROM facts f JOIN "Student" s ON s.id=f.sid AND s."teacherId"=f.teacher
JOIN "LessonTemplate" t ON t.id=f.tid JOIN "Unit" u ON t."unitId"=u.id
JOIN "Course" c ON c.id=u."courseId" AND c."teacherId"=f.teacher
LEFT JOIN "LessonProgress" p ON p."templateId"=f.tid AND p.owner=CASE WHEN f.gid IS NULL THEN 's:'||f.sid ELSE 'g:'||f.gid END
GROUP BY f.sid,f.tid;
COMMIT;
