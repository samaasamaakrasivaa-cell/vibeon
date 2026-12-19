"use client";

import { useContext, useRef, useState } from "react";
import { Icon } from "../Icon";
import { HomeworkDiscussionContext } from "./HomeworkThread";

export function HomeworkArrowReview({ taskId, row, answer, matched, approved, manuallyAccepted, oldCorrection, onVerdict, reference, pending }: {
  taskId: string; row: string; answer: string; matched: boolean; approved: boolean; manuallyAccepted: boolean;
  oldCorrection?: string; onVerdict: (accepted: boolean) => void; reference?: React.ReactNode; pending?: React.ReactNode;
}) {
  const discussion = useContext(HomeworkDiscussionContext);
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState<string>();
  const requestId = useRef<{ id: string; correction: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!discussion) return null;
  const teacher = discussion.role === "teacher";
  const endpoint = `/api/homework/${discussion.lessonId}/discussion`;
  const correction = saved ?? discussion.summaries[taskId]?.[row]?.correction ?? oldCorrection;
  const manual = teacher && !!answer.trim() && !matched && !approved && !correction;
  async function setVerdict(type: "accept" | "undo-accept") {
    setBusy(true);
    setError(false);
    try {
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, taskId, row, answer }) });
      if (!result.ok) throw new Error();
      setDraft(null);
      onVerdict(type === "accept");
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  async function saveCorrection() {
    const text = draft?.trim();
    if (!text || busy) return;
    if (requestId.current?.correction !== text) requestId.current = { id: crypto.randomUUID(), correction: text };
    setBusy(true);
    setError(false);
    try {
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "send", taskId, row, answer, text: "", ...requestId.current }) });
      if (!result.ok) throw new Error();
      setSaved(text);
      setDraft(null);
      requestId.current = undefined;
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <div>
    {manual && <div className="mt-2 flex flex-wrap items-center gap-2">
      <button className="btn tinted sm" type="button" aria-expanded={draft !== null} disabled={busy} onClick={() => setDraft(draft === null ? answer : null)}>
        <Icon name="pencil" size="sm" />Исправить
      </button>
      <button className="btn secondary sm" type="button" disabled={busy} onClick={() => void setVerdict("accept")}>
        <Icon name="check" size="sm" />Отметить как верный
      </button>
    </div>}
    {approved && !matched && !correction && <div className="mt-2 flex flex-wrap items-center gap-2">
      <span className="pill green">{manuallyAccepted ? "Преподаватель засчитал ответ" : "Упражнение принято"}</span>
      {teacher && manuallyAccepted && <button className="btn secondary sm" type="button" disabled={busy} onClick={() => void setVerdict("undo-accept")}>
        Отменить отметку
      </button>}
    </div>}
    {manual && draft !== null && <form className="mt-2 flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); void saveCorrection(); }}>
      <input className="input grow min-w-0" aria-label="Исправленный ответ" autoFocus value={draft} readOnly={busy}
        onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setDraft(null); }} />
      <button type="submit" className="iconbtn hw-gap-comment has-messages" title="Сохранить исправление" aria-label="Сохранить исправление" disabled={busy || !draft.trim()}>
        <Icon name="check" size="sm" />
      </button>
    </form>}
    {correction && !matched && <div className="hw-inline-feedback mt-2">
      <b className="small">{teacher ? "Исправление преподавателя" : "Учитель исправил твой вариант"}</b>
      <p className="whitespace-pre-wrap">{correction}</p>
    </div>}
    {!correction && <>{pending}{reference}</>}
    {error && <p className="alert" role="alert">Ответ изменился или отметка не сохранилась. Откройте актуальный ответ и повторите.</p>}
  </div>;
}
