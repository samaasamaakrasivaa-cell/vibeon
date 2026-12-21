"use client";
import { useState } from "react";
import Link from "next/link";
import { practiceModes, type PracticeMode } from "@/lib/study/practice-frequency";

export function PracticeFrequency({ initial, studentId, en, save }: {
  initial:PracticeMode; studentId:string; en:boolean; save:(studentId:string, mode:PracticeMode) => Promise<boolean>;
}) {
  const [mode, setMode] = useState(initial);
  const [status, setStatus] = useState<"idle"|"pending"|"saved"|"error">("idle");
  const names = en ? ["Gentle · Up to twice in 7 days", "Regular · Once a day at most", "Often · Up to 3 times a day", "Off"]
    : ["Мягко · до 2 раз за 7 дней", "Регулярно · до 1 раза в день", "Чаще · до 3 раз в день", "Выключено"];
  async function change(next: PracticeMode) {
    setStatus("pending");
    try {
      if (await save(studentId, next)) { setMode(next); setStatus("saved"); return; }
    } catch { /* keep the last confirmed setting */ }
    setStatus("error");
  }
  return <section className="card mb-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label className="font-semibold" htmlFor="practice-frequency">{en ? "Homework reminders" : "Напоминания о домашке"}</label>
      <Link prefetch={false} className="alink small" href={"/teacher/homework?view=report&days=28&student=" + encodeURIComponent(studentId)}>
        {en ? "Homework report" : "Отчёт по домашке"}</Link>
    </div>
    <select className="input mt-2 w-full" id="practice-frequency" value={mode} disabled={status === "pending"}
      onChange={event => void change(event.target.value as PracticeMode)}>
      {practiceModes.map((m,i) => <option key={m} value={m}>{names[i]}</option>)}
    </select>
    <p className="small muted mt-2">{en ? "Only on the site, before a lesson, after homework or after a session. No messages are sent."
      : "Только на сайте, перед уроком, после домашки или встречи. Без писем и сообщений в Telegram."}</p>
    <span role="status" className="small">{status === "saved" ? en ? "Saved" : "Сохранено" :
      status === "pending" ? en ? "Saving…" : "Сохраняем…" :
      status === "error" ? en ? "Couldn’t save. Try again." : "Не удалось сохранить. Повторите выбор." : ""}</span>
  </section>;
}
