"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { draftAttachedExercise } from "@/lib/ai/actions";
import { useT } from "@/lib/i18n/client";
import { TYPES } from "@/lib/tasks/catalog";
import { EXERCISE_FILE_LIMIT, EXERCISE_TEXT_LIMIT, parseAttachedJson, type AttachedExercise } from "@/lib/tasks/exercise-attachment";
import type { R } from "@/lib/teacher/courses";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { JsonImportInstructions } from "../ai/JsonImportInstructions";

const SOURCE_FILES = ".pdf,.png,.jpg,.jpeg,.webp,.docx,.txt,application/pdf,image/png,image/jpeg,image/webp";

export function ExerciseAttachment({ lessonId, onClose, onPick, format, onInsert }: {
  lessonId: string; onClose: () => void; onPick: (draft: AttachedExercise) => void;
  format?: "json" | "source"; onInsert?: (draft: AttachedExercise) => Promise<R>;
}) {
  const { t, lang } = useT();
  const chooser = useRef<HTMLInputElement>(null);
  const lifetime = useRef<AbortController | null>(null);
  const jsonOperation = useRef<"read" | "save" | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const close = () => {
    if (jsonOperation.current === "save") return;
    lifetime.current?.abort();
    onClose();
  };
  const [files, setFiles] = useState<File[]>([]);
  const file = files[0] ?? null;
  const [pageCount, setPageCount] = useState("2");
  const [reading, setReading] = useState<{ page: number; pagesRead: number; totalPages?: number } | null>(null);
  const [page, setPage] = useState("1");
  const [text, setText] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [drafts, setDrafts] = useState<AttachedExercise[]>([]);
  const [picked, setPicked] = useState(0);
  const [busy, setBusy] = useState<"read" | "analyse" | "save" | null>(null);
  const [error, setError] = useState("");
  const [skipped, setSkipped] = useState(0);
  const isPdf = (input: File | null) => !!input && (input.type === "application/pdf" || /\.pdf$/i.test(input.name));

  const readJson = async (input: File) => {
    const signal = lifetime.current?.signal;
    jsonOperation.current = "read";
    setBusy("read");
    try {
      const imported = parseAttachedJson(await input.text());
      if (signal?.aborted) return;
      if (!imported?.drafts.length) { setError(t("ai.jsonBad")); return; }
      if (!imported.draft || !onInsert) {
        setSkipped(imported.skipped);
        if (format === "json" && imported.drafts.length === 1 && !imported.skipped) onPick(imported.drafts[0]);
        else setDrafts(imported.drafts);
        return;
      }
      jsonOperation.current = "save";
      setBusy("save");
      const result = await onInsert(imported.draft);
      if (signal?.aborted) return;
      if (result.ok) onClose();
      else setError(result.error);
    } catch {
      if (!signal?.aborted) setError(t(jsonOperation.current === "save" ? "bld.jsonSaveFailed" : "ai.jsonBad"));
    } finally {
      jsonOperation.current = null;
      if (!signal?.aborted) setBusy(null);
    }
  };

  const read = async (inputs: File[], number = "1", count = "2") => {
    const input = inputs[0];
    if (!input || jsonOperation.current) return;
    setError(""); setDrafts([]); setPicked(0); setUncertain(false); setSkipped(0);
    if (inputs.reduce((total, file) => total + file.size, 0) > EXERCISE_FILE_LIMIT) { setError(t("ai.err.size")); return; }
    const json = /\.json$/i.test(input.name);
    if (format === "json" && (!json || inputs.length !== 1)) { setError(t("bld.jsonFileType")); return; }
    if (format === "source" && inputs.some((item) => /\.json$/i.test(item.name))) {
      setError(t("bld.jsonUseImport"));
      return;
    }
    if (inputs.length > 2 || (inputs.length === 2 && inputs.some((item) => !/\.(?:png|jpe?g|webp)$/iu.test(item.name)))) {
      setError(t("ai.exerciseTwoFiles"));
      return;
    }
    if (json) { await readJson(input); return; }
    setBusy("read");
    try {
      const body = new FormData();
      for (const file of inputs) body.append("file", file);
      body.set("page", isPdf(input) ? number : "1");
      body.set("count", isPdf(input) ? count : "1");
      const response = await fetch("/api/ai/exercise-extract", { method: "POST", body, signal: lifetime.current?.signal });
      const result = await response.json().catch(() => null);
      if (!response.ok || typeof result?.text !== "string") {
        const code = result?.error;
        const messages = {
          type: t("ai.exerciseType"), exerciseRead: t("ai.exerciseRead"), exerciseBusy: t("ai.exerciseBusy"),
          exercisePage: t("ai.exercisePage"), exercisePreviewSize: t("ai.exercisePreviewSize"),
        };
        setError(response.status === 413 ? t("ai.err.size") : response.status === 429 ? t("ai.exerciseBusy")
          : typeof code === "string" && Object.hasOwn(messages, code) ? messages[code as keyof typeof messages] : t("ai.exerciseRead"));
        return;
      }
      setText(result.text); setUncertain(result.uncertain === true);
      setReading({ page: isPdf(input) ? Number(number) : 1, pagesRead: result.pagesRead ?? 1, totalPages: result.totalPages });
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
    <Dialog open onClose={close} locked={busy === "save"} title={t(format === "json" ? "bld.importExerciseJson" : format === "source" ? "bld.attachSource" : "bld.attach")} wide>
      {drafts.length ? (
        <>
          <p className="muted mt-0">{t("ai.exerciseChooseOne")}</p>
          {skipped > 0 && <p className="small text-bad" role="status">{t("bld.jsonSkipped", { count: skipped })}</p>}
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
          <p className="muted mt-0">{t(format === "json" ? "bld.jsonLead" : "ai.exerciseLead")}</p>
          {format === "json" && <JsonImportInstructions scope="exercise" />}
          <div className="flex items-center flex-wrap gap-2">
            <button type="button" className="btn secondary" disabled={!!busy} onClick={() => chooser.current?.click()}><Icon name="clip" />{t(format === "json" ? "bld.jsonChooseFile" : "ai.chooseFile")}</button>
            <input ref={chooser} type="file" hidden disabled={!!busy} multiple={format !== "json"}
              accept={format === "json" ? ".json,application/json" : format === "source" ? SOURCE_FILES : SOURCE_FILES + ",.json"}
              onChange={(event) => {
                const selected = Array.from(event.target.files ?? []);
                event.target.value = "";
                if (!selected.length) return;
                setText(""); setFiles(selected); setReading(null); setPage("1"); setPageCount("2"); void read(selected);
              }} />
            {file && <span className="small break-all">{files.map((item) => item.name).join(" · ")}</span>}
          </div>
          {format === "json" ? (
            <>
              {busy && <p className="small muted" role="status">{t(busy === "save" ? "common.saving" : "ai.reading")}</p>}
              {error && <div className="alert mt-3" role="alert">{error}</div>}
            </>
          ) : <>
            {isPdf(file) && (
              <div className="flex items-end gap-2 mt-3">
                <div className="field">
                  <label htmlFor="ex-page">{t("ai.exercisePdfPage")}</label>
                  <input id="ex-page" className="input w-24" type="number" min={1} max={10000} step={1} value={page}
                    disabled={!!busy} onChange={(event) => setPage(event.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="ex-page-count">{t("ai.exercisePageCount")}</label>
                  <select id="ex-page-count" className="select" value={pageCount} disabled={!!busy} onChange={(event) => setPageCount(event.target.value)}>
                    <option value="1">1</option><option value="2">2</option>
                  </select>
                </div>
                <button type="button" className="btn secondary" disabled={!!busy || !/^[1-9]\d{0,3}$|^10000$/.test(page)}
                  onClick={() => void read(files, page, pageCount)}>{t("ai.exerciseReadPage")}</button>
              </div>
            )}
            {reading && (reading.totalPages || reading.pagesRead === 2) && (
              <p className="small muted" role="status">{reading.totalPages
                ? t("ai.exerciseReadRange", { start: reading.page, end: reading.page + reading.pagesRead - 1, total: reading.totalPages })
                : t("ai.exerciseReadTwo")}</p>
            )}
            <div className="field mt-3">
              <label htmlFor="ex-source">{t("ai.exerciseSource")}</label>
              <textarea id="ex-source" className="textarea min-h-44" value={text} readOnly={!!busy}
                onChange={(event) => setText(event.target.value)} />
              <span className="hint">{t(uncertain ? "ai.exerciseUncertain" : "ai.exerciseReviewSource")}</span>
            </div>
            {(error || text.length > EXERCISE_TEXT_LIMIT) && (
              <div className="alert mt-3" role="alert">{text.length > EXERCISE_TEXT_LIMIT ? t("ai.exerciseTextSize") : error}</div>
            )}
            <div className="actions">
              <button type="button" className="btn secondary" onClick={close}>{t("common.cancel")}</button>
              <button type="button" className="btn primary" disabled={!text.trim() || !!busy || text.length > EXERCISE_TEXT_LIMIT} onClick={analyse}>
                <Icon name="spark" size="sm" />{busy === "read" ? t("ai.reading") : busy ? t("ai.splitting") : t("ai.exerciseRecognize")}
              </button>
            </div>
          </>}
        </>
      )}
    </Dialog>
  );
}
