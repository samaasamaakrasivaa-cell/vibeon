"use client";
import { useState } from "react";
import styles from "./ClassRoom.module.css";
import { Dialog } from "../Dialog";
import { meetingVersion, type MeetingAction, type SessionMeeting } from "@/lib/live/session-meeting";

export function MeetingControls({ meeting, en, send, changed }: {
  meeting:SessionMeeting; en:boolean;
  send:(type:string, data:Record<string, unknown>) => Promise<{ ok:boolean; meeting?:SessionMeeting }>;
  changed:(meeting:SessionMeeting) => void;
}) {
  const [confirm, setConfirm] = useState<SessionMeeting | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const end = en ? "End session" : "Завершить сессию";
  async function act(action:MeetingAction, version = meeting) {
    if (pending) return;
    setError(false);
    setPending(true);
    const result = await send(action + "LessonSession", meetingVersion(version));
    setPending(false);
    setConfirm(null);
    if (result?.ok && result.meeting) changed(result.meeting);
    else setError(true);
  }
  const ended = meeting.endedAt !== null;
  const running = !ended && meeting.startedAt !== null;
  const action = ended ? en ? "Start new session" : "Начать новую сессию" : running ? end : en ? "Start lesson" : "Начать урок";
  const label = ended ? en ? "Lesson ended" : "Урок завершён" : running ? en ? "In progress" : "Урок идёт" : action;
  return <div className={styles.meeting}>
    <button type="button" className={styles.meetingButton} disabled={pending}
      data-state={ended ? "ended" : running ? "running" : "ready"}
      aria-label={action} title={action} aria-haspopup={running ? "dialog" : undefined}
      onClick={()=>running ? setConfirm(meeting) : void act(ended ? "next" : "start")}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        {running ? <rect x="3" y="3" width="10" height="10" rx="2" fill="currentColor"/> :
          ended ? <path d="m2 8 4 4 8-8" stroke="currentColor" fill="none" strokeWidth="2" strokeLinecap="round"/> :
          <path d="M4 3a1 1 0 0 1 1.5-.86l8 5a1 1 0 0 1 0 1.72l-8 5A1 1 0 0 1 4 13Z" fill="currentColor"/>}
      </svg>
      <span><b aria-live="polite">{label}</b>
        {(ended || running) && <small>{ended ? en ? "Start again" : "Начать снова" : en ? "End session" : "Завершить сессию"}</small>}
      </span>
    </button>
    {error && <span role="alert" className="small">{en ? "Couldn’t confirm. Try again or refresh." : "Нет подтверждения. Повторите или обновите страницу."}</span>}
    {confirm && <Dialog open locked={pending} title={en ? "End today’s session?" : "Завершить сегодняшнюю сессию?"} onClose={() => !pending && setConfirm(null)}>
      <p>{en ? "Materials and answers will be saved. You can continue the lesson later." :
        "Материалы и ответы сохранятся. Урок можно будет продолжить."}</p>
      <div className="flex gap-2 flex-wrap justify-end mt-4">
        <button className="btn secondary" disabled={pending} onClick={() => setConfirm(null)}>{en ? "Cancel" : "Отмена"}</button>
        <button className="btn primary" disabled={pending} onClick={() => void act("end", confirm)}>{end}</button>
      </div>
    </Dialog>}
  </div>;
}
