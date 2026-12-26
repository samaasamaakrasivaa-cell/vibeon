"use client";
import Link from "next/link";
import { useId, useRef, useState, useTransition } from "react";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { useT } from "@/lib/i18n/client";
import { requestLesson } from "@/lib/student/actions";
import { messageBody, MESSAGE_LIMIT } from "@/lib/chat/messages";
import { SlotBlocks, SlotDialog, SlotForm, StudyPlan, type StudyProps } from "./StudySlots";
import { ScheduleRecommendations } from "./ScheduleRecommendations";
import type { Occ } from "@/lib/study/data";
import type { StudyKind } from "@/lib/study/kinds";
import type { SlotInput } from "@/lib/study/actions";
import { addDaysIso, isoDay, minutesOfDay } from "@/lib/time";

export type SLesson = { id: string; day: number; startMin: number; dur: number; title: string; status: string; start: string; end: string; date: string; moved: boolean; past: boolean };
type Day = { iso: string; dow: string; num: number; today: boolean; past: boolean; long: string };
const PX = 44;

export function StudentWeek({ days, lessons, hourFrom, hourTo, nowDay, nowMin, title, nav, study, studentTimezone }: { days: Day[]; lessons: SLesson[]; hourFrom: number; hourTo: number; nowDay: number; nowMin: number; title: string; nav: React.ReactNode; study?: StudyProps; studentTimezone?: string }) {
  const { t } = useT();
  const [req, setReq] = useState<string | null>(null);
  const [open, setOpen] = useState<SLesson | null>(null);
  // свои слоты (самостоятельная работа): новый / правка / открытый
  const [form, setForm] = useState<{ init: Partial<SlotInput> & { kind: StudyKind }; slotId?: string; ask?: string; completed?: boolean } | null>(null);
  const [slot, setSlot] = useState<Occ | null>(null);
  const [range, setRange] = useState<{ day: Day; anchor: number; end: number } | null>(null);
  const dragging = useRef<{ day: Day; anchor: number; x: number; y: number } | null>(null);
  const skipClick = useRef(false);
  const [selectionError, setSelectionError] = useState<"unavailable" | "mixed" | null>(null);
  const teacher = !!study?.teacher;
  const canSelectStudy = !!study && !teacher;
  const hours = Array.from({ length: hourTo - hourFrom + 1 }, (_, i) => hourFrom + i);
  const height = (hourTo - hourFrom) * PX;
  const earliest = (d: Day) => d.today ? Math.ceil((nowMin + 1) / 5) * 5 : 0;
  const elapsedMinutes = (d: Day) => {
    if (!studentTimezone) return d.past ? 1440 : d.today ? nowMin : 0;
    const now = new Date();
    const today = isoDay(now, studentTimezone);
    if (d.iso < today) return 1440;
    return d.iso === today ? minutesOfDay(now, studentTimezone) : 0;
  };
  const firstDay = days.find((d) => !d.past && earliest(d) <= 23 * 60);
  const addStudy = (kind: StudyKind = "homework", title = "") => {
    if (teacher) {
      setForm({ init: { kind, title, repeat: true, weekday: Math.max(0, days.findIndex((d) => !d.past)), startMin: 19 * 60 } });
    } else {
      const day = days.find((d) => elapsedMinutes(d) < 23 * 60);
      if (!day) { setSelectionError("unavailable"); return; }
      setSelectionError(null);
      setForm({ init: { kind, title, repeat: false, date: day.iso, weekday: days.indexOf(day), startMin: Math.max(19 * 60, Math.ceil((elapsedMinutes(day) + 1) / 5) * 5) } });
    }
  };
  const minuteAt = (element: HTMLDivElement, clientY: number) => {
    const offset = (clientY - element.getBoundingClientRect().top) / PX * 60;
    return Math.max(hourFrom * 60, Math.min(hourTo * 60, hourFrom * 60 + Math.floor(offset / 15) * 15));
  };
  const free = (target: EventTarget | null) => target instanceof Element && !target.closest(".lesson, .sslot");
  const bounds = (anchor: number, end: number) => end < anchor
    ? [Math.max(end, anchor - 240), anchor]
    : [anchor, Math.min(anchor + 240, Math.max(anchor + 15, end))];
  const selectStudy = (d: Day, from: number, to: number) => {
    const weekday = days.indexOf(d);
    const startMin = from;
    const end = Math.min(to, hourTo * 60, 1440);
    const elapsed = elapsedMinutes(d);
    const completed = end <= elapsed;
    const overlaps = (start: number, dur: number) => start < end && start + dur > startMin;
    if (end - startMin < 5
      || lessons.some((l) => l.day === weekday && l.status !== "CANCELLED" && overlaps(l.startMin, l.dur))
      || study?.occ.some((o) => o.day === weekday && overlaps(o.startMin, o.dur))) {
      setSelectionError("unavailable");
      return;
    }
    if (startMin < elapsed && !completed) { setSelectionError("mixed"); return; }
    setSelectionError(null);
    const time = `${String(Math.floor(startMin / 60)).padStart(2, "0")}:${String(startMin % 60).padStart(2, "0")}`;
    setForm({ init: { kind: "homework", repeat: false, date: d.iso, weekday, startMin, durMin: end - startMin },
      completed, ask: completed ? undefined : t("sts.reqText", { day: d.long, time }) });
  };
  const pick = (e: React.MouseEvent<HTMLDivElement>, d: Day) => {
    if (skipClick.current) { skipClick.current = false; return; }
    if (!free(e.target) || (d.past && !canSelectStudy)) return;
    if (canSelectStudy) {
      const min = minuteAt(e.currentTarget, e.clientY);
      selectStudy(d, min, min + 15);
      return;
    }
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const min = Math.round(((y / PX) * 60) / 30) * 30 + hourFrom * 60;
    // пустое место: запланировать своё занятие (попросить урок у преподавателя — ссылкой в этом окне)
    const time = `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
    if (study) { setForm({ init: { kind: "homework", repeat: true, weekday: days.indexOf(d), startMin: min }, ask: teacher ? undefined : t("sts.reqText", { day: d.long, time }) }); return; }
    setReq(t("sts.reqText", { day: d.long, time: `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}` }));
  };
  return (
    <>
      {teacher ? (
        <div className="mb-4 mt-5 flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0">{title}</h2>
          <div className="flex flex-wrap items-center gap-2">
            {nav}
            <button className="btn primary" onClick={() => addStudy()}><Icon name="plus" size="sm" />{t("st.addFor")}</button>
          </div>
        </div>
      ) : (
        <>
          <section className="card mt-4">
            <h2 className="m-0">{t("sts.studyTitle")}</h2>
            <p className="muted mt-2 mb-4">{t("sts.lead")}</p>
            {study && <div className="study-actions flex flex-wrap gap-2">
              {firstDay ? <button type="button" className="btn primary" onClick={() => addStudy()}><Icon name="plus" size="sm" />{t("sts.planStudy")}</button>
                : days.some((d) => d.today)
                  ? <Link className="btn primary" href={`?w=${addDaysIso(days[0].iso, 7)}`}>{t("sch.next")}</Link>
                  : <Link className="btn primary" href="/student/schedule">{t("sts.currentWeek")}</Link>}
              <button className="btn secondary" onClick={() => setReq(t("sts.reqTextAny"))}><Icon name="plus" size="sm" />{t("sts.extra")}</button>
              {study.recommendation && <a className="btn tinted" href="#study-recommendations">{t("st.openRecommendations")} <Icon name="chevd" size="sm" /></a>}
            </div>}
          </section>
          <h2 className="mt-6 mb-2">{title}</h2>
          <div className="mb-3">{nav}</div>
        </>
      )}
      <section className="card" style={{ padding: "20px 20px 18px" }}>
        {!!study && !teacher && <p className="small muted mt-0 mb-3">{t("sts.pickRange")}</p>}
        {selectionError && <p className="small text-bad mt-0 mb-3" role="alert">{t(selectionError === "mixed" ? "sts.rangeMixed" : "sts.rangeUnavailable")}</p>}
        <div className="weekwrap">
          <div className="week">
            <div />
            {days.map((d) => <div key={d.iso} className={`dh ${d.today ? "today" : ""}`}><span>{d.dow}<b>{d.num}</b></span></div>)}
            <div className="hours" style={{ height }}>{hours.map((h) => <div key={h} style={{ top: (h - hourFrom) * PX }}>{String(h).padStart(2, "0")}:00</div>)}</div>
            {days.map((d, di) => (
              <div key={d.iso} className={`daycol ${d.past ? "past" : ""}`} style={{ height, cursor: d.past && !canSelectStudy ? "default" : "cell", userSelect: canSelectStudy ? "none" : undefined }} onClick={(e) => pick(e, d)}
                title={d.past ? canSelectStudy ? t("st.recordCompleted") : undefined : t(study ? "sts.planStudy" : "sts.clickFree")}
                onPointerDown={(e) => {
                  skipClick.current = false;
                  if (!canSelectStudy || e.pointerType !== "mouse" || e.button !== 0 || !free(e.target)) return;
                  dragging.current = { day: d, anchor: minuteAt(e.currentTarget, e.clientY), x: e.clientX, y: e.clientY };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  const start = dragging.current;
                  if (!start || Math.abs(start.y - e.clientY) < 6) { setRange(null); return; }
                  setRange({ day: start.day, anchor: start.anchor, end: minuteAt(e.currentTarget, e.clientY) });
                }}
                onPointerCancel={() => { dragging.current = null; setRange(null); }}
                onPointerUp={(e) => {
                  const start = dragging.current;
                  dragging.current = null;
                  setRange(null);
                  if (!start) return;
                  const vertical = Math.abs(start.y - e.clientY);
                  if (vertical < 6 && Math.abs(start.x - e.clientX) < 6) return;
                  skipClick.current = true;
                  const { left, right } = e.currentTarget.getBoundingClientRect();
                  if (vertical < 6 || e.clientX < left || e.clientX >= right) return;
                  const [from, to] = bounds(start.anchor, minuteAt(e.currentTarget, e.clientY));
                  selectStudy(d, from, to);
                }}>
                {hours.slice(1).map((h) => <div key={h} className="hl" style={{ top: (h - hourFrom) * PX }} />)}
                {nowDay === di && <div className="nowline" style={{ top: ((nowMin - hourFrom * 60) / 60) * PX }} />}
                {range?.day.iso === d.iso && (() => {
                  const [from, to] = bounds(range.anchor, range.end);
                  return <div aria-hidden className="pointer-events-none absolute inset-x-0 rounded-lg border border-accent bg-accent/20"
                    style={{ top: (from / 60 - hourFrom) * PX, height: (Math.min(to, hourTo * 60) - from) / 60 * PX }} />;
                })()}
                {study && <SlotBlocks occ={study.occ} day={di} hourFrom={hourFrom} px={PX} busyRanges={lessons.filter((l) => l.day === di).map((l) => [l.startMin, l.startMin + l.dur])} onOpen={setSlot} />}
                {lessons.filter((l) => l.day === di).map((l) => {
                  const cls = l.status === "PLANNED" ? "" : l.status.toLowerCase();
                  return (
                    <button key={l.id} type="button" className={`lesson ${cls} ${study?.occ.some((o) => o.day === di && o.startMin < l.startMin + l.dur && o.startMin + o.dur > l.startMin) ? "halfl" : ""}`} style={{ top: ((l.startMin - hourFrom * 60) / 60) * PX + 1.5, height: Math.max(22, (l.dur / 60) * PX - 3) }} onClick={() => setOpen(l)} title={`${l.start}–${l.end}${l.moved ? " · " + t("sch.moved") : ""}`}>
                      <span className="nm">{l.title}</span>{l.dur >= 40 && <span className="tm">{l.start}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        <div className="legend mt-4">
          <span><i style={{ background: "var(--accent)" }} />{t("sts.upcoming")}</span>
          <span><i style={{ background: "var(--ok)" }} />{t("sch.st.done")}</span>
          <span><i style={{ background: "var(--warn)" }} />{t("sch.st.cancelled")}</span>
        </div>
      </section>
      {study && <StudyPlan p={study} onAdd={(kind, title) => addStudy(kind, title ?? "")} />}
      {!teacher && study?.recommendation && <ScheduleRecommendations key={days[0].iso} plan={study.recommendation} days={days} />}
      {form && study && <SlotForm init={form.init} slotId={form.slotId} days={days} studentId={study.studentId} words={form.slotId || form.completed ? null : study.words} teacher={teacher} completed={form.completed} keepDuration={!!form.ask || form.completed} onClose={() => setForm(null)} onAskLesson={form.ask ? () => { const a = form.ask!; setForm(null); setReq(a); } : undefined} />}
      {slot && study && <SlotDialog o={slot} days={days} p={study} onClose={() => setSlot(null)} onEdit={() => {
        const o = slot;
        const completed = o.status === "done" && !o.auto && !o.repeat;
        setSlot(null);
        setForm({ slotId: o.slotId!, completed, init: { kind: o.kind, title: o.title ?? "", repeat: o.repeat, weekday: o.repeat ? o.day : undefined, date: o.repeat ? undefined : o.iso, startMin: o.startMin, durMin: o.dur, remind: o.remind } });
      }} />}
      {req !== null && <RequestDialog text={req} onClose={() => setReq(null)} />}
      {open && (
        <Dialog open onClose={() => setOpen(null)} title={open.title}>
          <p className="muted mt-0">{open.date}, {open.start}–{open.end}{open.moved ? ` · ${t("sch.moved")}` : ""}</p>
          <div className="actions" style={{ justifyContent: "flex-start" }}>
            <Link className="btn primary" href={`/class/${open.id}${open.past ? "?tab=homework" : ""}`}><Icon name="class" size="sm" />{open.past ? t("sts.openLesson") : t("cls.enter")}</Link>
            {!open.past && !teacher && <button className="btn secondary" onClick={() => { const l = open; setOpen(null); setReq(t("sts.moveText", { date: l.date, time: l.start })); }}>{t("sts.askMove")}</button>}
          </div>
        </Dialog>
      )}
    </>
  );
}

function RequestDialog({ text, onClose }: { text: string; onClose: () => void }) {
  const { t } = useT();
  const [v, setV] = useState(text);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const errorId = useId();
  const body = messageBody(v);
  const long = !body.ok && body.error === "tooLong";
  const feedback = long || error === "tooLong" ? t("msg.limit", { n: MESSAGE_LIMIT }) : error ? t("msg.err") : null;
  return (
    <Dialog open onClose={onClose} title={t("sts.reqTitle")}>
      {sent ? <p className="alert ok">✓ {t("sts.reqSent")}</p> : (
        <>
          <p className="muted mt-0">{t("sts.reqLead")}</p>
          <textarea className="textarea" value={v} readOnly={pending}
            onChange={(e) => { setV(e.target.value); setError(null); }}
            aria-label={t("sts.reqTitle")} aria-invalid={long || error === "tooLong" || undefined}
            aria-describedby={feedback ? errorId : undefined} />
          {feedback && <p id={errorId} role="alert" className="small text-bad">{feedback}</p>}
          <div className="actions"><button className="btn secondary" onClick={onClose}>{t("common.cancel")}</button>
            <button className="btn primary" disabled={pending || !body.ok} onClick={() => {
              if (!body.ok || pending) return;
              start(async () => {
                setError(null);
                try {
                  const r = await requestLesson(v);
                  if (r.ok) setSent(true);
                  else setError(r.error || "message");
                } catch { setError("message"); }
              });
            }}>{t("cls.send")}</button></div>
        </>
      )}
    </Dialog>
  );
}
