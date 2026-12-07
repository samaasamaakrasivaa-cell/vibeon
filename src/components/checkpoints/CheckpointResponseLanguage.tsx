"use client";

import { useState, useTransition } from "react";
import { transcribePlacement } from "@/components/ai/audio";
import { AnnotatedResponse } from "@/components/placement/AnnotatedResponse";
import { reviewCheckpointLanguage, saveCheckpointTranscript } from "@/lib/checkpoints/language-actions";
import type { CheckpointLanguage } from "@/lib/checkpoints/language";
import { checkpointRecordingUrl } from "@/lib/checkpoints/recordings";
import { useT } from "@/lib/i18n/client";

export function CheckpointResponseLanguage({ id, itemId, recording, answer, initial }: {
  id: string; itemId: string; recording?: string; answer: string; initial?: CheckpointLanguage;
}) {
  const { lang } = useT();
  const ru = lang === "ru";
  const [language, setLanguage] = useState(initial ?? {});
  const [transcript, setTranscript] = useState(initial?.transcript ?? "");
  const [error, setError] = useState("");
  const [operation, setOperation] = useState<"speech" | "save" | "review">();
  const [pending, start] = useTransition();
  const audio = recording && checkpointRecordingUrl(id, itemId, recording);
  const dirty = Boolean(audio && transcript !== (language.transcript ?? ""));
  const source = audio ? language.transcript ?? "" : answer;

  async function save(text: string) {
    if (!recording) return;
    const result = await saveCheckpointTranscript(id, itemId, recording, language.transcript ?? "", text);
    if (result.error) { setError(result.error); return; }
    if (result.language) {
      setLanguage(result.language);
      setTranscript(result.language.transcript ?? "");
    }
  }

  function run(kind: "speech" | "save" | "review") {
    setOperation(kind);
    setError("");
    start(async () => {
      try {
        if (kind === "speech" && audio) {
          const file = await fetch(audio);
          if (!file.ok) throw new Error();
          const recognized = await transcribePlacement(await file.blob());
          if (!recognized.text.trim()) throw new Error();
          await save(recognized.text);
        } else if (kind === "save") await save(transcript);
        else {
          const result = await reviewCheckpointLanguage(id, itemId);
          if (result.error) setError(result.error);
          else if (result.language) setLanguage(result.language);
        }
      } catch {
        setError(kind === "speech"
          ? ru ? "Не удалось расшифровать запись. Прослушайте её и при необходимости внесите текст вручную." : "Transcription failed. Play the recording and enter the text manually if needed."
          : ru ? "Не удалось выполнить действие. Попробуйте ещё раз." : "This action failed. Try again.");
      } finally {
        setOperation(undefined);
      }
    });
  }

  return <section className="flex flex-col gap-3 min-w-0" aria-label={ru ? "Языковой разбор" : "Language feedback"}>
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
    <button type="button" className="btn secondary sm self-start" disabled={pending || dirty || !source.trim()} onClick={() => run("review")}>
      {operation === "review" ? ru ? "Проверяем…" : "Checking…" : ru ? "Проверить с ИИ" : "Check with AI"}
    </button>
    {error && <p className="alert m-0" role="alert">{error}</p>}
    {!dirty && language.draft && <div className="flex flex-col gap-2">
      <p className="small muted m-0">{ru ? "Черновик ИИ · грамматика, лексика и регистр" : "AI draft · grammar, vocabulary and register"}</p>
      {language.draft.length ? <AnnotatedResponse key={source} text={source} edits={language.draft} /> :
        <p className="small m-0">{ru ? "ИИ не предложил языковых правок." : "AI suggested no language changes."}</p>}
    </div>}
  </section>;
}
