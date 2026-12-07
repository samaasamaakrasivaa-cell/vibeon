"use client";

import { useContext, useState } from "react";
import { Icon } from "../Icon";
import { HomeworkDiscussionContext, HomeworkThread } from "./HomeworkThread";

export function HomeworkArrowReview({ taskId, row, answer, matched, approved, legacy, oldCorrection, onAccept }: {
  taskId: string; row: string; answer: string; matched: boolean; approved: boolean; legacy?: string; oldCorrection?: string; onAccept: () => void;
}) {
  const discussion = useContext(HomeworkDiscussionContext);
  const [openCorrection, setOpenCorrection] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!discussion) return null;
  const manual = discussion.role === "teacher" && !!answer.trim() && !matched && !approved;
  const endpoint = `/api/homework/${discussion.lessonId}/discussion`;
  async function accept() {
    setBusy(true);
    setError(false);
    try {
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "accept", taskId, row, answer }) });
      if (!result.ok) throw new Error();
      onAccept();
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <div>
    {oldCorrection && <div className="hw-inline-feedback mt-2"><b className="small">Исправление преподавателя</b><p className="whitespace-pre-wrap">{oldCorrection}</p></div>}
    {manual && <div className="mt-2 flex flex-wrap gap-2">
      <button className="btn tinted sm" type="button" onClick={() => setOpenCorrection((value) => value + 1)}>
        <Icon name="pencil" size="sm" />Исправить
      </button>
      <button className="btn secondary sm" type="button" disabled={busy} onClick={() => void accept()}>
        <Icon name="check" size="sm" />Отметить как верный
      </button>
    </div>}
    {approved && !matched && <span className="pill green mt-2">Преподаватель засчитал ответ</span>}
    {error && <p className="alert" role="alert">Ответ изменился или отметка не сохранилась. Откройте актуальный ответ и повторите.</p>}
    <HomeworkThread taskId={taskId} row={row} answered={!!answer.trim()} legacy={legacy} openRequest={openCorrection} correctionLabel />
  </div>;
}
