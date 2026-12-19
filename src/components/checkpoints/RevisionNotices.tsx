import Link from "next/link";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { checkpointKind, checkpointStatus } from "@/lib/checkpoints/definition";

export async function RevisionNotices({ userId, teacher = false }: { userId: string; teacher?: boolean }) {
  const { lang } = await getT();
  const ru = lang === "ru";
  const rows = await db.$queryRaw<{ id: string; topic: string; name: string; needsRevision: boolean }[]>`
    SELECT c.id, c.results->>'topic' AS topic, s.name,
      EXISTS (SELECT 1 FROM jsonb_each(c.results->'revisions') AS r WHERE r.value->-1->>'phase' = 'open') AS "needsRevision"
    FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
    WHERE CASE WHEN ${teacher} THEN s."teacherId" ELSE s."userId" END = ${userId}
      AND c.kind = ${checkpointKind} AND c.status IN (${checkpointStatus.review}, ${checkpointStatus.done})
      AND ((${!teacher} AND c.status = ${checkpointStatus.review} AND c.results->'interim' IS NOT NULL)
        OR EXISTS (SELECT 1 FROM jsonb_each(c.results->'revisions') AS r
        WHERE r.value->-1->>'phase' = ${teacher ? "submitted" : "open"}))
    ORDER BY c."assignedAt" DESC`;
  return rows.map(row => <section key={row.id} className="card flex flex-wrap items-center justify-between gap-3 mb-3">
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <strong>{teacher ? (ru ? "Новый ответ после доработки" : "Revised answer to review") :
        row.needsRevision ? (ru ? "Преподаватель вернул часть среза на доработку" : "Your teacher requested a revision") :
          (ru ? "Доступны промежуточные результаты среза" : "Interim results are available")}</strong>
      <p className="m-0">{teacher && row.name + " · "}{row.topic}</p>
    </div>
    <Link className="btn primary sm" href={(teacher ? "/teacher/placement" : "/student") + "/checkpoints/" + row.id + (teacher || row.needsRevision ? "#revision" : "#interim")}>
      {ru ? "Посмотреть" : "View"}
    </Link>
  </section>);
}
