import { studentFeedback } from "@/lib/checkpoints/feedback";
import { PreviousAttempt, RevisionTask, SubmitRevision, type SharedAttempt } from "@/components/checkpoints/CheckpointRevision";
import { studentRevision, interimAnswers, practicalAnswer, type Revision } from "@/lib/checkpoints/revisions";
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
  const ru = lang === "ru";
  const interim = c.status === checkpointStatus.review ? data.interim : undefined;
  const cards = c.status === checkpointStatus.assigned ? [] : studentCards(data.definition);
  const prompts = new Map(cards.flatMap(card => card.items.map(item => [item.id, {
    title: card.title, question: item.question, keyword: item.keyword, voice: card.type === "record",
  }] as const)));
  // Never send the teacher's draft, raw transcript, or private fields of a revision to a client component.
  function shared(r: Revision): SharedAttempt {
    return { message: r.message, feedback: studentFeedback(r.feedback), initiator: r.initiator, mark: r.mark,
      answer: r.answer && { value: r.answer.value, unknown: r.answer.unknown, recording: r.answer.recording } };
  }
  const revisions = cards.flatMap(card => card.items.flatMap(item => {
    const r = studentRevision(data, item.id);
    if (!r) return [];
    const prompt = prompts.get(item.id)!;
    return <section key={r.id} id={"attempt-" + item.id} className="card min-w-0 grid gap-3 [overflow-wrap:anywhere]">
      <h2 className="m-0">{card.stage} · №{card.number + 1} · {r.phase === "open" ? ru ? "На доработку" : "Needs revision" :
        ru ? "Новый ответ отправлен" : "New answer submitted"}</h2>
      <RevisionTask prompt={prompt} />
      {r.phase === "open" ? <>
        <PreviousAttempt id={id} item={item.id} revision={shared(r)} />
        <SubmitRevision id={id} item={item.id} prompt={prompt} attempt={{ kind: "requested", revisionId: r.id, initial: r.recording }} />
      </> : <>
        {r.submission?.recording ? <audio controls preload="none" className="w-full" src={checkpointRecordingUrl(id, item.id, r.submission.recording)} /> :
          <p className="whitespace-pre-wrap">{r.submission?.value}</p>}
        <details><summary className="cursor-pointer">{ru ? "Предыдущий ответ и разбор" : "Previous answer and feedback"}</summary>
          <PreviousAttempt id={id} item={item.id} revision={shared(r)} />
        </details>
      </>}
      {c.status === checkpointStatus.done && <p className="small muted m-0">{ru ? "Ниже остаётся прежний результат до новой проверки." :
        "Your previous result remains below until the revision is graded."}</p>}
    </section>;
  }));
  let content;
  if (c.status === checkpointStatus.done || interim) {
    const source = interim ?? data;
    const answers = interim ? interimAnswers(data, state.answers) : state.answers;
    const { rows, correct, total, pending } = checkpointResult(data.definition, answers, source.marks, source.multiMode);
    const version = interim ? "interim-" + interim.version : data.publicationVersion ?? "";
    const published = rows.map(source => {
      const { key: _key, first: _first, automatic: _automatic, multiScores: _multiScores, recording, ...row } = source;
      const active = studentRevision(data, row.id);
      const history = data.revisions?.[row.id]?.filter(r => r.phase === "published" || (!active && interim?.acceptedAttempts?.[row.id] === r.id)).map(shared);
      return {
        practice: practicalAnswer(source) || history?.length || active ? {
          id, history, active: active?.phase,
          retry: !active && practicalAnswer(source) ? { prompt: prompts.get(row.id)!, version } : undefined,
        } : undefined,
        ...row, explanation: row.right === false ? row.explanation : undefined, rule: row.right === false ? row.rule : undefined,
        feedback: studentFeedback(interim ? interim.feedback[row.id] : data.publishedFeedback?.[row.id]),
        audio: recording ? checkpointRecordingUrl(id, row.id, recording) : undefined,
      };
    });
    content = <CheckpointReport correct={interim ? correct : data.scores?.correct ?? correct}
      total={interim ? total : data.scores?.total ?? total} rows={published} interim={!!interim} pending={!!pending}
      meta={{ topic: data.topic, title: data.definition.title, student: [c.student.name, c.student.lastName].filter(Boolean).join(" "),
        gender: c.student.gender || guessGender(c.student.name), verdict: data.verdict,
        submittedAt: c.takenAt?.toISOString(), timeZone: me.timezone, times: data.times, passPercent }} />;
  } else if (c.status === checkpointStatus.assigned) {
    content = <CheckpointRunner id={id} cards={studentCards(data.definition)} initial={state.answers} initialIndex={state.cursor} initialTimes={data.times}
      initiallyStarted={checkpointStarted(c.answers)} />;
  } else if (!revisions.length) {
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
    {interim && <a className="alink" href="#interim">{ru ? "К промежуточным результатам" : "Go to interim results"}</a>}
    {revisions.length > 0 && <div id="revision" className="grid gap-3 min-w-0">{revisions}</div>}
    {content}
  </div>;
}
