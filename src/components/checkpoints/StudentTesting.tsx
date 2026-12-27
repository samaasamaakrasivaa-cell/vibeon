import { newAssessmentVersion } from "@/lib/assessment-profiles";
import { approvedFinal } from "@/lib/placement/final-analysis";
import Link from "next/link";
import { CheckpointBuilder, type Template } from "./CheckpointBuilder";
import { CheckpointTopics } from "./CheckpointTopics";
import { PlacementAssign } from "./PlacementAssign";
import { TestOverviewCards, TestOverviewSection } from "./TestOverview";
import { PlacementParts } from "@/components/placement/AssignParts";
import { TestPackView } from "@/components/roadmap/TestPack";
import { testPack } from "@/lib/roadmap/pack";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { confirmedCheckpointTopics, snapshot } from "@/lib/checkpoints/data";
import { checkpointOverview, legacyCheckpointOverview, placementOverview, type TestOverview } from "@/lib/checkpoints/test-overview";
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
  const [placement, checkpoints, custom, route, templates] = await Promise.all([
    db.placementAttempt.findMany({ where: { studentId, teacherId, mode: "student", status: { in: ["new", "active", "submitted", "reviewed"] } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    db.checkpoint.findMany({ where: { studentId, kind: { in: ["entry", "slice", "final"] } } }),
    db.checkpoint.findMany({ where: { studentId, kind: checkpointKind, status: { in: Object.values(checkpointStatus) } }, orderBy: [{ assignedAt: "desc" }, { id: "desc" }] }),
    db.roadmap.findFirst({ where: { studentId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, stages: true } }),
    savedCheckpointTemplates(teacherId),
  ]);
  const active = placement.find(attempt => attempt.status === "new" || attempt.status === "active");
  const last = placement[0];
  const confirmedPack = placement.some(attempt => attempt.status === "reviewed") ?
    await testPack(studentId, teacherId) : null;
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
  const entries = new Map(checkpoints.filter(({ kind }) => kind === "entry").map(checkpoint => [checkpoint.id, checkpoint]));
  const placementCards = placement.map<TestOverview>(attempt => {
    const approved = attempt.status === "submitted" && approvedFinal(attempt.state, attempt.review);
    const state = approved ? "reviewed" : attempt.status === "new" ? "assigned" : attempt.status as Exclude<TestOverview["state"], "assigned">;
    const savedState = stateOf(attempt.state);
    return {
      id: attempt.id, category: "placement", title: attempt.track === "teen" ? "plt.title" : "pl.title", state,
      subtitle: state === "active" ? t("stl.testParts", { done: doneOf(savedState).length, total: partsOf(savedState).length }) : undefined,
      ...placementOverview(attempt, attempt.checkpointId ? entries.get(attempt.checkpointId) : undefined, "teacher"),
      result: state === "assigned" ? undefined : `/teacher/placement/${attempt.id}`,
    };
  });
  const pairedEntries = new Set(placement.map(attempt => attempt.checkpointId));
  const legacyEntries = [...entries.values()].filter(entry => entry.status === "done" &&
    entry.source !== "placement" && !pairedEntries.has(entry.id));
  placementCards.push(...legacyEntries.map(legacyCheckpointOverview));
  placementCards.sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));
  const slices = [
    ...checkpoints.filter(({ kind }) => kind !== "entry").map(legacyCheckpointOverview),
    ...custom.flatMap<TestOverview>(slice => {
      const overview = checkpointOverview(slice);
      if (!overview) return [];
      return [{
        ...overview,
        result: overview.state === "submitted" || overview.state === "reviewed" ? `/teacher/placement/checkpoints/${slice.id}` : undefined,
      }];
    }),
  ].sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));

  return <div className="test-overview">
    <TestOverviewSection category="placement" lang={lang} actions={!active && (!last || last.status === "reviewed") &&
      <PlacementAssign studentId={studentId} repeat={!!last} teen={TEEN_READY || isOwner(email)} age={age} />}>
      {last && !active && lastDone.length > 0 && lastDone.length < 6 && (last.status === "submitted" || last.status === "reviewed") &&
        <PlacementParts id={last.id} parts={partsOf(lastState!)} done={lastDone} dates={{}} canAdd compact />}
      <TestOverviewCards tests={placementCards} lang={lang} timezone={timezone} teacher empty={t("stl.noPlacement")} />
      {confirmedPack && <details className="test-overview-diagnostics">
        <summary>{t("stl.placementSummary")}</summary>
        <TestPackView pack={confirmedPack} />
      </details>}
    </TestOverviewSection>
    <TestOverviewSection category="checkpoint" lang={lang}>
      <CheckpointBuilder master={!!newAssessmentVersion("checkpoints")} studentId={studentId} roadmapId={route?.id} templates={templates} points={points} />
      <TestOverviewCards tests={slices} lang={lang} timezone={timezone} teacher empty={t("pl.noCheckpointAssignments")} />
    </TestOverviewSection>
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
      <CheckpointTopics topics={test.topics} mistakes={test.mistakes} />
      <Link className="btn secondary sm mt-2" href={teacher ? `/teacher/placement/checkpoints/${test.id}` : `/student/checkpoints/${test.id}`}>
        {lang === "ru" ? "Открыть результат" : "Open result"}
      </Link>
    </details>)}
  </section>;
}
