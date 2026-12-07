"use client";

import { useState } from "react";
import type { WritingView } from "@/lib/homework-writing-server";
import { Icon } from "../Icon";

export function FinishHomeworkReview({ lessonId, batchId, flush }: { lessonId: string; batchId: string; flush: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState("");
  const endpoint = `/api/homework/${lessonId}`;

  async function finish() {
    setBusy(true);
    setMessage("");
    try {
      await flush();
      const response = await fetch(`${endpoint}?batch=${encodeURIComponent(batchId)}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const { version, answerKey }: WritingView = await response.json();
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "finish", batchId, version, answerKey }) });
      if (result.status === 422) {
        setMessage("В работе ещё есть незаполненные упражнения или задания на доработке.");
        return;
      }
      if (!result.ok) throw new Error();
      setConfirm(false);
      setMessage("Проверка завершена. Ученик увидит уведомление на дашборде.");
    } catch { setMessage("Не удалось завершить проверку. Повторите попытку."); }
    finally { setBusy(false); }
  }

  return <div className="mt-4 flex flex-wrap items-center gap-2">
    {confirm && <p className="small basis-full">Подтвердите, что домашнее задание проверено. Ученик получит уведомление.</p>}
    <button type="button" className="btn primary" disabled={busy} onClick={() => confirm ? void finish() : setConfirm(true)}>
      <Icon name="check" size="sm" />{confirm ? "Подтвердить проверку" : "Завершить проверку"}
    </button>
    {confirm && <button type="button" className="btn plain" disabled={busy} onClick={() => setConfirm(false)}>Отмена</button>}
    {message && <span className="small muted basis-full" role="status">{message}</span>}
  </div>;
}
