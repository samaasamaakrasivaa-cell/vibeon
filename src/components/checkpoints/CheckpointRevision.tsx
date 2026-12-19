"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { submitCheckpointRevision } from "@/lib/checkpoints/actions";
import { checkpointRecordingUrl } from "@/lib/checkpoints/recordings";
import type { Revision } from "@/lib/checkpoints/revisions";
import { useT } from "@/lib/i18n/client";
import { CheckpointFeedback } from "./CheckpointFeedback";
import { CheckpointVoice } from "./CheckpointVoice";

export function PreviousAttempt({ id, item, revision }: {
  id: string; item: string; revision: Pick<Revision, "answer" | "feedback" | "message" | "mark">;
}) {
  const { lang } = useT();
  const ru = lang === "ru";
  const { answer, feedback, message, mark } = revision;
  return <div className="grid gap-2 min-w-0 [overflow-wrap:anywhere]">
    <div className="p-3 rounded-xl bg-[var(--surface2)]">
      <strong>{ru ? "Что доработать" : "What to revise"}</strong>
      <p className="m-0 whitespace-pre-wrap">{message}</p>
    </div>
    <strong>{ru ? "Предыдущий ответ" : "Previous answer"}{mark && <> · {mark.score} / {mark.max}</>}</strong>
    {answer?.recording ? <audio controls preload="none" className="w-full" src={checkpointRecordingUrl(id, item, answer.recording)} /> :
      <p className="m-0 whitespace-pre-wrap">{answer?.value || (ru ? "Нет ответа" : "No answer")}</p>}
    {feedback && <CheckpointFeedback expanded feedback={feedback} score={mark?.score ?? null} max={mark?.max ?? 0} />}
  </div>;
}

export function SubmitRevision({ id, item, revisionId, voice, initial }: {
  id: string; item: string; revisionId: string; voice: boolean; initial?: string;
}) {
  const { lang } = useT();
  const ru = lang === "ru";
  const [value, setValue] = useState("");
  const [recording, setRecording] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  return <fieldset disabled={pending} className="min-w-0 grid gap-3 mt-4">
    <legend className="font-semibold mb-2">{ru ? "Новый ответ" : "New answer"}</legend>
    {voice ? <CheckpointVoice checkpointId={id} item={item} recording={recording} revisionId={revisionId}
      onChange={setRecording} onBusy={setBusy} /> :
      <textarea className="textarea" aria-label={ru ? "Новый ответ" : "New answer"} rows={7} maxLength={8000}
        value={value} onChange={e => setValue(e.target.value)} />}
    {error && <p role="alert">{error}</p>}
    <button className="btn primary justify-self-start" type="button" disabled={busy || pending || (voice ? !recording : !value.trim())}
      onClick={() => start(async () => {
        try {
          const result = await submitCheckpointRevision(id, item, revisionId, value, recording);
          if (result.error) return setError(result.error);
          router.refresh();
        } catch { setError(ru ? "Не удалось отправить. Повторите попытку." : "Couldn't submit. Please retry."); }
      })}>{ru ? "Отправить новый ответ" : "Send new answer"}</button>
  </fieldset>;
}
