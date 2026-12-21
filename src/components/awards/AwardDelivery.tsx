"use client";
import { useEffect, useRef, useState } from "react";
import { canNotifyAwardInTelegram, type giveAward } from "@/lib/awards/actions";
import { useT } from "@/lib/i18n/client";
import styles from "./AwardDelivery.module.css";

export function awardMessage(result: Extract<Awaited<ReturnType<typeof giveAward>>, { ok: true }>) {
  if (!("replayed" in result) || result.replayed) return "aw.already";
  if (!result.inApp) return "aw.saved";
  return result.telegramQueued ? "aw.queued" : "aw.internal";
}

export function useAwardDelivery(studentId: string | null) {
  const operation = useRef<string | null>(null);
  const [availableFor, setAvailable] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  useEffect(() => {
    let current = true;
    setAvailable(null);
    setRequested(false);
    operation.current = null;
    if (studentId) {
      canNotifyAwardInTelegram(studentId).then(allowed => {
        if (current && allowed) setAvailable(studentId);
      }).catch(() => {}); // Availability is optional. On failure keep the internal path.
    }
    return () => { current = false; };
  }, [studentId]);
  const available = !!studentId && studentId === availableFor;
  return {
    reset: () => setRequested(false),
    // Keep the confirmation id if the response is lost. A new dialog starts a new operation.
    confirm: () => ({ telegramRequested: available && requested, operationId: operation.current ??= crypto.randomUUID() }),
    control: { available, requested, setRequested },
  };
}

export function AwardDelivery({ available, requested, setRequested }: ReturnType<typeof useAwardDelivery>["control"]) {
  const { t } = useT();
  if (!available) return <p className="small muted m-0">{t("aw.tgOff")}</p>;
  return (
    <label className={`setting ${styles.delivery}`}>
      <span>{t("aw.tg")}<br /><span className="small muted">{t("aw.tgNight")}</span></span>
      <span className="switch">
        <input type="checkbox" checked={requested} onChange={e => setRequested(e.target.checked)} />
        <span />
      </span>
    </label>
  );
}
