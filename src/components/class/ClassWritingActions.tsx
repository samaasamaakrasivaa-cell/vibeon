"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { WritingValues } from "@/lib/homework-writing";
import type { WritingView } from "@/lib/homework-writing-server";
import { Icon } from "../Icon";
export function ClassWritingActions({ lessonId, taskId, batchId, values, beforeReview, marked, complete, unsubmitted, historyFrom }: {
  lessonId: string; taskId: string; batchId?: string; values: WritingValues; beforeReview: () => Promise<void>; marked: boolean; complete: boolean; unsubmitted?: boolean; historyFrom: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [localMark, setLocalMark] = useState(false);
  const [message, setMessage] = useState("");
  const href = `/homework/${lessonId}?${new URLSearchParams({ edit: taskId, historyFrom })}`;
  const endpoint = `/api/homework/${lessonId}` + (batchId ? `?batch=${encodeURIComponent(batchId)}` : "");

  async function save() {
    setBusy(true);
    setMessage("");
    try {
      await beforeReview();
      const response = await fetch(endpoint, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const view: WritingView = await response.json();
      const task = view.tasks.find(({ id }) => id === taskId);
      if (!task || JSON.stringify(task.values) !== JSON.stringify(values)) {
        router.refresh();
        setMessage("Ответ изменился. Проверьте новую версию.");
        return;
      }
      if (task.draft &&
          !window.confirm("Принять упражнение и показать ученику сохранённые правки из черновика?")) return;
      const command = { type: "accept", only: taskId, feedback: {}, batchId };
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, version: view.version, answerKey: view.answerKey }) });
      if (!result.ok) throw new Error();
      setLocalMark(true);
      setMessage("Упражнение принято.");
      router.refresh();
      return true;
    } catch {
      setMessage("Изменение не сохранено. Повторите попытку.");
      return false;
    } finally { setBusy(false); }
  }

  if (!complete) return <p className="mt-3 small muted">Упражнение ещё не заполнено. Ученик может продолжать работу.</p>;
  const checked = marked || localMark;
  return <div className="mt-3 flex flex-wrap items-center gap-2">
    {unsubmitted && <p className="m-0 small muted basis-full">Ученик ещё не нажал «Отправить на проверку». Ответ уже можно проверить, а отметку потом изменить.</p>}
    {!checked && <button className="btn secondary sm" type="button" disabled={busy} onClick={() => void save()}><Icon name="check" size="sm" />Всё верно</button>}
    <Link className="btn tinted sm" href={href} prefetch={false} onNavigate={(event) => {
      event.preventDefault();
      if (!busy) void beforeReview().then(() => router.push(href));
    }}><Icon name="pencil" size="sm" />{checked ? "Изменить проверку" : "Проверить"}</Link>
    {message && <span className="small muted order-1 basis-full" role="status">{message}</span>}
  </div>;
}
