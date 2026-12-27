"use client";

import { useCallback, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { checkpointRecordingUrl } from "@/lib/checkpoints/recordings";
import { useTheoryDraft } from "./useTheoryDraft";
import { PreviousAttempt } from "./CheckpointRevision";
import { keepCurrent, exactRecommendation, verifiedPoints, type Revision, type RevisionDraft } from "@/lib/checkpoints/revisions";
import { confirmCheckpoint, requestCheckpointRevision } from "@/lib/checkpoints/actions";
import { checkpointTeacherRejected, pointMark, type checkpointResult, type PointMark } from "@/lib/checkpoints/definition";
import { multipleChoiceRescoreEnabled, type MultipleChoiceScoringMode } from "@/lib/checkpoints/multiple-choice";
import type { CheckpointVerdict } from "@/lib/checkpoints/report";
import { generateCheckpointCoaching } from "@/lib/checkpoints/language-actions";
import { missingCoaching, type CheckpointLanguage } from "@/lib/checkpoints/language";
import { useT } from "@/lib/i18n/client";
import { Icon } from "../Icon";
import { maxAdvice, adjusted, checkpointFeedback, feedbackPriorities, needsManualReason, type FeedbackRequest, type PublishedFeedback } from "@/lib/checkpoints/feedback";
import { CheckpointKeyEditor } from "./CheckpointKeyEditor";
import { CheckpointFeedback } from "./CheckpointFeedback";
import { CheckpointAnswerCard } from "./CheckpointAnswerCard";
import { CheckpointQuestionNote } from "./CheckpointQuestionNote";
import { CheckpointResponseLanguage } from "./CheckpointResponseLanguage";
import { CheckpointReport, type CheckpointReportMeta } from "./CheckpointReport";

type Result = ReturnType<typeof checkpointResult>;

export function CheckpointReview({ id, version, revisionVersion = "", revisions = {}, initialDraft, hasInterim, result, published, publishedFeedback, language, questionNotes, meta, publishedScores, savedMultiMode }: {
  revisions?: Record<string, Pick<Revision, "phase" | "mode" | "id" | "initiator" | "answer" | "feedback" | "message" | "mark">[]>;
  revisionVersion?: string; initialDraft?: RevisionDraft; hasInterim?: boolean;
  publishedFeedback?: Record<string, PublishedFeedback>;
  savedMultiMode?: MultipleChoiceScoringMode;
  meta: CheckpointReportMeta; publishedScores?: { correct: number; total: number };
  id: string; version: string; result: Result; published: boolean; language?: Record<string, CheckpointLanguage>;
  questionNotes?: Record<string, string>;
}) {
  const { t, lang } = useT();
  const ru = lang === "ru";
  const latest = (key: string) => revisions[key]?.at(-1);
  const waiting = Object.values(revisions).some(history => history.at(-1)?.phase === "open");
  const returned = result.rows.filter(row => latest(row.id)?.phase === "submitted");
  const [returning, setReturning] = useState("");
  const [message, setMessage] = useState("");
  const [attach, setAttach] = useState(false);
  const [sendError, setSendError] = useState("");
  const autosave = useTheoryDraft(id, version, revisionVersion, initialDraft);
  const { decisions, mode: multiMode } = autosave.theory;
  const conflict = autosave.status === "conflict";
  const currentMultiMode = savedMultiMode ?? "per-option";
  const selectedMultiMode = multiMode ?? currentMultiMode;
  const changedMultiMode = selectedMultiMode !== currentMultiMode;
  const canRescore = multipleChoiceRescoreEnabled && !published && result.rows.some(row => row.graded && row.multiScores);
  const [manual, setManual] = useState<CheckpointVerdict | undefined>(initialDraft?.verdict);
  const choice = manual ?? meta.verdict;
  const needsDecision = meta.passPercent === null;
  const [points, setPoints] = useState<RevisionDraft["points"]>(() => {
    const saved = { ...initialDraft?.points };
    for (const row of result.rows) {
      if (saved[row.id]) saved[row.id] = verifiedPoints(saved[row.id], language?.[row.id], row);
    }
    return saved;
  });
  const [reviews, setReviews] = useState(language ?? {});
  const [selections, setSelections] = useState<Record<string, FeedbackRequest>>(initialDraft?.selections ?? {});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const editing = Object.values(busy).some(Boolean);
  const onBusy = useCallback((key: string, value: boolean) => {
    setBusy(current => Boolean(current[key]) === value ? current : { ...current, [key]: value });
  }, []);
  const [coaching, setCoaching] = useState("");
  const [notice, setNotice] = useState<{ key: string; version?: string; text: string }>();
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  const input: Record<string, boolean | PointMark | null> = {};
  const rows = result.rows.map(row => {
    if (canRescore && changedMultiMode && row.multiScores) {
      const score = row.multiScores[selectedMultiMode];
      return { ...row, score, right: score === row.max };
    }
    const change = points[row.id];
    if (change) {
      const parsed = pointMark.safeParse({ max: Number(change.max), score: Number(change.score) });
      if (!change.score.trim() || !parsed.success) return { ...row, score: null, right: null };
      const suggested=!!change.suggested && !!row.assessmentVersion;
      const exact=suggested ? exactRecommendation(parsed.data,reviews[row.id],row) : undefined;
      input[row.id] = {...parsed.data,suggested};
      return { ...row, ...parsed.data, exact, right: parsed.data.score === parsed.data.max };
    }
    const decision = decisions[row.id];
    if (decision === undefined) return row;
    input[row.id] = decision;
    const right = decision ?? row.automatic;
    return { ...row, right, score: decision==null && row.automaticScore!=null ? row.automaticScore : Number(right)*row.max };
  });
  const unmarked = rows.some(row => row.score === null);
  const graded = rows.filter(row => row.graded);
  const total = graded.reduce((sum, row) => sum + Math.round(row.max * 100), 0) / 100;
  const correct = graded.reduce((sum, row) => sum + Math.round((row.score ?? 0) * 100), 0) / 100;

  const feedback: Record<string, FeedbackRequest> = {};
  const previews = new Map<string, PublishedFeedback | null>();
  const problems = new Map<string, string>();
  function selection(key: string) {
    const previous = publishedFeedback?.[key];
    if (selections[key]?.useReview && !reviews[key]?.confirmed) return { ...selections[key], useReview: false };
    return selections[key] ?? { useReview: (!published || latest(key)?.phase === "submitted") && Boolean(reviews[key]?.confirmed),
      comment: previous?.comment ?? "", advice: previous?.advice ?? "" };
  }
  for (const row of rows) {
    if (latest(row.id)?.phase === "open" || !row.answered || !["open", "essay", "record"].includes(row.type)) continue;
    const previous = publishedFeedback?.[row.id];
    const request = selection(row.id);
    if (!request.useReview && !(previous && points[row.id]) &&
        (previous?.comment ?? "") === request.comment && (previous?.advice ?? "") === request.advice) continue;
    const preview = checkpointFeedback(request, reviews[row.id], row.value, row.type === "record", previous);
    const suggested = request.useReview && preview && feedbackPriorities(preview, ru);
    const customGrade = preview && row.score !== null && adjusted({ score: row.score, max: row.max }, preview);
    if (preview && suggested) {
      // Derive untouched fields every time. A manual grade needs the teacher's own reason.
      if (!customGrade && !request.comment && !request.edited?.comment) preview.comment = suggested.comment;
      if (!request.advice && !request.edited?.advice && !previous?.omitAdvice) preview.advice = suggested.advice;
    }
    feedback[row.id] = preview ? { ...request, comment: preview.comment, advice: preview.advice } : request;
    previews.set(row.id, preview);
    if (!preview) problems.set(row.id, ru ? "Уточните возможные повторы и утвердите языковой разбор." : "Resolve possible duplicates and confirm the language review.");
    else if (row.score !== null && needsManualReason({ score: row.score, max: row.max }, preview))
      problems.set(row.id, ru ? "Поясните ученику, почему итоговая оценка отличается от расчёта." : "Explain why the final grade differs from the calculation.");
  }
  const changed = returned.length > 0 || Object.keys(feedback).length > 0 || (canRescore && changedMultiMode) || Object.keys(decisions).length > 0 || Object.keys(points).length > 0 || (manual !== undefined && manual !== meta.verdict);

  const publish = (interim: boolean) => start(async () => {
    try {
      const response = await confirmCheckpoint(id, input, version,
        Object.fromEntries([...Object.keys(input), ...Object.keys(feedback)].map(key => [key, reviews[key]?.version ?? ""])), !interim && needsDecision && manual !== meta.verdict ? manual : undefined,
        canRescore && changedMultiMode ? selectedMultiMode : undefined, feedback, revisionVersion, autosave.theoryVersion,
        interim ? { points, decisions, selections, verdict: manual, mode: multiMode } : undefined);
      if (response.error) return setError(response.error);
      setError(""); router.refresh();
    } catch { setError(ru ? "Не удалось сохранить оценки. Попробуйте ещё раз." : "Couldn't save the grades. Try again."); }
  });

  return <div className="flex flex-col gap-3">
    {autosave.status !== "idle" && <div role="status" className={`noprint sticky top-[calc(var(--top-h)+8px)] z-30 self-end flex items-center flex-wrap gap-2 shadow-sm alert ${
      conflict || autosave.status === "failed" ? "" : autosave.status === "saving" ? "calm" : "ok"}`}>
      {conflict ? (ru ? "Срез изменился. Обновите страницу и сверьте решения по теории." : "Checkpoint changed. Reload and verify your theory marks.") :
        autosave.status === "failed" ? <>
          {ru ? "Не удалось сохранить теорию." : "Could not save theory marks."}
          <button type="button" className="btn secondary sm" onClick={autosave.retry}>{ru ? "Повторить" : "Retry"}</button>
        </> : autosave.status === "saving" ? (ru ? "Сохраняем теорию…" : "Saving theory…") :
          (ru ? "Теория сохранена в черновике" : "Theory saved as a draft")}
    </div>}
    {(waiting || returned.length > 0) && <section id="revision" className="card grid gap-2">
      {waiting && <strong>{ru ? "Срез на доработке. Он вернётся в «На проверку», когда ученик отправит все исправления." : "This test will return to your review queue when the student submits all requested revisions."}</strong>}
      {returned.map(row => <a className="alink" key={row.id} href={"#revision-" + row.id}>
        {ru ? "Перейти к новому ответу" : "View new answer"} №{result.rows.indexOf(row) + 1}
      </a>)}
    </section>}
    {canRescore && <section className="card">
      <fieldset className="checkpoint-verdict-choices" disabled={pending || conflict}>
        <legend>{ru ? "Пересчитать ответы" : "Rescore answers"}</legend>
        <label className="checkpoint-verdict-option">
          <input type="radio" name="checkpoint-multi-scoring" checked={selectedMultiMode === "per-option"}
            onChange={() => autosave.change({ decisions, mode: currentMultiMode === "per-option" ? undefined : "per-option" })} />
          <span>{ru ? "Считать каждый вариант отдельно" : "Score each option separately"}</span>
        </label>
        <label className="checkpoint-verdict-option">
          <input type="radio" name="checkpoint-multi-scoring" checked={selectedMultiMode === "any-correct"}
            onChange={() => autosave.change({ decisions, mode: currentMultiMode === "any-correct" ? undefined : "any-correct" })} />
          <span>{ru ? "Хотя бы один верный вариант" : "At least one correct option"}</span>
        </label>
      </fieldset>
      <p className="muted mt-2 mb-0">
        {selectedMultiMode === "any-correct"
          ? (ru ? "Если в вопросе несколько правильных вариантов, одного верного выбора достаточно для полного балла."
            : "For a question with several correct options, selecting one correct option earns full points.")
          : (ru ? "В вопросах с несколькими верными вариантами каждый выбранный ответ учитывается отдельно."
            : "Each selected answer in a question with several correct options is scored separately.")}
      </p>
    </section>}
    <CheckpointReport lockFilter={editing || pending} meta={{ ...meta, verdict: choice }} rows={rows.map(row => {
      if (!row.manual) return { ...row, teacherRejected: checkpointTeacherRejected(row) };
      const revision = latest(row.id);
      const review = revision?.phase === "open" ? revision.feedback :
        previews.has(row.id) ? previews.get(row.id) : revision?.phase === "submitted" ? undefined : publishedFeedback?.[row.id];
      const keep = revision?.phase === "submitted" && row.score != null &&
        keepCurrent(revision,{score:row.score,max:row.max,exact:row.exact});
      return { ...row, ...(keep && revision.mark && {score:revision.mark.score,exact:revision.mark.exact,right:revision.mark.score===revision.mark.max}), feedback: review ?? undefined,
        audio: row.recording ? checkpointRecordingUrl(id, row.id, row.recording) : undefined };
    })}
      correct={!changed ? publishedScores?.correct ?? correct : correct}
      total={!changed ? publishedScores?.total ?? total : total}
      pending={unmarked} draft={!published || changed} renderRow={(_row, index, duration) => {
        const row = rows[index];
        const original = result.rows[index];
        const revision = latest(row.id);
        const open = revision?.phase === "open";
        const fields = points[row.id] ?? {
          max: original.assessmentVersion ? "20" : original.score === null ? String(revision?.mark?.max ?? "") : String(original.max), score: original.score === null ? "" : String(original.score),
        };
        const edit = (name: "max" | "score", value: string) =>
          setPoints(current => ({ ...current, [row.id]: { ...fields, ...current[row.id], [name]: value, suggested: false } }));
        const decision = initialDraft?.accepted?.[row.id];
        const accepted = decision && decision.attempt === (revision?.phase === "submitted" ? revision.id : "") &&
          decision.languageVersion === (reviews[row.id]?.version ?? "") && decision.max === row.max && decision.score === row.score;
        const overridden = row.right !== row.automatic;
        const decisionLabel = overridden ? (row.right ? "pl.creditUndo" : "st.checkpointRestoreAnswer") :
          row.right ? "st.checkpointRejectAnswer" : "pl.creditAccept";
        const raw = selection(row.id);
        const share = feedback[row.id] ?? raw;
        const changeFeedback = (patch: Partial<FeedbackRequest>) => {
          setSelections(current => {
            const prior = current[row.id] ?? raw;
            const edited = { ...prior.edited,
              ...(patch.comment !== undefined && { comment: true }), ...(patch.advice !== undefined && { advice: true }) };
            return { ...current, [row.id]: { ...prior, ...patch, edited } };
          });
        };
        const previous = publishedFeedback?.[row.id];
        const preview = previews.get(row.id);
        const proposal = share.useReview && preview && feedbackPriorities(preview, ru);
        const allowExplanation = !preview || row.score === null || !adjusted({ score: row.score, max: row.max }, preview);
        const languageReview = !open && (row.recording || (row.answered && (row.type === "open" || row.type === "essay")))
          ? <CheckpointResponseLanguage id={id} itemId={row.id} recording={row.recording}
            answer={row.value} initial={reviews[row.id]} max={fields.max} publishing={pending}
            onBusy={onBusy}
            onChange={next => {
              // Neither a private edit nor applying a grade opts a published answer back in.
              if (!next.confirmed && share.useReview) changeFeedback({ useReview: false });
              setReviews(current => ({ ...current, [row.id]: next }));
              setPoints(current => {
                const mark = current[row.id];
                const verified = verifiedPoints(mark, next, row);
                return verified === mark ? current : { ...current, [row.id]: verified };
              });
            }}
            onUseScore={(max, score) => {
              setPoints(current => ({ ...current, [row.id]: { max: String(max), score: String(score), suggested: true } }));
            }} />
          : undefined;
        return <CheckpointAnswerCard key={row.id} row={row} number={index + 1} duration={duration}
          audio={revision ? <>
            {revision && <div id={"revision-" + row.id} className="grid gap-2 my-3">
              {!accepted && revision.phase !== "published" && <strong className="text-[var(--accent-text)]">{open ?
                ru ? "Отправлено на доработку" : "Revision requested" : revision.initiator === "student"
                ? ru ? "По инициативе ученика · оцените новый ответ" : "Student requested a new assessment"
                : ru ? "Новый ответ · оцените заново" : "New answer · grade again"}</strong>}
              {revisions[row.id].map((r, i) => <details key={r.id} open={open && r === revision}>
                <summary className="cursor-pointer">{ru ? "История доработки" : "Revision history"} {i + 1}</summary>
                {r.phase === "submitted" && r.mode && <p>{r.mode === "best"
                  ? ru ? "Учитывается лучший балл. При равенстве сохраняется прежний ответ." : "Best score counts. Previous answer wins ties."
                  : ru ? "Новый балл заменит предыдущий." : "New score replaces previous score."}</p>}
                <PreviousAttempt id={id} item={row.id} revision={r} />
              </details>)}
            </div>}
            {languageReview}
          </> : languageReview}
          actions={<>
            {row.assessmentVersion && row.graded && row.choices && row.expected && <CheckpointKeyEditor
              key={version+revisionVersion+row.id} id={id} item={row.id} options={row.choices} expected={row.expected}
              disabled={pending||changed||conflict||editing}/>}
            <CheckpointQuestionNote id={id} itemId={row.id} note={questionNotes?.[row.id]} />
            {!row.manual && (row.type !== "test-multi" || row.automaticScore!==undefined) && row.answered && <button className="plflag prcredit" type="button" disabled={pending || conflict}
              onClick={() => autosave.change({ mode: multiMode, decisions: { ...decisions, [row.id]: overridden ? null : !row.right } })}>
              <Icon name={overridden ? "undo" : row.right ? "close" : "check"} size="sm" />{t(decisionLabel)}
            </button>}
          </>}>
          {row.stage !== row.questionTopic && <div className="small muted">{row.stage}</div>}
          {!row.graded && <div className="small muted">{t("st.checkpointPractice")}</div>}
          {row.right && row.expected && row.expected !== row.value && <p className="small mb-0">{t("pl.correct")} <b>{row.expected}</b></p>}
          {row.key && <p className="small">Ключ для преподавателя · {row.key}</p>}
          {row.first && row.first !== row.value && <p className="small muted">Первый ответ · {row.first}</p>}
          {row.manual && !open && <div className="grid gap-3 sm:grid-cols-2 mt-3">
            {published && original.score !== null && <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
              <strong className="small">{ru ? "Опубликовано" : "Published"} · {original.score} / {original.max}</strong>
              {points[row.id] ? <button className="btn secondary sm" type="button" disabled={pending || busy[row.id]}
                onClick={() => setPoints(current => { const next = { ...current }; delete next[row.id]; return next; })}>
                {ru ? "Вернуть опубликованный балл" : "Restore published score"}
              </button> : row.answered && <button className="btn secondary sm" type="button" disabled={pending || busy[row.id]}
                onClick={() => edit("score", "")}>{ru ? "Отменить утверждение и переоценить" : "Reopen and regrade"}</button>}
              <p className="small muted m-0">{ru ? "Ученик видит прежний балл до повторной публикации." : "The previous grade stays visible until you republish."}</p>
            </div>}
            <label className="field">Максимальный балл
              <input className="input" type="number" min="0.01" max="1000" step="0.01" inputMode="decimal" value={fields.max}
                disabled={!!row.assessmentVersion || pending || busy[row.id]} onChange={event => edit("max", event.target.value)} />
            </label>
            <label className="field">Балл ученика
              <input className="input" type="number" min="0" max={fields.max || undefined} step="0.01" inputMode="decimal"
                value={fields.score} readOnly={!row.answered} disabled={pending || busy[row.id]} onChange={event => edit("score", event.target.value)} />
            </label>
            {points[row.id]?.suggested && <span className="small muted sm:col-span-2">{ru ? "Подставлена рекомендация. Балл можно изменить вручную." : "Suggested score applied. You can override it."}</span>}
            {points[row.id] && row.score === null &&
              <p className="small muted sm:col-span-2 m-0">Укажите максимум больше нуля и балл от нуля до максимума.</p>}
          </div>}
          {languageReview && <fieldset className="checkpoint-share noprint mt-3 min-w-0 p-3 grid gap-3 rounded-xl bg-[var(--surface2)]" disabled={pending || busy[row.id]}>
            <strong>{ru ? "Разбор для ученика" : "Student feedback"}</strong>
            {reviews[row.id]?.confirmed && <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={share.useReview}
                onChange={event => changeFeedback({ useReview: event.target.checked })} />
              <span>{ru ? "Включить утверждённые пометки и разбор требований в публикацию" : "Publish confirmed annotations and task feedback"}</span>
            </label>}
            {!share.useReview && <span className="small muted">{previous?.text
              ? ru ? "Ученик сохранит ранее опубликованный разбор." : "The student keeps the previous review."
              : ru ? "Пометки и требования пока не включены в публикацию." : "Annotations and requirements are not selected."}</span>}
            {reviews[row.id]?.confirmed && reviews[row.id].taskReview && <div className="grid gap-2 min-w-0">
              <button type="button" className="btn tinted sm justify-self-start max-w-full" style={{ whiteSpace: "normal" }}
                disabled={!missingCoaching(reviews[row.id].taskReview!)}
                onClick={() => {
                  const current = reviews[row.id];
                  setCoaching(row.id);
                  setNotice(undefined);
                  start(async () => {
                    try {
                      const response = await generateCheckpointCoaching(id, row.id, row.recording ? current.transcript ?? "" : row.value, current.version ?? "");
                      if (response.language && response.added) {
                        const next = response.language;
                        setReviews(old => ({ ...old, [row.id]: next }));
                      }
                      setNotice({ key: row.id, version: response.language?.version ?? current.version, text: response.error ??
                        (response.added ? ru ? "Разбор дополнен. Баллы и ручные правки сохранены." : "Review updated. Grades and edits are unchanged."
                          : ru ? "Новых рекомендаций нет." : "No new suggestions.") });
                    } catch {
                      setNotice({ key: row.id, version: current.version, text: ru ? "Не удалось получить рекомендации. Попробуйте ещё раз." : "Could not generate feedback. Try again." });
                    } finally { setCoaching(""); }
                  });
                }}>
                {coaching === row.id ? ru ? "Готовим рекомендации…" : "Generating suggestions…" :
                  ru ? "Сгенерировать рекомендации с ИИ" : "Generate recommendations with AI"}
              </button>
              <span className="small muted">{!missingCoaching(reviews[row.id].taskReview!) && share.useReview
                ? ru ? "Рекомендации уже заполнены. Их можно отредактировать ниже." : "Recommendations are ready. Edit them below."
                : share.useReview
                ? ru ? "ИИ дополнит разбор и примеры. Ваши правки сохранятся. Если меняете балл, объясните причину в комментарии." :
                  "AI adds suggestions and examples without overwriting edits. Explain manual grade changes in your comment."
                : ru ? "Чтобы использовать рекомендации в полях ниже, включите разбор в публикацию." :
                  "Select the review above to use suggestions in the fields below."}</span>
              {notice?.key === row.id && notice.version === reviews[row.id].version && <span role="status" className="small">{notice.text}</span>}
            </div>}
            {proposal && (proposal.advice !== share.advice || (allowExplanation && proposal.comment !== share.comment)) &&
              <details className="min-w-0">
                <summary className="cursor-pointer text-[var(--accent-text)]">{ru ? "Сравнить с рекомендациями по разбору" : "Compare with review suggestions"}</summary>
                {(["comment", "advice"] as const).map(field => (field === "advice" || allowExplanation) && proposal[field] !== share[field] &&
                  <div key={field} className="my-2">
                    <p className="small whitespace-pre-wrap [overflow-wrap:anywhere]">{proposal[field]}</p>
                    <button className="btn secondary sm" type="button" onClick={() => changeFeedback({ [field]: proposal[field] })}>
                      {field === "comment" ? ru ? "Заменить комментарий" : "Replace comment" : ru ? "Заменить рекомендации" : "Replace advice"}
                    </button>
                  </div>)}
              </details>}
            <label className="field">{ru ? "Комментарий ученику · За что выставлен балл" : "Comment for the student · Reasons for the grade"}
              <textarea rows={4} className="textarea" maxLength={2000} value={share.comment}
                placeholder={ru ? "За что выставлен этот балл" : "Explain this score"} onChange={e => changeFeedback({ comment: e.target.value })} />
            </label>
            <label className="field">{ru ? "Рекомендации" : "Next steps"}
              <textarea rows={Math.min(16, 4 + share.advice.split("\n").length * 2)} className="textarea" maxLength={maxAdvice} value={share.advice}
                placeholder={ru ? "Что стоит потренировать" : "What to practise"} onChange={e => changeFeedback({ advice: e.target.value })} />
            </label>
            {problems.has(row.id) && <span className="small" role="status">{problems.get(row.id)}</span>}
            {(preview || (!previews.has(row.id) && previous)) && row.score !== null && <CheckpointFeedback preview feedback={(preview ?? previous)!} score={row.score} max={row.max} />}
          </fieldset>}
          {open && <button className="btn secondary sm mt-3 noprint" type="button" disabled={editing || pending || autosave.blocked || !!returning}
            onClick={() => {
              if (!window.confirm(ru ? "Отозвать запрос? Если ученик уже начал ответ, отправить его будет нельзя." :
                "Withdraw the request? The student will no longer be able to submit this draft.")) return;
              start(async () => {
                try {
                  const response = await requestCheckpointRevision(id, row.id, version, revisionVersion, reviews[row.id]?.version ?? "",
                    { withdraw: revision.id, message: "", attach: false, draft: { points, decisions, selections, verdict: manual, mode: multiMode } }, autosave.theoryVersion);
                  if (response.error) return setError(response.error);
                  router.refresh();
                } catch { setError(ru ? "Не удалось отозвать запрос." : "Couldn't withdraw this request."); }
              });
            }}>{ru ? "Отозвать запрос на доработку" : "Withdraw revision request"}</button>}
          {row.manual && row.answered && !open && (!published || points[row.id] || revision?.phase === "submitted") &&
            ["essay", "open", "record"].includes(row.type) && <div className="noprint mt-3 flex flex-wrap items-center gap-2">
              {accepted && <strong className="pill green">{ru ? "Задание принято" : "Task accepted"} · {row.score} / {row.max}</strong>}
              <button type="button" className={accepted ? "btn secondary sm" : "btn primary sm"}
                disabled={editing || pending || autosave.blocked || !!returning || (!accepted && (row.score === null || problems.has(row.id)))}
                onClick={() => start(async () => {
                  setError("");
                  try {
                    const response = await requestCheckpointRevision(id, row.id, version, revisionVersion, reviews[row.id]?.version ?? "",
                      { decision: accepted ? "reopen" : "accept", message: "", attach: false, share,
                        draft: { points: { ...points, [row.id]: fields }, decisions, selections, verdict: manual, mode: multiMode } }, autosave.theoryVersion);
                    if (response.error) return setError(response.error);
                    router.refresh();
                  } catch { setError(ru ? "Не удалось сохранить решение по заданию." : "Couldn't save the task decision."); }
                })}>
                {accepted ? ru ? "Отменить принятие" : "Undo acceptance" : ru ? "Принять задание" : "Accept task"}
              </button>
              <span className="small muted">{row.score === null ? ru ? "Сначала укажите балл и максимум." : "Enter a grade and maximum first." :
                ru ? "Решение сохраняется в черновике. После публикации результатов ученик сможет улучшить зачётное задание." :
                  "Saved privately. After you share results the student can retry a graded task."}</span>
            </div>}
          {row.manual && (!accepted || returning === row.id) && (!revision || revision.phase === "published") && ["essay", "open", "record"].includes(row.type) &&
            <fieldset className="noprint mt-3 min-w-0 grid gap-3" disabled={editing || pending}>
              {returning !== row.id ? <button className="btn secondary sm justify-self-start" type="button" disabled={!!returning}
                onClick={() => { setReturning(row.id); setMessage(""); setSendError(""); setAttach(Boolean(languageReview && (share.useReview || previous || share.comment || share.advice))); }}>
                {ru ? "Отправить задание на доработку" : "Request revision of this task"}
              </button> : <>
                <label className="field">{ru ? "Что нужно изменить в этом ответе?" : "What should the student revise?"}
                  <textarea rows={3} className="textarea" maxLength={2000} value={message} onChange={e => setMessage(e.target.value)}
                    placeholder={ru ? "Уточни, какую часть условия ты пропустила, и дополни ответ." : "Explain what to improve."} />
                </label>
                {languageReview && <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1" checked={attach} onChange={e => setAttach(e.target.checked)} />
                  {share.useReview || previous ? ru ? "Приложить выбранный выше разбор и комментарии для ученика" : "Attach the feedback selected above" :
                    ru ? "Приложить комментарии без разбора. Чтобы приложить пометки, утвердите и выберите их выше." :
                      "Attach comments only. Confirm and select annotations above to include them."}
                </label>}
                <p className="small muted m-0">{ru ? "Ученик сразу увидит сообщение и выбранный разбор. Остальные задания и опубликованные оценки сохранятся." :
                  "The student will see this message and selected feedback now. Other answers and published scores stay unchanged."}</p>
                {sendError && <p className="alert" role="alert">{sendError}</p>}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn primary sm" disabled={!message.trim() || autosave.blocked} onClick={() => start(async () => {
                    try {
                      const response = await requestCheckpointRevision(id, row.id, version, revisionVersion, reviews[row.id]?.version ?? "",
                        { message, attach, share, draft: { points, decisions, selections, verdict: manual, mode: multiMode } }, autosave.theoryVersion);
                      if (response.error) return setSendError(response.error);
                      setReturning(""); router.refresh();
                    } catch { setSendError(ru ? "Не удалось отправить. Повторите попытку." : "Couldn't send. Please retry."); }
                  })}>{ru ? "Отправить ученику" : "Send to student"}</button>
                  <button type="button" className="btn secondary sm" onClick={() => setReturning("")}>{ru ? "Отмена" : "Cancel"}</button>
                </div>
              </>}
            </fieldset>}
        </CheckpointAnswerCard>;
      }} />
    <section className="card checkpoint-review-publish">
      <div>
        <h2 className="m-0">{ru ? "Проверка среза" : "Checkpoint review"}</h2>
        <p className="muted mb-0 mt-2">{published && !changed
          ? (ru ? "Результат опубликован" : "Result published")
          : unmarked ? (ru ? "Для итогового зачёта оцените открытые ответы." : "Grade the open answers before publishing.")
          : (ru ? "После утверждения результат появится у ученика в «Моих тестах»." : "Publishing makes the result available in the student's test history.")}</p>
      </div>
      {needsDecision && <fieldset className="checkpoint-verdict-choices" disabled={pending}>
        <legend>{ru ? "Решение по срезу" : "Checkpoint decision"}</legend>
        <label className="checkpoint-verdict-option">
          <input type="radio" name="checkpoint-verdict" checked={choice === "passed"} onChange={() => setManual("passed")} />
          <span>{ru ? meta.gender === "f" ? "Сдала" : meta.gender === "m" ? "Сдал" : "Зачесть" : "Pass"}</span>
        </label>
        <label className="checkpoint-verdict-option">
          <input type="radio" name="checkpoint-verdict" checked={choice === "retake"} onChange={() => setManual("retake")} />
          <span>{ru ? "На доработку" : "Needs revision"}</span>
        </label>
      </fieldset>}
      {error && <p className="alert m-0" role="alert">{error}</p>}
      {problems.size > 0 && <p className="alert m-0">{ru ? "Завершите разбор ответов" : "Complete feedback for answers"} №{rows.flatMap((r,i) => problems.has(r.id) ? [i+1] : []).join(", ")}</p>}
      {Object.keys(feedback).length > 0 && <p className="small m-0">{ru ? "Обновится обратная связь к ответам" : "Feedback to update"} №{rows.flatMap((r,i) => feedback[r.id] ? [i+1] : []).join(", ")}</p>}
      {editing && <p className="muted small m-0">{ru ? "Перед публикацией завершите проверку и сохраните правки." : "Finish reviewing and save edits before publishing."}</p>}
      {!published && <div className="grid gap-2">
        <p className="small muted m-0">{hasInterim
          ? ru ? "Ученику доступна предыдущая промежуточная версия. Чтобы показать изменения, обновите её." :
            "The previous interim report is visible. Update it to share changes."
          : ru ? "Можно показать весь срез до зачёта, даже если вы ждёте доработку. Ученик увидит ответы, текущие баллы и выбранные комментарии. Оценённые практические задания можно будет улучшить." :
            "Share the full review before final approval, even while waiting for revisions. The student can see answers, available marks and selected feedback, and retry graded practice."}</p>
        <button type="button" className="btn tinted self-start max-w-full" style={{ whiteSpace: "normal" }}
          disabled={autosave.blocked || !!returning || pending || editing || problems.size > 0 ||
            rows.some(row => points[row.id]?.score.trim() && row.score === null)}
          onClick={() => publish(true)}>{hasInterim ? ru ? "Обновить промежуточные результаты" : "Update interim results" :
            ru ? "Показать ученику промежуточные результаты" : "Share interim results"}</button>
      </div>}
      <button type="button" className="btn primary self-start" disabled={autosave.blocked || waiting || !!returning || pending || editing || problems.size > 0 || (published && !changed) || unmarked || (needsDecision && !choice)} onClick={() => publish(false)}>{published ? (ru ? "Утвердить обновлённый результат" : "Publish updated result") : ru ? "Утвердить и опубликовать" : "Approve and publish"}</button>
    </section>
  </div>;
}
