"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { Icon } from "../Icon";

export function HomeworkReminder({ lessonId, taskId, batchId, compact }: {
  lessonId: string; taskId?: string; batchId?: string; compact?: boolean;
}) {
  const { t, lang } = useT();
  const [state, setState] = useState<"idle" | "pending" | "sent" | "recent" | "finished" | "error">("idle");

  async function send() {
    setState("pending");
    try {
      const response = await fetch(`/api/homework/${encodeURIComponent(lessonId)}/reminder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId, batchId, ...(!taskId && !batchId && compact ? { all: true } : {}) }),
      });
      if (response.status === 409) {
        setState("finished");
        return;
      }
      if (!response.ok) throw new Error();
      const { alreadySent } = await response.json();
      setState(alreadySent ? "recent" : "sent");
    } catch {
      setState("error");
    }
  }

  const label = compact ? (lang === "ru" ? "Напомнить" : "Remind")
    : batchId ? lang === "ru" ? "Напомнить об оставшихся" : "Remind about unfinished work" : t("cls.hwRemind");
  const hint = lang === "ru" ? "Напомнить о выполнении" : "Remind the student to finish";
  return <div className={compact ? "inline-flex flex-wrap items-center gap-2" : "mt-3 flex flex-wrap items-center gap-2"}>
    {state === "idle" || state === "pending" || state === "error"
      ? <button type="button" className="btn tinted sm" title={hint} disabled={state === "pending"} onClick={() => void send()}>
        <Icon name="bell" size="sm" />{label}
      </button>
      : <span className="small muted" role="status">{state === "sent" ? lang === "ru" ? "Напоминание добавлено в кабинет ученика" : "Reminder added to the student dashboard" : t(state === "recent" ? "cls.hwReminderRecent" : "cls.hwReminderFinished")}</span>}
    {state === "error" && <span className="small text-bad" role="alert">{t("cls.hwReminderError")}</span>}
  </div>;
}
