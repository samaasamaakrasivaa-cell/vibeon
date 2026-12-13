"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateCheckpointAttempt } from "@/lib/checkpoints/actions";
import { maxCheckpointCardTime, type CheckpointTimes } from "@/lib/checkpoints/report";
import type { Answers } from "@/lib/checkpoints/definition";
import { Icon } from "@/components/Icon";
import { useT } from "@/lib/i18n/client";
import { CheckpointStep, type StudentCard } from "./CheckpointExercise";

export function CheckpointRunner({ id, cards, initial, initialIndex, initiallyStarted, initialTimes }: {
  id: string; cards: StudentCard[]; initial: Answers; initialIndex: number; initiallyStarted: boolean; initialTimes?: CheckpointTimes;
}) {
  const router = useRouter();
  const { t } = useT();
  const [index, setIndex] = useState(initialIndex);
  const [answers, setAnswers] = useState(initial);
  const [started, setStarted] = useState(initiallyStarted);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const [voiceBusy, setVoiceBusy] = useState(false);
  const card = cards[index];
  const times = useRef<CheckpointTimes>({ ...initialTimes });
  const activeSince = useRef<number | null>(null);
  const cardId = card?.id;
  useEffect(() => {
    if (!started || pending || !cardId) return;
    function update() {
      const now = performance.now();
      if (activeSince.current !== null) {
        times.current[cardId!] = Math.min(maxCheckpointCardTime, (times.current[cardId!] ?? 0) + now - activeSince.current);
      }
      activeSince.current = document.visibilityState === "visible" && document.hasFocus() ? now : null;
    }
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      update();
      activeSince.current = null;
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, [started, pending, cardId]);
  const last = index === cards.length - 1;
  const save = (next: number, mode: "save" | "submit" = "save", exit = false) => start(async () => {
    setError("");
    try {
      const current = card.type === "record" ? {} :
        Object.fromEntries(card.items.flatMap(item => answers[item.id] ? [[item.id, answers[item.id]]] : []));
      const elapsed = activeSince.current === null ? 0 : performance.now() - activeSince.current;
      const timingMs = started ? Math.min(maxCheckpointCardTime, Math.round((times.current[card.id] ?? 0) + elapsed)) : undefined;
      const response = await updateCheckpointAttempt(id, index, current, mode, next, timingMs);
      if (response.error) return setError(response.error);
      if (exit) router.push("/student/tests");
      else if (mode === "submit") router.refresh();
      else { setIndex(next); setStarted(true); }
    } catch { setError(t("st.checkpointSaveError")); }
  });
  const instructions = [
    { icon: "pencil", title: "st.checkpointSkipTitle", body: "st.checkpointSkipHelp" },
    { icon: "eye", title: "st.checkpointRuleTitle", body: "st.checkpointRuleHelp" },
    { icon: "clock", title: "st.checkpointPauseTitle", body: "st.checkpointPauseHelp" },
    { icon: "check", title: "st.checkpointSubmit", body: "st.checkpointSubmitHelp" },
  ] as const;
  const hasRules = cards.some(item => item.help?.trim() && !item.graded);
  if (!started) return <section className="card checkpoint-intro" aria-labelledby="checkpoint-intro-title">
    <header className="checkpoint-intro-heading">
      <span className="checkpoint-intro-icon"><Icon name="target" /></span>
      <div className="min-w-0">
        <h2 id="checkpoint-intro-title" className="m-0">{t("st.checkpointBefore")}</h2>
        <p className="muted mt-2 mb-0">{t("st.checkpointPurpose")}</p>
      </div>
    </header>
    <ul className="checkpoint-intro-list">
      {instructions.filter(instruction => instruction.icon !== "eye" || hasRules).map(instruction => <li key={instruction.title}>
        <Icon name={instruction.icon} size="sm" />
        <div className="min-w-0">
          <strong>{t(instruction.title)}</strong>
          <p className="muted mt-1 mb-0">{t(instruction.body)}</p>
        </div>
      </li>)}
    </ul>
    <button type="button" className="btn primary checkpoint-intro-start" disabled={pending || !card}
      onClick={() => save(index)}>{t("st.checkpointStart")}</button>
    {error && <p className="alert" role="alert">{error}</p>}
  </section>;
  if (!card) return null;
  return <div className="flex min-w-0 flex-col gap-4">
    <CheckpointStep card={card} last={last} answers={answers} pending={pending} checkpointId={id} onRecordingBusy={setVoiceBusy}
      onChange={(key, value) => setAnswers(current => ({ ...current, [key]: value }))} />
    {error && <p className="alert" role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2 sm:gap-3">
      {index > 0 && <button className="btn secondary" disabled={pending || voiceBusy} onClick={() => save(index - 1)}>{t("common.back")}</button>}
      <button className="btn plain" disabled={pending || voiceBusy} onClick={() => save(index, "save", true)}>{t("st.checkpointSaveExit")}</button>
      {last ? <button className="btn primary" disabled={pending || voiceBusy} onClick={() => {
        if (window.confirm(t("st.checkpointConfirm"))) save(index, "submit");
      }}>{t("st.checkpointSubmit")}</button> : <button className="btn primary" disabled={pending || voiceBusy} onClick={() => save(index + 1)}>{t("st.checkpointNext")}</button>}
    </div>
  </div>;
}
