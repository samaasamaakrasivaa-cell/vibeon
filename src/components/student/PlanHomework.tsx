"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { useT } from "@/lib/i18n/client";
import { homeworkTarget, type HomeworkTarget } from "@/lib/study/homework-target";
import { describeAction, type StepInfo } from "@/lib/homework-progress";
import { editPlan, inspectHomework } from "@/lib/study/plan-actions";
import type { Change, PlanSummary } from "@/lib/study/planning";
import { clock, validTime, type PlanTime } from "@/lib/study/plan-time";
import { localInterval } from "@/lib/study/weekly-plan";
import { addDaysIso, isoDay } from "@/lib/time";
import { STUDY_KINDS } from "@/lib/study/kinds";

type Preview = Extract<Awaited<ReturnType<typeof inspectHomework>>, { status: "open" }>;
const when = (at: Date | number, tz: string, en: boolean) => new Date(at).toLocaleString(en ? "en-GB" : "ru-RU",
  { timeZone: tz, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const errors = (en: boolean) => ({
  changed: en ? "Plan changed. Reopen to check." : "План изменился. Открой его заново.",
  done: en ? "Already completed" : "Задание уже выполнено",
  unavailable: en ? "This assignment is no longer available" : "Эта выдача больше недоступна",
  conflict: en ? "That time is taken. Choose another time." : "Это время занято. Выбери другое.",
  time: en ? "Choose a future time in five-minute steps within one day." : "Выбери будущее время с шагом в 5 минут в пределах одного дня.",
  late: en ? "Less than 15 minutes left. Save without a reminder." : "Осталось меньше 15 минут. Сохрани без напоминания.",
  failed: en ? "Could not verify the plan. Try again." : "Не удалось проверить план. Попробуй ещё раз.",
});
const refOf = ({ slotId, version }: PlanSummary) => ({ slotId, version });

export function PlanHomework({ lessonId, step, steps, series, en, noMic, onNotes }: {
  lessonId: string; step: StepInfo; steps: StepInfo[]; series?: boolean; en: boolean; noMic?: boolean; onNotes?: () => void;
}) {
  const [target, setTarget] = useState<HomeworkTarget>();
  return <>
    <button type="button" className="btn tinted sm" onClick={() => setTarget(homeworkTarget(lessonId, steps, step, series))}>
      <Icon name="clock" size="sm" />{series ? en ? "Plan the rest of this set" : "Запланировать остаток серии" :
        noMic ? en ? "Choose a time" : "Выбрать время" : en ? "Plan a time" : "Вернуться позже"}
    </button>
    {target && <PlanDialog target={target} en={en} close={() => setTarget(undefined)} onNotes={noMic ? onNotes : undefined} />}
  </>;
}

function PlanDialog({ target, en, close, move, onNotes }: {
  target: HomeworkTarget; en: boolean; close: () => void; move?: PlanSummary; onNotes?: () => void;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<PlanSummary>();
  const [pending, start] = useTransition();
  useEffect(() => {
    let current = true;
    inspectHomework(target, move?.durMin ?? 10).then(data => {
      if (!current) return;
      if (!data || data.status !== "open") setError(errors(en)[data?.status ?? "unavailable"]);
      else if (move && data.plan && data.plan.slotId !== move.slotId) setError(errors(en).changed);
      else if (!move && data.plan) setSaved(data.plan);
      else setPreview(data);
    }).catch(() => { if (current) setError(errors(en).failed); });
    return () => { current = false; };
  }, [target, en, move]);
  return <Dialog open locked={pending} onClose={close} title={saved ? en ? "Your plan" : "Твой план" :
    move ? en ? "Reschedule" : "Перенести" : en ? "Plan a time" : "Вернуться позже"}>
    {error ? <p role="alert">{error}</p> : saved ?
      <PlanControls plan={saved} en={en} close={close} /> : preview ?
      <PlanFields data={preview} target={target} en={en} move={move} start={start} pending={pending}
        saved={move ? close : setSaved} onNotes={onNotes ? () => { close(); onNotes(); } : undefined} /> :
      <p role="status">{en ? "Checking your calendar…" : "Проверяем расписание…"}</p>}
  </Dialog>;
}

function PlanFields({ data, target, en, move, saved, start, pending, onNotes }: {
  data: Preview; target: HomeworkTarget; en: boolean; move?: PlanSummary; saved: (p: PlanSummary) => void;
  start: ReturnType<typeof useTransition>[1]; pending: boolean; onNotes?: () => void;
}) {
  const { tz, today, next, dueAt } = data;
  const [options, setOptions] = useState<Preview | undefined>(data);
  const [time, setTime] = useState<PlanTime>(move && move.date >= today ? move : data.evening ?? data.morning ??
    { date: addDaysIso(today, 1), startMin: 540, durMin: 10 });
  const [optIn, setOptIn] = useState(!!move?.optIn && data.reminders);
  const [error, setError] = useState("");
  const [alternative, setAlternative] = useState<PlanTime | null>();
  const [now, setNow] = useState(data.now);
  useEffect(() => {
    const base = Date.now();
    const tick = setInterval(() => setNow(data.now + Date.now() - base), 5000);
    return () => clearInterval(tick);
  }, [data.now]);
  const { date, startMin, durMin } = time;
  useEffect(() => {
    let current = true;
    if (durMin === (move?.durMin ?? 10)) { setOptions(data); return; }
    setOptions(undefined);
    inspectHomework(target, durMin).then(fresh => {
      if (current && fresh?.status === "open" && fresh.tz === tz) setOptions(fresh);
    }).catch(() => { if (current) setError(errors(en).failed); });
    return () => { current = false; };
  }, [durMin, move?.durMin, data, target, tz, en]);
  const at = validTime(time) ? localInterval(date, startMin, durMin, tz).start : 0;
  const late = at - now < 900000;
  const choose = (patch: Partial<PlanTime>) => {
    setTime({ date, startMin, durMin, ...patch });
    setAlternative(null); setError("");
  };
  const submit = () => start(async () => {
    try {
      const result = await editPlan({ action: "save", target, time: { date, startMin, durMin },
        optIn: optIn && !late, tz, previous: move && refOf(move) });
      if (result.ok && result.plan) saved(result.plan);
      else if (!result.ok) {
        setError(errors(en)[result.error]); setAlternative(result.alternative);
        if (result.error === "late") setOptIn(false);
      }
    } catch { setError(errors(en).failed); }
  });
  return <fieldset disabled={pending} className="min-w-0 flex flex-col gap-3">
    <div className="rounded-2xl p-3" style={{ background: "var(--accent-bg)", overflowWrap: "anywhere" }}>
      <b>{!target.taskId && (en ? "Rest of set · " : "Остаток серии · ")}№ {data.index} · {data.title}</b>
      <div className="small">{describeAction(data.step, en)[0]}</div>
      {onNotes && <button type="button" className="alink" onClick={onNotes}>{en ? "Save keywords privately" : "Записать опорные слова в личную заметку"}</button>}
    </div>
    <div className="small muted">
      {next && <div>{en ? "Next lesson" : "Ближайший урок"} · {when(next, tz, en)}</div>}
      {dueAt && <div>{en ? "Due" : "Срок сдачи"} · {when(dueAt, tz, en)}</div>}
    </div>
    <div className="flex flex-wrap gap-2">
      {([[options?.evening, en ? "This evening" : "Сегодня вечером"], [options?.morning, en ? "Tomorrow" : "Завтра"]] as const).map(([option, name]) => {
        if (!option || localInterval(option.date, option.startMin, option.durMin, tz).start <= now) return null;
        return <button key={String(name)} type="button" className={option.date === date && option.startMin === startMin ? "pchip on" : "pchip"} aria-pressed={option.date === date && option.startMin === startMin}
          onClick={() => choose({ date: option.date, startMin: option.startMin })}>{String(name)} · {clock(option.startMin)}</button>;
      })}
    </div>
    <div className="grid gap-2 grid-cols-2">
      <label className="field min-w-0"><span className="flabel">{en ? "Date" : "Дата"}</span>
        <input className="input min-w-0" type="date" min={today} value={date} onChange={e => choose({ date: e.target.value })} /></label>
      <label className="field min-w-0"><span className="flabel">{en ? "Choose a time" : "Выбрать время"}</span>
        <input className="input min-w-0" type="time" step={300} value={startMin < 0 ? "" : clock(startMin)}
          onChange={e => choose({ startMin: e.target.value ? e.target.valueAsNumber / 60000 : -1 })} /></label>
    </div>
    <label className="field"><span className="flabel">{en ? "Duration" : "Длительность"}</span>
      <select className="input" value={durMin} onChange={e => choose({ durMin: Number(e.target.value) })}>
        {Array.from({ length: 48 }, (_, i) => <option key={i} value={(i+1)*5}>{(i+1)*5} {en ? "min" : "мин"}</option>)}
      </select>
    </label>
    <div className="small muted">{tz}{at > 0 && " · " + when(at, tz, en) + "–" + clock(startMin + durMin)}</div>
    {dueAt && at > +dueAt && <div className="small" role="status">{en ? "After the deadline. The due date will not change." : "Это позже срока сдачи. Срок не изменится."}</div>}
    {at <= now ? <div className="small" role="status">{errors(en).time}</div> :
      late ? <div className="small">{errors(en).late} <a className="alink" href={data.href}>{en ? "Start now" : "Начать сейчас"}</a></div> :
        data.reminders && <label className="flex gap-2 items-center small">
          <input type="checkbox" checked={optIn} onChange={e => setOptIn(e.target.checked)} />
          <span>{en ? "Remind me 15 min before" : "Напомнить за 15 минут"} · {when(at - 900000, tz, en)}
            <span className="muted block">{en ? "Using your notification settings" : "По твоим настройкам уведомлений"}</span></span>
        </label>}
    {error && <div role="alert" className="small">{error}</div>}
    {alternative && <button type="button" className="btn tinted sm" onClick={() => choose(alternative)}>
      {en ? "Choose" : "Выбрать"} {when(localInterval(alternative.date, alternative.startMin, alternative.durMin, tz).start, tz, en)}
    </button>}
    <button type="button" className="btn primary" disabled={at <= now || pending} onClick={submit}>
      {pending ? "…" : move ? en ? "Reschedule" : "Перенести" : en ? "Add to schedule" : "Добавить в расписание"}
    </button>
  </fieldset>;
}

export function PlanControls({ plan, en, close, calendar }: {
  plan: PlanSummary; en: boolean; close?: () => void; calendar?: { marked: boolean; canMark: boolean };
}) {
  const [moving, setMoving] = useState(false);
  const [detach, setDetach] = useState(false);
  const [kind, setKind] = useState("reading");
  const [title, setTitle] = useState("");
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const { t } = useT();
  const router = useRouter();
  const previous = refOf(plan);
  const run = (input: Change) => start(async () => {
    try {
      const result = await editPlan(input);
      if (result.ok) { close?.(); router.refresh(); }
      else setError(errors(en)[result.error]);
    } catch { setError(errors(en).failed); }
  });
  const { date, startMin, durMin, tz } = plan;
  const at = localInterval(date, startMin, durMin, tz).start;
  const today = isoDay(new Date(), tz) === date;
  return <div className="flex flex-col items-start gap-2 my-2 small" style={{ overflowWrap: "anywhere" }}>
    {plan.status === "open" ? <>
      <strong>{en ? "Scheduled for " : "Запланировано на "}{today ? (en ? "today, " : "сегодня, ") + clock(startMin) : when(at, tz, en)}</strong>
      <span>{!plan.target.taskId && (en ? "Rest of set · " : "Остаток серии · ")}№ {plan.index} · {plan.title}</span>
    </> : <strong>{errors(en)[plan.status]}</strong>}
    <div className="flex items-center flex-wrap gap-2">
      {plan.status === "open" && <>
        <a className="btn primary sm" href={`/student/return-homework?slot=${plan.slotId}&v=${plan.version}`}>{en ? "Continue now" : "Продолжить сейчас"}</a>
        {!calendar?.marked && <button type="button" className="btn tinted sm" disabled={pending} onClick={() => setMoving(true)}>{en ? "Reschedule" : "Перенести"}</button>}
      </>}
      {!calendar?.marked && <button type="button" className="btn plain sm" disabled={pending}
        onClick={() => run({ action: "cancel", previous })}>{en ? "Cancel plan" : "Отменить план"}</button>}
      {calendar?.canMark && <button type="button" className="btn secondary sm" disabled={pending}
        onClick={() => run({ action: "mark", previous, on: !calendar.marked })}>{calendar.marked ? t("st.unmark") : en ? "Session completed" : "Занятие состоялось"}</button>}
      {calendar && !calendar.marked && <button type="button" className="btn plain sm" disabled={pending}
        onClick={() => setDetach(!detach)}>{en ? "Change activity" : "Сменить вид занятия"}</button>}
    </div>
    {detach && <div className="flex flex-col gap-2">
      {en ? "Changing the activity removes the homework link and reminder." : "При смене занятия связь с домашкой и напоминание исчезнут."}
      <select className="input" value={kind} onChange={e => setKind(e.target.value)}>
        {STUDY_KINDS.filter(k => k !== "homework" && k !== "words").map(k => <option key={k} value={k}>{t(`st.k.${k}`)}</option>)}
      </select>
      {kind === "other" && <input className="input" maxLength={80} aria-label={en ? "Name" : "Название"} value={title} onChange={e => setTitle(e.target.value)} />}
      <button type="button" className="btn primary sm" disabled={pending || (kind === "other" && !title.trim())}
        onClick={() => run({ action: "detach", previous, kind, title: kind === "other" ? title : "" })}>{t("common.save")}</button>
    </div>}
    {moving && <PlanDialog target={plan.target} move={plan} en={en} close={() => { setMoving(false); close?.(); router.refresh(); }} />}
    {error && <div role="alert">{error}</div>}
  </div>;
}
