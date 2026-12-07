"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { WritingView } from "@/lib/homework-writing-server";
import { Icon } from "../Icon";
import { HomeworkThread } from "./HomeworkThread";
import { exerciseDiscussion } from "@/lib/homework-discussion";

export function ClassWritingActions({ lessonId, taskId, beforeReview, marked, comment }: {
  lessonId: string; taskId: string; beforeReview: () => Promise<void>; marked: boolean; comment?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [localMark, setLocalMark] = useState(false);
  const [message, setMessage] = useState("");
  const href = `/homework/${lessonId}?edit=${taskId}`;
  const endpoint = `/api/homework/${lessonId}`;

  async function save() {
    setBusy(true);
    setMessage("");
    try {
      await beforeReview();
      const response = await fetch(endpoint, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const view: WritingView = await response.json();
      const task = view.tasks.find(({ id }) => id === taskId);
      if (!task) throw new Error();
      const feedback = task.draft ?? task.published ?? {
        fields: Object.fromEntries(Object.entries(task.values).map(([key, value]) => [key, { text: value, spans: [] }])),
      };
      const command = { type: "save", feedback: { ...feedback, correct: true } };
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, taskId, version: view.version, answerKey: view.answerKey }) });
      if (!result.ok) throw new Error();
      setLocalMark(true);
      setMessage("Отметка сохранена в черновике проверки.");
      return true;
    } catch {
      setMessage("Изменение не сохранено. Повторите попытку.");
      return false;
    } finally { setBusy(false); }
  }

  return <div className="hw-writing-actions mt-3 flex flex-wrap items-center gap-2">
    <button className={`btn sm ${marked || localMark ? "tinted" : "secondary"}`} type="button" aria-pressed={marked || localMark}
      disabled={busy || marked || localMark} onClick={() => void save()}><Icon name="check" size="sm" />Всё верно</button>
    <Link className="btn tinted sm" href={href} prefetch={false} onNavigate={(event) => {
      event.preventDefault();
      if (!busy) void beforeReview().then(() => router.push(href));
    }}><Icon name="pencil" size="sm" />Проверить</Link>
    <HomeworkThread taskId={taskId} row={exerciseDiscussion} answered legacy={comment} label="Комментарий к упражнению" />
    {message && <span className="small muted order-1 basis-full" role="status">{message}</span>}
  </div>;
}
