"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { checkpointRecordingSeconds, checkpointRecordingUrl } from "@/lib/checkpoints/recordings";
import { useT } from "@/lib/i18n/client";

export function CheckpointVoice({ checkpointId, item, recording, onChange, onBusy, revisionId, onLocal }: {
  onLocal?: (blob?: Blob) => void;
  checkpointId?: string; revisionId?: string; item: string; recording?: string;
  onChange: (recording?: string) => void; onBusy?: (busy: boolean) => void;
}) {
  const { lang } = useT();
  const ru = lang === "ru";
  const active = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(true);
  const [recordingNow, setRecordingNow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Blob>();
  const [error, setError] = useState("");

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      const recorder = active.current;
      if (recorder?.state === "recording") recorder.stop();
      recorder?.stream.getTracks().forEach(track => track.stop());
    };
  }, []);

  useEffect(() => {
    onBusy?.(recordingNow || saving || !!draft);
    return () => onBusy?.(false);
  }, [recordingNow, saving, draft, onBusy]);

  async function save(blob?: Blob) {
    if (onLocal) {
      onLocal(blob);
      setDraft(undefined);
      setError("");
      return;
    }
    if (!checkpointId) return;
    setSaving(true);
    setError("");
    try {
      const body = blob ? new FormData() : undefined;
      if (body && blob) body.append("file", blob, "answer");
      const response = await fetch(checkpointRecordingUrl(checkpointId, item, recording ?? "") + (revisionId ? "&revision=" + revisionId : ""), {
        method: blob ? "POST" : "DELETE", body,
      });
      if (!response.ok) throw new Error(String(response.status));
      const result = await response.json() as { recording?: string | null };
      setDraft(undefined);
      onChange(result.recording ?? undefined);
    } catch (failure) {
      setError((failure as Error).message === "409"
        ? (ru ? "Срез открыт в другой вкладке или уже отправлен. Обнови страницу." : "This checkpoint is open in another tab or has already been submitted. Reload the page.")
        : (ru ? "Не удалось сохранить запись. Попробуй ещё раз." : "Your recording could not be saved. Try again."));
    } finally {
      setSaving(false);
    }
  }

  async function start() {
    setError("");
    setSaving(true);
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) return;
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      active.current = rec;
      rec.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      rec.onerror = () => {
        clearTimeout(timer.current);
        rec.stream.getTracks().forEach(track => track.stop());
        if (mounted.current) {
          setRecordingNow(false);
          setError(ru ? "Запись прервалась. Попробуй ещё раз." : "Recording was interrupted. Try again.");
        }
      };
      rec.onstop = () => {
        clearTimeout(timer.current);
        rec.stream.getTracks().forEach(track => track.stop());
        active.current = null;
        if (!mounted.current) return;
        const blob = new Blob(chunks, { type: rec.mimeType || chunks[0]?.type });
        setRecordingNow(false);
        if (blob.size) {
          setDraft(blob);
          void save(blob);
        } else setError(ru ? "Запись получилась пустой. Попробуй ещё раз." : "The recording was empty. Try again.");
      };
      rec.start();
      setRecordingNow(true);
      timer.current = setTimeout(() => { if (rec.state === "recording") rec.stop(); }, checkpointRecordingSeconds * 1000);
    } catch {
      stream?.getTracks().forEach(track => track.stop());
      setError(ru ? "Не удалось включить микрофон. Проверь разрешение в браузере." : "Microphone unavailable. Check your browser permissions.");
    } finally {
      if (!mounted.current) stream?.getTracks().forEach(track => track.stop());
      else setSaving(false);
    }
  }

  return <div className="flex flex-col gap-2">
    {checkpointId && recording && <audio key={recording} controls preload="metadata"
      className="w-full" src={onLocal ? recording : checkpointRecordingUrl(checkpointId, item, recording)} />}
    <div className="flex flex-wrap gap-2">
      {recordingNow ? <button type="button" className="btn primary" onClick={() => {
        const rec = active.current;
        if (rec?.state === "recording") rec.stop();
      }}>{ru ? "Остановить запись" : "Stop recording"}</button> :
        <button type="button" className="btn primary" disabled={!checkpointId || saving || !!draft} onClick={() => void start()}>
          <Icon name="mic" size="sm" />
          {recording ? (ru ? "Перезаписать" : "Record again") : (ru ? "Записать ответ" : "Record your answer")}
        </button>}
      {recording && !recordingNow && !draft && <button type="button" className="btn secondary" disabled={saving} onClick={() => void save()}>
        {ru ? "Убрать запись" : "Remove recording"}
      </button>}
      {draft && !saving && <>
        <button type="button" className="btn primary" onClick={() => void save(draft)}>{ru ? "Повторить загрузку" : "Retry upload"}</button>
        <button type="button" className="btn secondary" onClick={() => { setDraft(undefined); setError(""); }}>
          {ru ? "Отбросить черновик" : "Discard draft"}
        </button>
      </>}
    </div>
    {error && <p className="alert m-0" role="alert">{error}</p>}
    {saving && <p className="small muted m-0" role="status">{ru ? "Подождите…" : "Please wait…"}</p>}
    {checkpointId && recordingNow && <p className="small muted m-0" role="status">{ru ? "Идёт запись" : "Recording"}</p>}
    {checkpointId && !recording && !saving && !recordingNow && !draft && !error &&
      <p className="small muted m-0">{ru ? "До 5 минут. Запись можно переслушать перед отправкой." : "Up to 5 minutes. You can play the recording before submitting."}</p>}
    {!checkpointId && <p className="small muted m-0">{ru ? "Запись включится при прохождении среза." : "Recording is available during the checkpoint."}</p>}
  </div>;
}
