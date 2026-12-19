import Link from "next/link";
import { notFound } from "next/navigation";
import { Icon } from "@/components/Icon";
import { CheckpointRunner } from "@/components/checkpoints/CheckpointRunner";
import { CheckpointReport } from "@/components/checkpoints/CheckpointReport";
import { guessGender } from "@/lib/student/gender";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { checkpointKind, checkpointStatus, checkpointResult, studentCards } from "@/lib/checkpoints/definition";
import { checkpointStarted, progress, snapshot } from "@/lib/checkpoints/data";
import { checkpointPassPercent, formatCheckpointDueDate } from "@/lib/checkpoints/settings";
import { checkpointRecordingUrl } from "@/lib/checkpoints/recordings";

export default async function StudentCheckpoint({ params }: { params: Promise<{ id: string }> }) {
  const { t, lang } = await getT();
  const me = await requireUser("STUDENT");
  const { id } = await params;
  const c = await db.checkpoint.findFirst({
    where: { id, kind: checkpointKind, status: { in: Object.values(checkpointStatus) }, student: { userId: me.id } },
    include: { student: { select: { name: true, lastName: true, gender: true } } },
  });
  if (!c) notFound();
  const data = snapshot(c.results);
  if (!data) notFound();
  const passPercent = data.assignment ? data.assignment.passPercent : checkpointPassPercent;
  const dueDate = data.assignment?.dueDate;
  const state = progress(c.answers);
  let content;
  if (c.status === checkpointStatus.done) {
    const { rows, correct, total } = checkpointResult(data.definition, state.answers, data.marks, data.multiMode);
    const published = rows.map(({ key: _key, first: _first, automatic: _automatic, multiScores: _multiScores, recording, ...row }) => ({
      ...row, explanation: row.right === false ? row.explanation : undefined, rule: row.right === false ? row.rule : undefined,
      feedback: data.publishedFeedback?.[row.id],
      audio: recording ? checkpointRecordingUrl(id, row.id, recording) : undefined,
    }));
    content = <CheckpointReport correct={data.scores?.correct ?? correct} total={data.scores?.total ?? total} rows={published}
      meta={{ topic: data.topic, title: data.definition.title, student: [c.student.name, c.student.lastName].filter(Boolean).join(" "),
        gender: c.student.gender || guessGender(c.student.name), verdict: data.verdict,
        submittedAt: c.takenAt?.toISOString(), timeZone: me.timezone, times: data.times, passPercent }} />;
  } else if (c.status === checkpointStatus.assigned) {
    content = <CheckpointRunner id={id} cards={studentCards(data.definition)} initial={state.answers} initialIndex={state.cursor} initialTimes={data.times}
      initiallyStarted={checkpointStarted(c.answers)} />;
  } else {
    content = <section className="card checkpoint-intro" aria-labelledby="checkpoint-submitted-title">
      <header className="checkpoint-intro-heading">
        <span className="checkpoint-intro-icon"><Icon name="check" /></span>
        <div className="min-w-0">
          <h2 className="m-0" id="checkpoint-submitted-title">{t("st.checkpointSubmitted")}</h2>
          <p className="muted mt-2 mb-0">{t("st.checkpointSubmittedHelp")}</p>
        </div>
      </header>
    </section>;
  }
  return <div className="page max-w-3xl min-w-0 flex flex-col gap-5">
    <header className="flex min-w-0 flex-col gap-2">
      <Link className="alink self-start" href="/student/tests">{t("stl.myTests")}</Link>
      {c.status !== checkpointStatus.done && <h1 className="m-0 [overflow-wrap:anywhere]">{data.topic}</h1>}
    </header>
    {c.status === checkpointStatus.assigned && (dueDate || data.assignment?.passPercent != null) && <div className="card flex flex-wrap gap-y-2 gap-x-6 text-sm">
      {dueDate && <span>{t("st.checkpointDueOn", { date: formatCheckpointDueDate(dueDate, lang) })}</span>}
      {data.assignment?.passPercent != null && <span>{t("st.checkpointPassAt", { percent: data.assignment.passPercent })}</span>}
    </div>}
    {content}
  </div>;
}
