"use client";

import { useContext, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { Icon } from "../Icon";
import { HomeworkDiscussionContext } from "./HomeworkThread";

export function HomeworkArrowReview({ taskId, row, answer, keyText, matched, approved, manuallyAccepted, oldCorrection, onVerdict, reference, pending }: {
  taskId: string; row: string; answer: string; keyText: string; matched: boolean; approved: boolean; manuallyAccepted: boolean;
  oldCorrection?: string; onVerdict: (accepted: boolean) => void; reference?: React.ReactNode; pending?: React.ReactNode;
}) {
  const { t } = useT();
  const discussion = useContext(HomeworkDiscussionContext);
  const [mode, setMode] = useState<"fix" | "accept" | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState<{ correction: string; text: string }>();
  const [localComment, setLocalComment] = useState<string>();
  const requestId = useRef<{ id: string; correction: string; text: string } | undefined>(undefined);
  const commentRequest = useRef<{ id: string; text: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!discussion) return null;
  const teacher = discussion.role === "teacher";
  const endpoint = `/api/homework/${discussion.lessonId}/discussion`;
  const summary = discussion.summaries[taskId]?.[row];
  const correction = saved?.correction ?? summary?.correction ?? oldCorrection;
  const correctionComment = saved?.text ?? summary?.correctionComment;
  const feedback = summary?.feedback;
  const comment = (localComment ?? (manuallyAccepted && feedback?.correction ? "" : feedback?.text ?? "")).trim();
  const manual = teacher && !!answer.trim() && !matched && !approved && (!oldCorrection || !!summary?.correction);
  const counted = approved && !matched && (!correction || manuallyAccepted);
  function openFix() {
    setError(false);
    if (mode === "fix") { setMode(null); setDraft(null); return; }
    setMode("fix");
    setDraft(keyText.trim() || answer);
    setNote("");
  }
  function openAccept() {
    setError(false);
    setDraft(null);
    setMode(mode === "accept" ? null : "accept");
    setNote("");
  }
  async function setVerdict(type: "accept" | "undo-accept") {
    setBusy(true);
    setError(false);
    try {
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, taskId, row, answer }) });
      if (!result.ok) throw new Error();
      setDraft(null);
      setMode(null);
      setLocalComment(undefined);
      onVerdict(type === "accept");
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  async function saveAccept() {
    const text = note.trim();
    setBusy(true);
    setError(false);
    try {
      if (text) {
        if (commentRequest.current?.text !== text) commentRequest.current = { id: crypto.randomUUID(), text };
        const sent = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "send", taskId, row, answer, text, id: commentRequest.current.id }) });
        if (!sent.ok) throw new Error();
      }
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "accept", taskId, row, answer }) });
      if (!result.ok) throw new Error();
      commentRequest.current = undefined;
      setLocalComment(text);
      setNote("");
      setMode(null);
      onVerdict(true);
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  async function saveCorrection() {
    const correctionText = draft?.trim();
    if (!correctionText || busy) return;
    const text = note.trim();
    if (requestId.current?.correction !== correctionText || requestId.current.text !== text) {
      requestId.current = { id: crypto.randomUUID(), correction: correctionText, text };
    }
    setBusy(true);
    setError(false);
    try {
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "send", taskId, row, answer, text, id: requestId.current.id, correction: correctionText }) });
      if (!result.ok) throw new Error();
      setSaved({ correction: correctionText, text });
      onVerdict(false);
      setLocalComment(undefined);
      setDraft(null);
      setNote("");
      setMode(null);
      requestId.current = undefined;
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <div>
    {manual && <div className="mt-2 flex flex-wrap items-center gap-2">
      <button className="btn tinted sm" type="button" aria-expanded={mode === "fix"} disabled={busy} onClick={openFix}>
        <Icon name="pencil" size="sm" />{t("tk.fixAnswer")}
      </button>
      <button className="btn secondary sm" type="button" aria-expanded={mode === "accept"} disabled={busy} onClick={openAccept}>
        <Icon name="check" size="sm" />{t("tk.markCorrect")}
      </button>
    </div>}
    {manual && mode === "fix" && draft !== null && <form className="mt-2 grid gap-2" onSubmit={(event) => { event.preventDefault(); void saveCorrection(); }}>
      <p className="hint m-0">{t("tk.fixHint")}</p>
      <input className="input min-w-0" aria-label={t("tk.correctedAnswer")} autoFocus value={draft} readOnly={busy}
        onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") openFix(); }} />
      <label className="small font-semibold" htmlFor={`${taskId}-${row}-fix-note`}>{t("tk.optionalComment")}</label>
      <textarea id={`${taskId}-${row}-fix-note`} className="textarea" rows={2} value={note} readOnly={busy} onChange={(event) => setNote(event.target.value)} />
      <button type="submit" className="btn primary sm w-fit" disabled={busy || !draft.trim()}>{t("common.save")}</button>
    </form>}
    {manual && mode === "accept" && <form className="mt-2 grid gap-2" onSubmit={(event) => { event.preventDefault(); void saveAccept(); }}>
      <label className="small font-semibold" htmlFor={`${taskId}-${row}-accept-note`}>{t("tk.optionalComment")}</label>
      <textarea id={`${taskId}-${row}-accept-note`} className="textarea" rows={2} autoFocus value={note} readOnly={busy} onChange={(event) => setNote(event.target.value)} />
      <button type="submit" className="btn primary sm w-fit" disabled={busy}>{t("common.save")}</button>
    </form>}
    {counted && <div className="hw-counted mt-2">
      <p>{t("tk.countedNote")}</p>
      {comment && <><b>{t("tk.countedComment")}</b><p className="whitespace-pre-wrap">{comment}</p></>}
    </div>}
    {counted && teacher && manuallyAccepted && <div className="mt-2">
      <button className="btn secondary sm" type="button" disabled={busy} onClick={() => void setVerdict("undo-accept")}>{t("tk.undoMark")}</button>
    </div>}
    {correction && !matched && !counted && <div className="hw-inline-feedback mt-2">
      <b className="small">{teacher ? t("tk.teacherCorrection") : t("tk.yourCorrection")}</b>
      <p className="whitespace-pre-wrap">{correction}</p>
      {correctionComment && <><b className="small">{t("tk.countedComment")}</b><p className="whitespace-pre-wrap">{correctionComment}</p></>}
    </div>}
    {(!correction || counted) && <>{pending}{reference}</>}
    {error && <p className="alert" role="alert">{t("tk.markFailed")}</p>}
  </div>;
}
