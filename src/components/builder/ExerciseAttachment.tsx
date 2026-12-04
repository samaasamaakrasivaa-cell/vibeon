"use client";
import { useEffect, useRef, useState } from "react";
import { draftAttachedExercise } from "@/lib/ai/actions";
import { useT } from "@/lib/i18n/client";
import { TYPES, type TaskOptions } from "@/lib/tasks/catalog";
import { EXERCISE_FILE_LIMIT, EXERCISE_TEXT_LIMIT, type ExerciseDraft } from "@/lib/tasks/exercise-attachment";
import { parseImport } from "@/lib/tasks/import-json";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";

export type AttachedExercise = ExerciseDraft & { options?: TaskOptions };
const ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.json,application/pdf,image/png,image/jpeg,image/webp";

export function ExerciseAttachment({ lessonId, onClose, onPick }: {
  lessonId: string; onClose: () => void; onPick: (draft: AttachedExercise) => void;
}) {
  const { t, lang } = useT();
  const chooser = useRef<HTMLInputElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const close = () => { lifetime.current?.abort(); onClose(); };
  const [file, setFile] = useState<File | null>(null);
  const [page, setPage] = useState("1");
  const [text, setText] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [drafts, setDrafts] = useState<AttachedExercise[]>([]);
  const [picked, setPicked] = useState(0);
  const [busy, setBusy] = useState<"read" | "analyse" | null>(null);
  const [error, setError] = useState("");
  const isPdf = (input: File | null) => !!input && (input.type === "application/pdf" || /\.pdf$/i.test(input.name));

  const read = async (input: File, number = "1") => {
    setError(""); setDrafts([]); setPicked(0); setUncertain(false);
    if (input.size > EXERCISE_FILE_LIMIT) { setError(t("ai.err.size")); return; }
    setBusy("read");
    if (/\.json$/i.test(input.name)) {
      try {
        const plan = parseImport(await input.text());
        const options = plan?.units.flatMap((unit) => unit.lessons.flatMap((lesson) => lesson.tasks)) ?? [];
        if (!options.length) { setError(t("ai.jsonBad")); return; }
        setDrafts(options.map(({ type, title, content, teacherOnly, options }) => ({
          type, title, content, options: { ...options, ...(teacherOnly ? { teacherOnly: true } : {}) },
          answers: TYPES[type].checkable ? "source" : "none",
        })));
      } catch { setError(t("ai.jsonBad")); }
      finally { setBusy(null); }
      return;
    }
    try {
      const body = new FormData();
      body.set("file", input);
      body.set("page", isPdf(input) ? number : "1");
      const response = await fetch("/api/ai/exercise-extract", { method: "POST", body, signal: lifetime.current?.signal });
      const result = await response.json().catch(() => null);
      if (!response.ok || typeof result?.text !== "string") {
        const code = result?.error;
        const messages = {
          type: t("ai.exerciseType"), exerciseRead: t("ai.exerciseRead"), exerciseBusy: t("ai.exerciseBusy"),
          exercisePage: t("ai.exercisePage"), exerciseTextSize: t("ai.exerciseTextSize"),
        };
        setError(response.status === 413 ? t("ai.err.size") : response.status === 429 ? t("ai.exerciseBusy")
          : typeof code === "string" && Object.hasOwn(messages, code) ? messages[code as keyof typeof messages] : t("ai.exerciseRead"));
        return;
      }
      setText(result.text); setUncertain(result.uncertain === true);
    } catch { setError(t("ai.exerciseRead")); }
    finally { setBusy(null); }
  };

  const analyse = async () => {
    const signal = lifetime.current?.signal;
    setBusy("analyse"); setError("");
    try {
      const result = await draftAttachedExercise(lessonId, text);
      if (signal?.aborted) return;
      if (!result.ok) { setError(result.error); return; }
      if (result.exercises.length === 1) { onPick(result.exercises[0]); return; }
      setDrafts(result.exercises); setPicked(0);
    } catch { if (!signal?.aborted) setError(t("ai.exerciseFail")); }
    finally { if (!signal?.aborted) setBusy(null); }
  };

  return (
    <Dialog open onClose={close} title={t("bld.attach")} wide>
      {drafts.length ? (
        <>
          <p className="muted mt-0">{t("ai.exerciseChooseOne")}</p>
          <div className="pick max-h-80" role="radiogroup" aria-label={t("ai.exerciseChooseOne")}>
            {drafts.map((draft, index) => (
              <label className="drafttask" key={index}>
                <input type="radio" name="attached-exercise" checked={picked === index} onChange={() => setPicked(index)} />
                <span className="grow">
                  <span className="pill grey">{lang === "en" ? TYPES[draft.type].en : TYPES[draft.type].ru}</span>
                  <b className="block mt-1">{draft.title || "—"}</b>
                  <span className="small muted whitespace-pre-line line-clamp-3">{draft.content}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="actions">
            <button type="button" className="btn secondary" onClick={() => setDrafts([])}>{t("common.back")}</button>
            <button type="button" className="btn primary" onClick={() => onPick(drafts[picked])}>{t("ai.exerciseOpen")}</button>
          </div>
        </>
      ) : (
        <>
          <p className="muted mt-0">{t("ai.exerciseLead")}</p>
          <div className="flex items-center flex-wrap gap-2">
            <button type="button" className="btn secondary" disabled={!!busy} onClick={() => chooser.current?.click()}><Icon name="clip" />{t("ai.chooseFile")}</button>
            <input ref={chooser} type="file" hidden accept={ACCEPT} onChange={(event) => {
              const input = event.target.files?.[0];
              event.target.value = "";
              if (!input) return;
              setText(""); setFile(input); setPage("1"); void read(input);
            }} />
            {file && <span className="small break-all">{file.name}</span>}
          </div>
          {isPdf(file) && (
            <div className="flex items-end gap-2 mt-3">
              <div className="field">
                <label htmlFor="ex-page">{t("ai.exercisePdfPage")}</label>
                <input id="ex-page" className="input w-24" type="number" min={1} max={10000} step={1} value={page}
                  disabled={!!busy} onChange={(event) => setPage(event.target.value)} />
              </div>
              <button type="button" className="btn secondary" disabled={!!busy || !/^[1-9]\d{0,3}$|^10000$/.test(page)}
                onClick={() => { setText(""); if (file) void read(file, page); }}>{t("ai.exerciseReadPage")}</button>
            </div>
          )}
          <div className="field mt-3">
            <label htmlFor="ex-source">{t("ai.exerciseSource")}</label>
            <textarea id="ex-source" className="textarea min-h-44" value={text} readOnly={!!busy} maxLength={EXERCISE_TEXT_LIMIT}
              onChange={(event) => setText(event.target.value)} />
            <span className="hint">{t(uncertain ? "ai.exerciseUncertain" : "ai.exerciseReviewSource")}</span>
          </div>
          {error && <div className="alert mt-3" role="alert">{error}</div>}
          <div className="actions">
            <button type="button" className="btn secondary" onClick={close}>{t("common.cancel")}</button>
            <button type="button" className="btn primary" disabled={!text.trim() || !!busy} onClick={analyse}>
              <Icon name="spark" size="sm" />{busy === "read" ? t("ai.reading") : busy ? t("ai.splitting") : t("ai.exerciseRecognize")}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
