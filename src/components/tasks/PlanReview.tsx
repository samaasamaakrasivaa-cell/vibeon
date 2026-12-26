"use client";

import { createContext, useState } from "react";
import { reviewPlan } from "@/lib/ai/plan-review";
import { useT } from "@/lib/i18n/client";
import type { WritingSpan } from "@/lib/homework-writing";

export const PlanReviewCtx = createContext<string | null>(null);

export function PlanReview({
  lessonId,
  taskId,
  source,
  draft,
  edit,
}: {
  lessonId: string;
  taskId: string;
  source: string;
  draft: string;
  edit: (next: string) => void;
}) {
  const en = useT().lang === "en";
  const [notes, setNotes] = useState<WritingSpan[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function check() {
    setBusy(true);
    const result = await reviewPlan(lessonId, taskId, source).catch(() => null);
    setBusy(false);
    setFailed(!result);
    setNotes(result ?? undefined);
  }
  return (
    <div className="flex flex-col gap-2">
      <button type="button" className="btn tinted sm" disabled={busy} onClick={check}>
        {en ? "Proofread plan with AI" : "Проверить язык плана с ИИ"}
      </button>
      {failed && (
        <span role="alert">{en ? "Check unavailable. Edit manually." : "Проверка недоступна. Исправьте вручную."}</span>
      )}
      {notes?.length === 0 && (
        <span className="hint">{en ? "No pending suggestions" : "Нет оставшихся замечаний"}</span>
      )}
      {notes?.map((note, i) => {
        const quote = source.slice(note.start, note.end);
        const at = draft === source ? note.start : draft.indexOf(quote);
        const safe = at >= 0 && (draft === source || at === draft.lastIndexOf(quote));
        const dismiss = () => setNotes(notes.filter((n) => n !== note));
        return (
          <div key={i} className="small break-words">
            <p>
              {quote} → {note.replacement} · {note.note}
            </p>
            {safe && note.replacement !== undefined && (
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  edit(draft.slice(0, at) + note.replacement + draft.slice(at + quote.length));
                  dismiss();
                }}
              >
                {en ? "Apply" : "Принять"}
              </button>
            )}
            <button type="button" className="btn plain sm" onClick={dismiss}>
              {en ? "Dismiss" : "Отклонить"}
            </button>
          </div>
        );
      })}
    </div>
  );
}
