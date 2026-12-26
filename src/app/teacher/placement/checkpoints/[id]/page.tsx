import { historyAttempt } from "@/lib/checkpoints/revisions";
import { reviewState } from "@/lib/checkpoints/revisions";
import { checkpointPassPercent, formatCheckpointDueDate } from "@/lib/checkpoints/settings";
import Link from "next/link";
import { notFound } from "next/navigation";
import { checkpointHistoryStatus } from "@/components/checkpoints/CheckpointAssignmentHistory";
import { CheckpointReview } from "@/components/checkpoints/CheckpointReview";
import { guessGender } from "@/lib/student/gender";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { checkpointAssignmentState, checkpointStarted, progress, snapshot } from "@/lib/checkpoints/data";
import { checkpointKind, checkpointStatus, checkpointResult } from "@/lib/checkpoints/definition";
import { getT } from "@/lib/i18n/server";

export default async function ReviewCheckpoint({ params }: { params: Promise<{ id: string }> }) {
  const teacher = await requireUser("TEACHER");
  const { id } = await params;
  const [{ t, lang }, checkpoint] = await Promise.all([
    getT(),
    db.checkpoint.findFirst({
      where: { id, kind: checkpointKind, student: { teacherId: teacher.id }, status: { in: Object.values(checkpointStatus) } },
      include: { student: { select: { name: true, lastName: true, gender: true } } },
    }),
  ]);
  const data = snapshot(checkpoint?.results);
  if (!checkpoint || !data) notFound();
  const pending = checkpoint.status === checkpointStatus.assigned;
  const [tone, status] = checkpointHistoryStatus[checkpointAssignmentState(checkpoint.status, checkpointStarted(checkpoint.answers))];
  const assignedDate = new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : "en-GB", {
    dateStyle: "medium", timeStyle: "short", timeZone: teacher.timezone,
  });
  const student = [checkpoint.student.name, checkpoint.student.lastName].filter(Boolean).join(" ");
  const state = progress(checkpoint.answers);
  const working = reviewState(data, state.answers);
  return <div className="page max-w-5xl min-w-0">
    <nav className="flex flex-wrap gap-2 mb-3">
      <Link className="alink" href={`/teacher/students/${checkpoint.studentId}?tab=tests`}>{lang === "ru" ? "Другие тесты" : "Other tests"}</Link>
    </nav>
    {pending && <>
    <h1 className="[overflow-wrap:anywhere]">{data.topic}</h1>
    {data.definition.subtopic && <p className="muted [overflow-wrap:anywhere]">{data.definition.subtopic}</p>}
    <section className="card flex flex-wrap items-center justify-between gap-3 mb-4">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <Link className="alink font-semibold" href={`/teacher/students/${checkpoint.studentId}`}>{student}</Link>
        <time className="block small muted" dateTime={checkpoint.assignedAt.toISOString()}>{assignedDate.format(checkpoint.assignedAt)}</time>
        {data.assignment?.dueDate && <time className="block small" dateTime={data.assignment.dueDate}>
          {t("st.checkpointDueOn", { date: formatCheckpointDueDate(data.assignment.dueDate, lang) })}
        </time>}
        {data.assignment?.passPercent != null && <span className="block small">
          {t("st.checkpointPassAt", { percent: data.assignment.passPercent })}
        </span>}
      </div>
      <span className={`pill ${tone} capitalize`}>{t(status)}</span>
    </section></>}
    {!pending && <CheckpointReview key={id + (data.publicationVersion ?? "") + (data.revisionVersion ?? "")}
      revisionVersion={data.revisionVersion} initialDraft={data.revisionDraft} hasInterim={!!data.interim}
      revisions={Object.fromEntries(Object.entries(data.revisions ?? {}).map(([key, history]) =>
        [key, history.map(r => r.phase === "published" ? historyAttempt(r) : r).map(({ id, phase, mode, initiator, message, feedback, answer, mark }) => ({ id, phase, mode, initiator, message, feedback, answer, mark }))]))} version={data.publicationVersion ?? ""} id={id} result={checkpointResult(data.definition, working.answers, working.marks, data.multiMode)}
      meta={{ topic: data.topic, title: data.definition.title, student, studentHref: `/teacher/students/${checkpoint.studentId}`,
        gender: checkpoint.student.gender || guessGender(checkpoint.student.name), verdict: data.verdict,
        submittedAt: checkpoint.takenAt?.toISOString(), timeZone: teacher.timezone, times: data.times,
        passPercent: data.assignment ? data.assignment.passPercent : checkpointPassPercent }}
      publishedFeedback={working.publishedFeedback} publishedScores={data.scores} savedMultiMode={data.multiMode} language={working.language} questionNotes={data.questionNotes} published={checkpoint.status === checkpointStatus.done} />}
  </div>;
}
