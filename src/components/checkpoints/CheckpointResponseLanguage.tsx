"use client";

import { useState, useTransition } from "react";
import { transcribePlacement } from "@/components/ai/audio";
import { AnnotatedResponse } from "@/components/placement/AnnotatedResponse";
import { assessCheckpointTask, reviewCheckpointLanguage, saveCheckpointTranscript, updateCheckpointLanguageReview } from "@/lib/checkpoints/language-actions";
import { checkpointDraftRevision, type CheckpointLanguage } from "@/lib/checkpoints/language";
import type { WordTiming } from "@/lib/ai/speechkit-transcript";
import { checkpointRecordingUrl } from "@/lib/checkpoints/recordings";
import { useT } from "@/lib/i18n/client";

export function CheckpointResponseLanguage({ id, itemId, recording, answer, initial, max, onUseScore }: {
  id: string; itemId: string; recording?: string; answer: string; initial?: CheckpointLanguage;
  max: string; onUseScore: (max: number, score: number) => void;
}) {
  const { lang, t } = useT();
  const ru = lang === "ru";
  const [language, setLanguage] = useState(initial ?? {});
  const [transcript, setTranscript] = useState(initial?.transcript ?? "");
  const [error, setError] = useState("");
  const [taskError, setTaskError] = useState("");
  const [operation, setOperation] = useState<"speech" | "save" | "review" | "confirm" | "decision" | "task">();
  const [pending, start] = useTransition();
  const audio = recording && checkpointRecordingUrl(id, itemId, recording);
  const dirty = Boolean(audio && transcript !== (language.transcript ?? ""));
  const source = audio ? language.transcript ?? "" : answer;
  const draft = language.draft;
  const task = language.confirmed ? language.taskReview : undefined;
  const number = new Intl.NumberFormat(ru ? "ru-RU" : "en-GB", { maximumFractionDigits: 2 });
  const text = (russian: string, english: string) => ru ? russian : english;

  async function save(text: string, timings?: WordTiming[]) {
    if (!recording) return;
    const result = await saveCheckpointTranscript(id, itemId, recording, language.transcript ?? "", text, timings);
    if (result.error) { setError(result.error); return; }
    if (result.language) {
      setLanguage(result.language);
      setTranscript(result.language.transcript ?? "");
    }
  }

  function run(kind: NonNullable<typeof operation>, decision?: { index: number; dismissed: boolean }) {
    setOperation(kind);
    setError("");
    setTaskError("");
    const showError = kind === "task" ? setTaskError : setError;
    start(async () => {
      try {
        if (kind === "speech" && audio) {
          const file = await fetch(audio);
          if (!file.ok) throw new Error();
          const recognized = await transcribePlacement(await file.blob());
          if (!recognized.text.trim()) throw new Error();
          await save(recognized.text, recognized.words);
        } else if (kind === "save") await save(transcript);
        else {
          const result = kind === "review" ? await reviewCheckpointLanguage(id, itemId, source)
            : kind === "task" ? await assessCheckpointTask(id, itemId, source, max.trim() ? Number(max) : undefined)
            : await updateCheckpointLanguageReview(id, itemId, source, checkpointDraftRevision(draft ?? []), decision);
          if (result.error) showError(result.error);
          else if (result.language) {
            setLanguage(result.language);
            if (audio) setTranscript(result.language.transcript ?? "");
          }
        }
      } catch {
        showError(kind === "speech"
          ? ru ? "Не удалось расшифровать запись. Прослушайте её и при необходимости внесите текст вручную." : "Transcription failed. Play the recording and enter the text manually if needed."
          : ru ? "Не удалось выполнить действие. Попробуйте ещё раз." : "This action failed. Try again.");
      } finally {
        setOperation(undefined);
      }
    });
  }

  return <section className="checkpoint-language-review noprint flex flex-col gap-4 min-w-0 mt-3"
    aria-label={text("Проверка открытого ответа", "Open response review")}>
    {audio && <>
      <audio controls preload="metadata" src={audio} className="w-full" aria-label={ru ? "Запись ответа" : "Recorded answer"} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn secondary sm" disabled={pending || dirty} onClick={() => run("speech")}>
          {operation === "speech" ? ru ? "Распознаём речь…" : "Transcribing…" :
            language.transcript ? ru ? "Расшифровать заново" : "Transcribe again" : ru ? "Расшифровать запись" : "Transcribe recording"}
        </button>
      </div>
      <label className="field">{ru ? "Расшифровка" : "Transcript"}
        <textarea className="textarea" rows={3} value={transcript} maxLength={12000} disabled={pending}
          onChange={event => setTranscript(event.target.value)} />
      </label>
      {dirty && <div className="flex flex-wrap gap-2">
        <button type="button" className="btn secondary sm" disabled={pending} onClick={() => run("save")}>
          {ru ? "Сохранить расшифровку" : "Save transcript"}
        </button>
        <button type="button" className="btn plain sm" disabled={pending} onClick={() => setTranscript(language.transcript ?? "")}>
          {ru ? "Отменить правки" : "Discard changes"}
        </button>
      </div>}
    </>}
    <div className="flex flex-wrap gap-2 items-center justify-between">
      <h3 className="m-0">{text("1. Языковой разбор", "1. Language review")}</h3>
      <button type="button" className="btn secondary sm" disabled={pending || dirty || !source.trim()} onClick={() => run("review")}>
        {operation === "review" ? text("Проверяем…", "Checking…")
          : draft ? text("Проверить язык заново", "Review language again") : text("Проверить язык с ИИ", "Review language with AI")}
      </button>
    </div>
    {error && <p className="alert m-0" role="alert">{error}</p>}
    {source && <div className="checkpoint-language-columns">
      <div>
        <h4 className="mt-0 mb-2">{audio ? text("Текст расшифровки", "Transcript text") : text("Текст ученика", "Student response")}</h4>
        <AnnotatedResponse key={source + checkpointDraftRevision(draft ?? [])} text={source}
          edits={dirty ? [] : draft?.filter(edit => edit.decision !== "dismissed") ?? []} kind={audio ? "speaking" : "writing"} />
      </div>
      <div>
        <h4 className="mt-0 mb-2">{text("Пометки ИИ", "AI annotations")}</h4>
        {dirty || !draft ? <p className="muted small m-0">{text("Пометки появятся после языковой проверки.", "Annotations appear after the language review.")}</p>
          : !draft.length ? <p className="muted small m-0">{text("ИИ не предложил языковых правок.", "AI suggested no language changes.")}</p>
          : <ul className="checkpoint-language-notes">
            {draft.map((edit, index) => {
              const dismissed = edit.decision === "dismissed";
              return <li key={index} data-dismissed={dismissed}>
                <span className="small muted">{dismissed ? text("Пометка снята", "Dismissed")
                  : t(edit.kind === "suggestion" ? "pl.annotationKind.suggestion" : "pl.annotationKind.error")}</span>
                <p className="m-0"><span>{edit.original}</span>{edit.corrected && <> → <strong>{edit.corrected}</strong></>}</p>
                <p className="small m-0">{edit.explanation}</p>
                <button type="button" className="btn plain sm self-start" disabled={pending}
                  onClick={() => run("decision", { index, dismissed: !dismissed })}>
                  {dismissed ? text("Вернуть пометку", "Restore annotation") : text("Снять пометку", "Dismiss annotation")}
                </button>
              </li>;
            })}
          </ul>}
      </div>
    </div>}
    {!dirty && draft && <div className="flex flex-wrap items-center gap-2">
      {language.confirmed ? <span className="pill green">{text("Языковой разбор утверждён", "Language review confirmed")}</span>
        : <button type="button" className="btn secondary sm" disabled={pending} onClick={() => run("confirm")}>
          {text("Утвердить языковой разбор", "Confirm language review")}
        </button>}
    </div>}
    <section className="checkpoint-task-review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0">{text("2. Выполнение задания", "2. Task fulfillment")}</h3>
        <button type="button" className="btn secondary sm" disabled={pending || dirty || !language.confirmed} onClick={() => run("task")}>
          {operation === "task" ? text("Проверяем требования…", "Reviewing requirements…") : text("Проверить выполнение задания", "Review task fulfillment")}
        </button>
      </div>
      {!language.confirmed && <p className="muted small m-0">{text("Сначала утвердите языковой разбор.", "Confirm the language review first.")}</p>}
      {taskError && <p className="alert m-0" role="alert">{taskError}</p>}
      {!dirty && task && <>
        <ul className="checkpoint-language-notes">
          {task.requirements.map(row => <li key={row.instruction}>
            <div className="flex flex-wrap justify-between items-center gap-2">
              <span className={`pill ${row.status === "met" ? "green" : row.status === "partial" ? "orange" : "red"}`}>
                {row.status === "met" ? text("Выполнено", "Met") : row.status === "partial" ? text("Частично", "Partial") : text("Упущено", "Missing")}
              </span>
              <b className="small">{number.format(row.max - row.deduction)} / {number.format(row.max)}
                {row.deduction > 0 && <> · −{number.format(row.deduction)}</>}</b>
            </div>
            <p className="m-0"><strong>{text("Требование", "Requirement")}</strong> · {row.instruction}</p>
            {row.evidence && <blockquote className="m-0">{row.evidence}</blockquote>}
            <p className="m-0 small">{row.explanation}</p>
          </li>)}
        </ul>
        <div className="flex flex-wrap gap-3 items-center">
          <strong>{text("Рекомендация ИИ", "AI recommendation")} · {number.format(task.score)} / {number.format(task.max)}</strong>
          <button type="button" className="btn secondary sm" onClick={() => onUseScore(task.max, task.score)}>
            {text("Подставить в поля оценки", "Fill in score fields")}
          </button>
        </div>
      </>}
    </section>
  </section>;
}
