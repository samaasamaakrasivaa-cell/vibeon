"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { Icon } from "../Icon";

export function HomeworkReminder({ lessonId, taskId }: { lessonId: string; taskId: string }) {
  const { t } = useT();
  const [state, setState] = useState<"idle" | "pending" | "sent" | "recent" | "finished" | "error">("idle");

  async function send() {
    setState("pending");
    try {
      const response = await fetch(`/api/homework/${encodeURIComponent(lessonId)}/reminder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId }),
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

  return <div className="mt-3 flex flex-wrap items-center gap-2">
    {state === "idle" || state === "pending" || state === "error"
      ? <button type="button" className="btn tinted sm" disabled={state === "pending"} onClick={() => void send()}>
        <Icon name="bell" size="sm" />{t("cls.hwRemind")}
      </button>
      : <span className="small muted" role="status">{t(state === "sent" ? "cls.hwReminderSent" : state === "recent" ? "cls.hwReminderRecent" : "cls.hwReminderFinished")}</span>}
    {state === "error" && <span className="small text-bad" role="alert">{t("cls.hwReminderError")}</span>}
  </div>;
}
