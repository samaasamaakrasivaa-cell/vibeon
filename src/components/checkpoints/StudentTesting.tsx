import Link from "next/link";
import { CheckpointBuilder, type Template } from "./CheckpointBuilder";
import { CheckpointTopics } from "./CheckpointTopics";
import { PlacementAssign } from "./PlacementAssign";
import { PlacementParts } from "@/components/placement/AssignParts";
import { TestPackView } from "@/components/roadmap/TestPack";
import { accountStats, testPack } from "@/lib/roadmap/pack";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { confirmedCheckpointTopics, snapshot } from "@/lib/checkpoints/data";
import { checkpointKind, checkpointStatus, checkpointTemplateSubject } from "@/lib/checkpoints/definition";
import { doneOf, partsOf, stateOf } from "@/lib/placement/run";
import { isOwner, TEEN_READY } from "@/lib/placement/bank";
import { txt, type Stage } from "@/lib/roadmap/cefr";

export async function savedCheckpointTemplates(teacherId: string): Promise<Template[]> {
  const rows = await db.note.findMany({
    where: { userId: teacherId, subject: checkpointTemplateSubject },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, text: true },
  });
  return rows.flatMap(row => {
    try {
      const template = snapshot(JSON.parse(row.text));
      return template ? [{ id: row.id, title: template.definition.title, topic: template.topic, definition: template.definition }] : [];
    } catch { return []; }
  });
}

export async function StudentTesting({ studentId, teacherId, email, age, timezone }: {
  studentId: string; teacherId: string; email: string; age: number | null; timezone: string;
}) {
  const { lang, t } = await getT();
  const ru = lang === "ru";
  const [placement, slices, custom, route, templates] = await Promise.all([
    db.placementAttempt.findMany({ where: { studentId, teacherId, mode: "student" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    db.checkpoint.findMany({ where: { studentId, kind: { in: ["slice", "final"] } }, orderBy: [{ assignedAt: "desc" }, { id: "desc" }] }),
    db.checkpoint.findMany({ where: { studentId, kind: checkpointKind, status: { in: Object.values(checkpointStatus) } }, orderBy: [{ assignedAt: "desc" }, { id: "desc" }] }),
    db.roadmap.findFirst({ where: { studentId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, stages: true } }),
    savedCheckpointTemplates(teacherId),
  ]);
  const fmt = new Intl.DateTimeFormat(ru ? "ru-RU" : "en-GB", { dateStyle: "medium", timeZone: timezone });
  const active = placement.find(attempt => attempt.status === "new" || attempt.status === "active");
  const last = placement[0];
  const confirmedPack = placement.some(attempt => attempt.status === "reviewed") ?
    await Promise.all([testPack(studentId, teacherId), accountStats(studentId)]) : null;
  const lastState = last && stateOf(last.state);
  const lastDone = lastState ? doneOf(lastState) : [];
  const points = ((route?.stages ?? []) as Stage[]).flatMap((step, index) => {
    const topics = [...new Set([...(step.grammar ?? []), ...(step.vocabulary ?? []), ...(step.skills ?? []), ...(step.points ?? []).map(point => point.title)])];
    const heading = txt(step.title, lang);
    return (topics.length ? topics : [heading]).map(item => {
      const title = txt(item, lang);
      return { index, title, label: title === heading ? heading : `${heading} · ${title}` };
    });
  });
  return <div className="flex flex-col gap-4">
    <section className="card flex flex-col gap-3">
      <h2 className="m-0">Placement Test</h2>
      {!active && (!last || last.status === "reviewed") && <PlacementAssign studentId={studentId} repeat={!!last} teen={TEEN_READY || isOwner(email)} age={age} />}
      {last && !active && lastDone.length > 0 && lastDone.length < 6 && (last.status === "submitted" || last.status === "reviewed") &&
        <PlacementParts id={last.id} parts={partsOf(lastState!)} done={lastDone} dates={{}} canAdd compact />}
      {placement.length > 0 && <ul className="list m-0 p-0">{placement.map(attempt => {
        const started = attempt.status !== "new";
        const done = doneOf(stateOf(attempt.state));
        return <li className="row flex-wrap" key={attempt.id}>
          <div className="grow">
            <time className="small" dateTime={attempt.createdAt.toISOString()}>{fmt.format(attempt.createdAt)}</time>
            <div className="muted small">{attempt.status === "new" ? (ru ? "Назначен" : "Assigned") :
              attempt.status === "active" ? `${ru ? "В процессе" : "In progress"} · ${done.length} / ${partsOf(stateOf(attempt.state)).length}` :
                attempt.status === "submitted" ? t("pl.toReview") : attempt.level ?? (ru ? "Проверен" : "Reviewed")}</div>
          </div>
          {started && <Link className="btn secondary sm" href={`/teacher/placement/${attempt.id}`}>{t("pl.openResult")}</Link>}
        </li>;
      })}</ul>}
    </section>
    {confirmedPack?.[0] && <details className="card">
      <summary>{ru ? "Диагностическая сводка" : "Diagnostic summary"}</summary>
      <TestPackView pack={confirmedPack[0]} stats={confirmedPack[1]} />
    </details>}
    <section className="card flex flex-col gap-3">
      <h2 className="m-0">{ru ? "Контрольные срезы" : "Checkpoints"}</h2>
      <CheckpointBuilder studentId={studentId} roadmapId={route?.id} templates={templates} points={points} />
      {slices.length + custom.length > 0 && <ul className="list m-0 p-0">{[
        ...slices.map(slice => ({ ...slice, data: null })),
        ...custom.map(slice => ({ ...slice, level: null, data: snapshot(slice.results) })),
      ].sort((a, b) => b.assignedAt.getTime() - a.assignedAt.getTime() || b.id.localeCompare(a.id)).map(slice => {
        const { data } = slice;
        return <li className="row flex-wrap" key={slice.id}>
          <div className="grow"><b>{data?.topic ?? t("rm.slice")}</b>
            {data?.definition.subtopic && <span className="small muted block">{data.definition.subtopic}</span>}
            <p className="muted small m-0">{fmt.format(slice.takenAt ?? slice.assignedAt)} · {(slice.status === "done" || slice.status === checkpointStatus.done) ?
              data?.scores ? `${data.scores.correct} / ${data.scores.total}` : slice.level ?? t("stl.reviewed") :
              (slice.status === "review" || slice.status === checkpointStatus.review) ? t("stl.checking") : t("stl.assigned")}</p></div>
          {data && slice.status !== checkpointStatus.assigned && <Link className="btn secondary sm" href={`/teacher/placement/checkpoints/${slice.id}`}>{t("pl.openResult")}</Link>}
        </li>;
      })}</ul>}
    </section>
  </div>;
}

export async function CheckpointProgress({ studentId, teacher = false }: { studentId: string; teacher?: boolean }) {
  const { lang } = await getT();
  const tests = await confirmedCheckpointTopics(studentId);
  if (!tests.length) return null;
  return <section className="card flex flex-col gap-3 mb-4">
    <h2 className="m-0">{lang === "ru" ? "Результаты контрольных срезов" : "Checkpoint results"}</h2>
    {tests.map(test => <details className="tile" key={test.id}>
      <summary>{test.topic} · {test.correct} / {test.total}</summary>
      <CheckpointTopics topics={test.topics} />
      <Link className="btn secondary sm mt-2" href={teacher ? `/teacher/placement/checkpoints/${test.id}` : `/student/checkpoints/${test.id}`}>
        {lang === "ru" ? "Открыть результат" : "Open result"}
      </Link>
    </details>)}
  </section>;
}
