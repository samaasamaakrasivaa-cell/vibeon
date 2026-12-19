"use client";

import { useEffect, useState, useTransition } from "react";
import { transcribePlacement } from "@/components/ai/audio";
import { CheckpointAnnotations, type NoteDecision } from "./CheckpointAnnotations";
import type { NoteInput } from "@/lib/checkpoints/notes";
import { CheckpointRequirements, type ReviewChange } from "./CheckpointRequirements";
import { assessCheckpointTask, saveCheckpointRequirements, reviewCheckpointLanguage, saveCheckpointTranscript, updateCheckpointLanguageReview } from "@/lib/checkpoints/language-actions";
import { defaultGrammar, checkpointDraftRevision, type CheckpointLanguage } from "@/lib/checkpoints/language";
import type { WordTiming } from "@/lib/ai/speechkit-transcript";
import { checkpointRecordingUrl } from "@/lib/checkpoints/recordings";
import { useT } from "@/lib/i18n/client";

export function CheckpointResponseLanguage({ id, itemId, recording, answer, initial, max, publishing, onBusy, onChange, onUseScore }: {
  id: string; itemId: string; recording?: string; answer: string; initial?: CheckpointLanguage;
  publishing: boolean; onBusy: (itemId: string, value: boolean) => void; onChange: (value: CheckpointLanguage) => void;
  max: string; onUseScore: (max: number, score: number) => void;
}) {
  const { lang } = useT();
  const ru = lang === "ru";
  const language = initial ?? {};
  const version = language.version ?? "";
  const [editing, setEditing] = useState(false);
  const [editor, setEditor] = useState<Pick<NoteInput, "index" | "start" | "end" | "original">>();
  function setLanguage(next: CheckpointLanguage) {
    setEditing(false);
    setEditor(undefined);
    onChange(next);
  }
  const [transcript, setTranscript] = useState(initial?.transcript ?? "");
  const [error, setError] = useState("");
  const [taskError, setTaskError] = useState("");
  const [operation, setOperation] = useState<"speech" | "save" | "review" | "confirm" | "decision" | "task" | "requirements">();
  const [running, start] = useTransition();
  const pending = publishing || running;
  const locked = pending || editing || !!editor;
  const audio = recording && checkpointRecordingUrl(id, itemId, recording);
  const dirty = Boolean(audio && transcript !== (language.transcript ?? ""));
  const source = audio ? language.transcript ?? "" : answer;
  const draft = language.draft;
  const task = language.confirmed ? language.taskReview : undefined;
  const busy = editing || running || dirty || !!editor;
  useEffect(() => { onBusy(itemId, busy); }, [busy, itemId, onBusy]);
  const text = (russian: string, english: string) => ru ? russian : english;

  async function save(text: string, timings?: WordTiming[]) {
    if (!recording) return;
    const result = await saveCheckpointTranscript(id, itemId, recording, language.transcript ?? "", text, version, timings);
    if (result.error) { setError(result.error); return; }
    if (result.language) {
      setLanguage(result.language);
      setTranscript(result.language.transcript ?? "");
    }
  }

  function run(kind: NonNullable<typeof operation>, decision?: "reopen" | NoteDecision, change?: ReviewChange) {
    if ((kind === "speech" || kind === "save") && draft?.length) {
      if (!window.confirm(text("При смене текста сбросятся все пометки и разбор требований. Продолжить?", "Changing the text clears all annotations and task feedback. Continue?"))) return;
    } else if ((kind === "review" || kind === "speech" || kind === "save") && language.taskReview &&
      !window.confirm(text("Заново проверить язык и сбросить разбор требований? Опубликованные баллы сохранятся.", "Reset the requirements review? Published grades are preserved."))) return;
    if (kind === "task" && task && !window.confirm(text("Заменить текущий разбор требований и настройки грамматики новым?", "Replace current requirements and grammar settings?"))) return;
    setOperation(kind);
    setError("");
    setTaskError("");
    const showError = kind === "task" || kind === "requirements" ? setTaskError : setError;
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
          const result = kind === "review" ? await reviewCheckpointLanguage(id, itemId, source, version)
            : change ? await saveCheckpointRequirements(id, itemId, source, version, change.task, change.policy)
            : kind === "task" ? await assessCheckpointTask(id, itemId, source, version, max.trim() ? Number(max) : undefined)
            : await updateCheckpointLanguageReview(id, itemId, source, checkpointDraftRevision(draft ?? []), version, decision);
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
        <button type="button" className="btn secondary sm" disabled={locked || dirty} onClick={() => run("speech")}>
          {operation === "speech" ? ru ? "Распознаём речь…" : "Transcribing…" :
            language.transcript ? ru ? "Расшифровать заново" : "Transcribe again" : ru ? "Расшифровать запись" : "Transcribe recording"}
        </button>
      </div>
      <label className="field">{ru ? "Расшифровка" : "Transcript"}
        <textarea className="textarea" rows={3} value={transcript} maxLength={12000} disabled={locked}
          onChange={event => setTranscript(event.target.value)} />
      </label>
      {dirty && <div className="flex flex-wrap gap-2">
        <button type="button" className="btn secondary sm" disabled={locked} onClick={() => run("save")}>
          {ru ? "Сохранить расшифровку" : "Save transcript"}
        </button>
        <button type="button" className="btn plain sm" disabled={locked} onClick={() => setTranscript(language.transcript ?? "")}>
          {ru ? "Отменить правки" : "Discard changes"}
        </button>
      </div>}
    </>}
    <div className="flex flex-wrap gap-2 items-center justify-between">
      <h3 className="m-0">{text("1. Языковой разбор", "1. Language review")}</h3>
      <button type="button" className="btn secondary sm" disabled={locked || dirty || !source.trim()} onClick={() => run("review")}>
        {operation === "review" ? text("Проверяем…", "Checking…")
          : draft ? text("Проверить язык заново", "Review language again") : text("Проверить язык с ИИ", "Review language with AI")}
      </button>
    </div>
    {error && <p className="alert m-0" role="alert">{error}</p>}
    {source && !dirty && <CheckpointAnnotations key={version} source={source} speech={!!audio} draft={draft ?? []}
      disabled={locked} saving={pending} error={error} editor={editor} open={value => { setError(""); setEditor(value); }}
      onDecision={value => run("decision", value)} />}
    {!dirty && draft && <div className="flex flex-wrap items-center gap-2">
      {language.confirmed ? <><span className="pill green">{text("Языковой разбор утверждён", "Language review confirmed")}</span>
        <button type="button" className="btn plain sm" disabled={locked} onClick={() => run("decision", "reopen")}>
          {text("Отменить утверждение разбора", "Reopen language review")}
        </button></>
        : <button type="button" className="btn secondary sm" disabled={locked} onClick={() => run("confirm")}>
          {text("Утвердить языковой разбор", "Confirm language review")}
        </button>}
    </div>}
    <section className="checkpoint-task-review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0">{text("2. Выполнение задания", "2. Task fulfillment")}</h3>
        <button type="button" className="btn secondary sm whitespace-normal max-w-full" disabled={locked || dirty || !language.confirmed} onClick={() => run("task")}>
          {operation === "task" ? text("Проверяем требования…", "Reviewing requirements…")
            : task ? text("Проверить заново", "Reassess task") : text("Проверить выполнение задания", "Review task fulfillment")}
        </button>
      </div>
      {!language.confirmed && <p className="muted small m-0">{text("Сначала утвердите языковой разбор.", "Confirm the language review first.")}</p>}
      {taskError && !editing && <p className="alert m-0" role="alert">{taskError}</p>}
      {!dirty && task && <CheckpointRequirements key={version} saved={{ task, policy: language.grammar ?? defaultGrammar }}
        edits={draft ?? []} speech={Boolean(audio)} source={source} busy={pending} onDirty={setEditing} onUseScore={onUseScore}
        onSave={change => run("requirements", undefined, change)} />}
      {taskError && editing && <p className="alert m-0" role="alert">{taskError}</p>}
    </section>
  </section>;
}
