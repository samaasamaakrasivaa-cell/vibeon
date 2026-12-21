"use client";
import { useState } from "react";
import { Dialog } from "../Dialog";
import { meetingVersion, type MeetingAction, type SessionMeeting } from "@/lib/live/session-meeting";

export function MeetingControls({ meeting, en, early, send, changed }: {
  meeting:SessionMeeting; en:boolean; early:boolean;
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
  return <div className="flex flex-wrap justify-end items-center gap-2 px-3 pb-2 mx-auto" style={{maxWidth:1240}}>
    {error && <span role="alert" className="small">{en ? "Couldn’t confirm. Try again or refresh." : "Нет подтверждения. Повторите или обновите страницу."}</span>}
    {meeting.endedAt !== null ? <>
      <span role="status">{en ? "Session ended" : "Сессия завершена"}</span>
      <button className="btn tinted" disabled={pending} onClick={() => void act("next")}>{en ? "Start new session" : "Начать новую сессию"}</button>
    </> : <>
      {early && meeting.startedAt === null && <button className="btn secondary" disabled={pending} onClick={() => void act("start")}>
        {en ? "Start early" : "Начать раньше"}</button>}
      <button className="btn tinted" disabled={pending} aria-haspopup="dialog" onClick={() => setConfirm(meeting)}>{end}</button>
    </>}
    {confirm && <Dialog open title={en ? "End today’s session?" : "Завершить сегодняшнюю сессию?"} onClose={() => !pending && setConfirm(null)}>
      <p>{en ? "Materials and answers will be saved. You can continue the lesson later." :
        "Материалы и ответы сохранятся. Урок можно будет продолжить."}</p>
      <div className="flex gap-2 flex-wrap justify-end mt-4">
        <button className="btn secondary" disabled={pending} onClick={() => setConfirm(null)}>{en ? "Cancel" : "Отмена"}</button>
        <button className="btn primary" disabled={pending} onClick={() => void act("end", confirm)}>{end}</button>
      </div>
    </Dialog>}
  </div>;
}
