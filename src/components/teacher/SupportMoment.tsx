"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import { giveAward } from "@/lib/awards/actions";
import { supportMoment } from "@/lib/teacher/moment-actions";
import type { Moment } from "@/lib/teacher/moments";
import { supportMessages, supportWeek, type SupportCard } from "@/lib/teacher/homework-support-rules";
import { Dialog } from "../Dialog";
import { StudentAvatar } from "../awards/Medal";
import styles from "./SupportMoment.module.css";

export function SupportMoment({ moment, card }: { moment: Moment; card: SupportCard }) {
  const { lang } = useT();
  const en = lang === "en";
  const router = useRouter();
  const [title, message] = supportMessages.revisionAccepted[card.lang];
  const [name, setName] = useState<string>(title);
  const [why, setWhy] = useState<string>(message);
  const [external, setExternal] = useState(false);
  const [mode, setMode] = useState<"edit" | "preview" | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(false);
  const [later, setLater] = useState(card.later);
  const { id, studentId } = moment;
  const channelName = "teacher-homework-support";
  useEffect(() => {
    let active = true;
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(channelName) : null;
    if (channel) channel.onmessage = ({ data }) => {
      if (data.id !== id) return;
      if (data.later) setLater(true);
      else { active = false; setVisible(false); }
      setMode(null);
    };
    const timer = setTimeout(() => { active = false; setVisible(false); }, Math.max(0, card.acceptedAt + supportWeek - Date.now()));
    supportMoment(studentId, id, "show").then(ok => { if (active) setVisible(ok); }).catch(() => setFailed(true));
    return () => { active = false; clearTimeout(timer); channel?.close(); };
  }, [studentId, id, card.acceptedAt]);

  async function decide(action: "later" | "hide" | "confirm") {
    setBusy(true);
    setFailed(false);
    try {
      const ok = action === "confirm"
        ? (await giveAward(studentId, { supportId: id, name, why, external: !!card.allowExternal && external })).ok
        : await supportMoment(studentId, id, action);
      if (!ok) { setFailed(true); router.refresh(); return; }
      if (action === "later") setLater(true);
      else setVisible(false);
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel(channelName);
        channel.postMessage({ id, later: action === "later" });
        channel.close();
      }
      setMode(null);
      router.refresh();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  if (!visible) return null;
  const search = new URLSearchParams({ tab: "homework", err: "0", learner: studentId, generation: String(card.generation) });
  if (card.batch) search.set("batch", card.batch);
  const href = `/class/${card.lessonId}?${search}#task-${encodeURIComponent(card.taskId)}`;
  const edit = en ? "Edit text" : "Изменить текст";
  const preview = en ? "Preview" : "Предпросмотр";
  const error = failed && <p role="alert" className="alert">{en ? "Refresh and check this suggestion." : "Обновите страницу и проверьте актуальность события."}</p>;
  return <li className={styles.row}>
    <div className={styles.source}>
      <StudentAvatar id={studentId} avatar={moment.avatar} size={36} />
      <div>
        <Link className="mo-name" href={`/teacher/students/${studentId}`}>{moment.name}</Link>
        <div>{en ? "You accepted the revised answer" : "Вы приняли доработанный ответ"}</div>
        <Link className="alink small" href={href} prefetch={false}>
          {en ? "View answer" : "Открыть ответ"} · {card.title} · {new Date(moment.day).toLocaleDateString(en ? "en-GB" : "ru-RU", { day: "numeric", month: "short", timeZone: "UTC" })}
        </Link>
      </div>
    </div>
    <div className={styles.buttons}>
      <button type="button" className="btn primary sm" disabled={busy} onClick={() => setMode("preview")}>{en ? "Recognise" : "Отметить"}</button>
      <button type="button" className="btn secondary sm" disabled={busy} onClick={() => setMode("edit")}>{edit}</button>
      {later ? <span className="small muted">{en ? "Saved for later" : "Отложено"}</span>
        : <button type="button" className="btn plain sm" disabled={busy} onClick={() => decide("later")}>{en ? "Later" : "Позже"}</button>}
      <button type="button" className="btn plain sm" disabled={busy} onClick={() => decide("hide")}>{en ? "Hide" : "Скрыть"}</button>
    </div>
    {!mode && error}
    {mode && <Dialog open title={mode === "edit" ? edit : preview} onClose={() => setMode(null)} locked={busy}>
      <b>{moment.name}</b>
      <p className="small muted">{en ? "Private encouragement in My awards" : "Личное поощрение в разделе «Мои награды»"}</p>
      {mode === "edit" ? <>
        <label className="field">{en ? "Title" : "Название"}<input className="input" value={name} onChange={e => setName(e.target.value)} maxLength={80} /></label>
        <label className="field mt-3">{en ? "Message" : "За что"}<textarea className="textarea" value={why} onChange={e => setWhy(e.target.value)} rows={4} maxLength={500} /></label>
        <div className="actions"><button type="button" className="btn primary" disabled={!name.trim() || !why.trim()} onClick={() => setMode("preview")}>{preview}</button></div>
      </> : <>
        <div className={styles.preview}><b>{name}</b><div>{why}</div></div>
        {card.allowExternal && <label className="small flex items-center gap-2"><input type="checkbox" checked={external} disabled={busy} onChange={e => setExternal(e.target.checked)} />
          {en ? "Notify by email or Telegram per student settings" : "Уведомить по почте или в Telegram по настройкам ученика"}</label>}
        {error}
        <div className={`actions flex-wrap ${styles.confirm}`}>
          <button type="button" className="btn secondary" disabled={busy} onClick={() => setMode("edit")}>{edit}</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => decide("confirm")}>{en ? "Give encouragement" : "Выдать поощрение"}</button>
        </div>
      </>}
    </Dialog>}
  </li>;
}
