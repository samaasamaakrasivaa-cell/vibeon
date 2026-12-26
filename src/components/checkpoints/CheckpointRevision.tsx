"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { improveCheckpointText, submitCheckpointRevision } from "@/lib/checkpoints/actions";
import { checkpointRecordingUrl } from "@/lib/checkpoints/recordings";
import type { Revision } from "@/lib/checkpoints/revisions";
import { safeRichHtml } from "@/lib/tasks/rich-html";
import { useT } from "@/lib/i18n/client";
import { CheckpointFeedback } from "./CheckpointFeedback";
import { CheckpointVoice } from "./CheckpointVoice";

export type SharedAttempt = Pick<Revision, "answer" | "feedback" | "message" | "mark" | "initiator">;

export function PreviousAttempt({ id, item, revision }: {
  id: string; item: string; revision: SharedAttempt;
}) {
  const { lang } = useT();
  const ru = lang === "ru";
  const { answer, feedback, message, mark } = revision;
  return <div className="grid gap-2 min-w-0 [overflow-wrap:anywhere]">
    {message && <div className="p-3 rounded-xl bg-[var(--surface2)]">
      <strong>{ru ? "Что доработать" : "What to revise"}</strong>
      <p className="m-0 whitespace-pre-wrap">{message}</p>
    </div>}
    <strong>{ru ? "Предыдущий ответ" : "Previous answer"}{mark && <> · {mark.score} / {mark.max}</>}</strong>
    {answer?.recording ? <audio controls preload="none" className="w-full" src={checkpointRecordingUrl(id, item, answer.recording)} /> :
      !feedback?.text && <p className="m-0 whitespace-pre-wrap">{answer?.value || (ru ? "Нет ответа" : "No answer")}</p>}
    {feedback && <CheckpointFeedback expanded feedback={feedback} score={mark?.score ?? null} max={mark?.max ?? 0} />}
  </div>;
}

export type RevisionPrompt = { title: string; question: string; keyword?: string; voice: boolean };
export function RevisionTask({ prompt }: { prompt: RevisionPrompt }) {
  return <div className="grid gap-2 min-w-0 [overflow-wrap:anywhere]">
    {prompt.title && prompt.title !== prompt.question && <div dangerouslySetInnerHTML={{ __html: safeRichHtml(prompt.title) }} />}
    <div className="checkpoint-question-prompt" dangerouslySetInnerHTML={{ __html: safeRichHtml(prompt.question) }} />
    {prompt.keyword && <strong>{prompt.keyword}</strong>}
  </div>;
}

type Attempt = { kind: "requested"; revisionId: string; initial?: string } | { kind: "voluntary"; master?: boolean; version: string; score: number | null; max:number };

export function SubmitRevision({ id, item, prompt, attempt }: {
  id: string; item: string; prompt: RevisionPrompt; attempt: Attempt;
}) {
  const { lang } = useT();
  const ru = lang === "ru";
  const [mode,setMode] = useState<"best" | "latest">(attempt.kind === "voluntary" && attempt.master ? "best" : "latest");
  const voluntary = attempt.kind === "voluntary";
  const [value, setValue] = useState("");
  const [recording, setRecording] = useState(voluntary ? undefined : attempt.initial);
  const [blob, setBlob] = useState<Blob>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const router = useRouter();
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    setRecording(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  const label = voluntary ? ru ? "Улучшить свой результат" : "Improve my result" :
    ru ? "Переделать задание" : "Redo task";
  const send = () => start(async () => {
    setError("");
    try {
      if (voluntary && prompt.voice) {
        if (!blob) return;
        const body = new FormData();
        body.append("file", blob, "answer");
        const response = await fetch(checkpointRecordingUrl(id, item, "") + "&improve=" + encodeURIComponent(attempt.version) + "&mode=" + mode,
          { method: "POST", body });
        if (response.status === 409) return setError(ru ? "Задание изменилось или уже отправлено. Обновите страницу." : "This task has changed. Refresh the page.");
        if (!response.ok) throw new Error("upload");
      } else {
        const result = voluntary ? await improveCheckpointText(id, item, attempt.version, value, mode) :
          await submitCheckpointRevision(id, item, attempt.revisionId, value, recording);
        if (result.error) return setError(result.error);
      }
      dialog.current?.close();
      router.refresh();
    } catch { setError(ru ? "Не удалось отправить. Повторите попытку." : "Couldn't submit. Please retry."); }
  });

  return <div className="noprint mt-3 min-w-0">
    <button className={voluntary ? "btn tinted" : "btn primary w-full"} style={{ whiteSpace: "normal" }} type="button" aria-haspopup="dialog"
      onClick={() => { dialog.current?.showModal(); dialog.current?.scrollTo(0, 0); }}>{label}</button>
    <dialog ref={dialog} aria-labelledby={titleId} className="checkpoint-retry" onCancel={e => {
      if (pending || busy) e.preventDefault();
    }} onClose={() => dialog.current?.querySelector("audio")?.pause()}>
      <header className="flex items-center justify-between gap-2">
        <h2 className="m-0" id={titleId}>{label}</h2>
        <button type="button" className="btn secondary sm" disabled={pending || busy}
          onClick={() => dialog.current?.close()}>{ru ? "Назад" : "Back"}</button>
      </header>
      {voluntary && attempt.master && <fieldset className="grid gap-2 my-3" disabled={busy || pending || !!value || !!blob}>
        <legend>{ru ? "Сейчас учтено" : "Current score"} · {attempt.score}/{attempt.max}</legend>
        <label><input type="radio" name={titleId} checked={mode==="best"} onChange={()=>setMode("best")}/> {ru ? "Улучшить результат. При равном или меньшем балле сохранится текущая работа." : "Improve. Keep the current answer on a tie or lower score."}</label>
        <label><input type="radio" name={titleId} checked={mode==="latest"} onChange={()=>setMode("latest")}/> {ru ? "Пройти повторную оценку. Новый балл заменит текущий, даже если он ниже." : "Reassess. The new score counts even if lower."}</label>
      </fieldset>}
      <div className="my-4 p-4 rounded-xl bg-[var(--surface2)]"><RevisionTask prompt={prompt} /></div>
      <fieldset disabled={pending} className="min-w-0 grid gap-3">
        <legend className="font-semibold mb-2">{ru ? "Новый ответ" : "New answer"}</legend>
        {prompt.voice ? <CheckpointVoice checkpointId={id} item={item} recording={recording}
          revisionId={voluntary ? undefined : attempt.revisionId} onChange={setRecording} onBusy={setBusy}
          onLocal={voluntary ? file => { setBlob(file); if (!file) setRecording(undefined); } : undefined} /> :
          <textarea className="textarea" aria-label={ru ? "Новый ответ" : "New answer"} rows={7} maxLength={8000}
            value={value} onChange={e => setValue(e.target.value)} />}
        <p className="small muted m-0">{mode === "best" ? (ru ? "При равном или меньшем балле сохранится прежний результат." : "Your previous result stays if your new score is equal or lower.") : ru ?
          "После проверки в итог войдёт последняя утверждённая оценка, даже если она ниже прежней. Предыдущий ответ останется в истории." :
          "Your latest approved grade will count, even if it is lower. Your previous answer stays in the history."}</p>
        {error && <p className="alert" role="alert">{error}</p>}
        <button className="btn primary w-full" type="button" disabled={busy || pending || (prompt.voice ? !recording : !value.trim())}
          onClick={send}>{pending ? ru ? "Отправляем…" : "Sending…" : ru ? "Отправить учителю на проверку" : "Send to teacher for review"}</button>
      </fieldset>
    </dialog>
  </div>;
}
