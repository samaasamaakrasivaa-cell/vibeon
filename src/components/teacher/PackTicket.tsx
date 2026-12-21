"use client";
import { useEffect, useState } from "react";
import { FinishedPack, LessonDates } from "../finance/PackDates";
import { PaidPackEdit } from "../finance/PaidPackEdit";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { useT } from "@/lib/i18n/client";
import { packDeduct, packFreeze, packLessonsForDate } from "@/lib/teacher/actions";
import { useRun } from "../courses/useRun";

export type PackInfo = { purchased?: boolean; completedAt?: string; incomplete?: boolean; left: number; total: number; since?: string; ends?: string | null; used?: string[]; frozen?: string | null }; // used — даты списанных уроков; frozen — заморожен до

/** Абонемент карточкой-«билетом»: сколько занятий из скольких осталось (кружки), когда куплен, когда примерно закончится
 *  по расписанию; «Списать занятие» — вручную по дате (например, абонемент оформили позже урока). */
export function PackTicket({ studentId, pack, today, packId, invoiceId, compact = false }: { studentId: string; pack: PackInfo; today: string; packId?: string; invoiceId?: string | null; compact?: boolean }) {
  const { t, lang } = useT();
  const { pending, error, run, setError } = useRun();
  const [ask, setAsk] = useState<{ date: string; start: string; choice: string } | null>(null);
  const [dayLessons, setDayLessons] = useState<{
    date: string; lessons?: Awaited<ReturnType<typeof packLessonsForDate>>;
  } | null>(null);
  const date = ask?.date;
  useEffect(() => {
    if (!date) return;
    let active = true;
    packLessonsForDate(studentId, date).then(
      (lessons) => { if (active) setDayLessons({ date, lessons }); },
      () => { if (active) setDayLessons({ date }); },
    );
    return () => { active = false; };
  }, [date, studentId]);
  const choices = date && dayLessons?.date === date ? dayLessons.lessons : undefined;
  const price = new Intl.NumberFormat(lang === "ru" ? "ru-RU" : "en-GB");
  const [freeze, setFreeze] = useState<string | null>(null);
  const used = pack.total - pack.left;
  if (pack.left === 0 && !compact) return <>
    <FinishedPack language={lang} total={pack.total} since={pack.since} purchased={pack.purchased}
      completedAt={pack.completedAt} dates={pack.used ?? []} incomplete={pack.incomplete} />
    {pack.frozen && <>
      <div className="small">{t("pt.frozenUntil", { d: pack.frozen })}</div>
      <button type="button" className="btn secondary sm" disabled={pending} onClick={() => run(() => packFreeze(studentId, null))}>{t("pt.unfreeze")}</button>
    </>}
  </>;
  return (
    <div className={`pticket ${compact ? "sm" : ""} ${pack.left === 0 ? "empty" : pack.left <= 1 ? "low" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <small className="pt-k">{t("pt.title", { n: pack.total })}</small>
          <b className="pt-big">{t("pt.left", { n: pack.left, total: pack.total })}</b>
        </div>
        {((!compact && invoiceId) || pack.frozen) && <div className="pt-side">
          {!compact && invoiceId && <PaidPackEdit id={invoiceId} tone="ticket" />}
          {pack.frozen && <span className="pt-auto">❄︎ {t("pt.frozenUntil", { d: pack.frozen })}</span>}
        </div>}
      </div>
      <div className="pt-dots" aria-label={t("pt.left", { n: pack.left, total: pack.total })}>
        {Array.from({ length: pack.total }, (_, i) => <i key={i} className={i < used ? "used" : ""} />)}
      </div>
      {!!pack.used?.length && (
        <div className="pt-used" title={t("pt.autoHint")}>
          <b><Icon name="check" size="sm" />{t("pt.usedTitle")}</b>
          <LessonDates dates={pack.used} />
        </div>
      )}
      {pack.incomplete && <span className="small">{lang === "ru" ? "Часть дат списаний недоступна" : "Some dates unavailable"}</span>}
      <div className="pt-dates">
        {pack.since && <span>{pack.purchased ? t("pt.bought", { d: pack.since }) : (lang === "ru" ? "Начало " : "Started ") + pack.since}</span>}
        <span>{pack.left === 0 ? [t("pt.over"), pack.completedAt].filter(Boolean).join(" · ") : pack.ends ? t("pt.ends", { d: pack.ends }) : t("pt.endsUnknown")}</span>
      </div>
      {/* обычно не нужно: проведённые по расписанию уроки списываются сами; вручную — если урока не было в расписании */}
      <div className="pt-actions">
        {pack.left > 0 && packId && !compact && <button type="button" className="pt-manual" disabled={pending} onClick={() => { setError(null); setDayLessons(null); setAsk({ date: today, start: "", choice: "" }); }}>{t("pt.deductManual")}</button>}
        {!compact && (pack.frozen ? <button type="button" className="pt-manual" disabled={pending} onClick={() => run(() => packFreeze(studentId, null))}>{t("pt.unfreeze")}</button>
          : pack.left > 0 && <button type="button" className="pt-manual" disabled={pending} onClick={() => { setError(null); setFreeze(today); }}>{t("pt.freeze")}</button>)}
      </div>
      <Dialog open={freeze !== null} onClose={() => setFreeze(null)} title={t("pt.freeze")}>
        {freeze !== null && (
          <>
            <div className="field"><label htmlFor={`pf-${studentId}`}>{t("pt.freezeUntil")}</label><input id={`pf-${studentId}`} type="date" className="input" value={freeze} min={today} onChange={(e) => setFreeze(e.target.value)} /></div>
            <p className="hint mt-3 mb-0">{t("pt.freezeHint")}</p>
            {error && <div className="alert mt-2">{error}</div>}
            <div className="actions">
              <button className="btn secondary" onClick={() => setFreeze(null)}>{t("common.cancel")}</button>
              <button className="btn primary" disabled={pending || !freeze} onClick={() => run(() => packFreeze(studentId, freeze), () => setFreeze(null))}>{t("pt.freezeBtn")}</button>
            </div>
          </>
        )}
      </Dialog>
      <Dialog open={!!ask} onClose={() => setAsk(null)} title={t("prof.packDeduct")}>
        {ask && packId && (
          <>
            <div className="pt-deduct-fields">
              <div className="field">
                <label htmlFor={`pt-d-${studentId}`}>{t("prof.packDeductDate")}</label>
                <input id={`pt-d-${studentId}`} type="date" className="input" value={ask.date} max={today} onChange={(e) => {
                  setError(null);
                  setDayLessons(null);
                  setAsk({ date: e.target.value, choice: "", start: "" });
                }} />
              </div>
              <div className="field">
                <label htmlFor={`pt-l-${studentId}`}>{t("prof.packLesson")}</label>
                <select id={`pt-l-${studentId}`} className="input" disabled={!choices || pending} value={ask.choice}
                  onChange={(e) => { setError(null); setAsk({ ...ask, choice: e.target.value }); }}>
                  <option value="">{t(choices ? "prof.packSelectLesson" : "prof.packLoadingLessons")}</option>
                  {choices?.map((lesson) => <option key={lesson.id} value={lesson.id}>
                    {lesson.time} · {t(lesson.status === "DONE" ? "sch.st.done" : lesson.status === "MISSED" ? "sch.st.missed" : "sch.st.planned")}{lesson.price === null ? "" : ` · ${price.format(lesson.price)} ₽`}
                  </option>)}
                  {choices && <option value="outside">{t("prof.packOutside")}</option>}
                </select>
              </div>
              {ask.choice === "outside" && <div className="field">
                <label htmlFor={`pt-t-${studentId}`}>{t("prof.packDeductTime")}</label>
                <input id={`pt-t-${studentId}`} type="time" className="input" value={ask.start} onChange={(e) => setAsk({ ...ask, start: e.target.value })} />
              </div>}
            </div>
            {ask.choice === "outside" && <p className="hint mt-3 mb-0">{t("prof.packDeductHint")}</p>}
            {dayLessons?.date === date && dayLessons && !dayLessons.lessons && <div className="alert mt-2" role="alert">{t("prof.packLoadError")}</div>}
            {error && <div className="alert mt-2" role="alert">{error}</div>}
            <div className="actions">
              <button className="btn secondary" onClick={() => setAsk(null)}>{t("common.cancel")}</button>
              <button className="btn primary" disabled={pending || !choices || !ask.choice || (ask.choice === "outside" && !ask.start)}
                onClick={() => run(() => packDeduct(studentId, packId, ask.date, ask.choice === "outside" ? { start: ask.start } : { lessonId: ask.choice }), () => setAsk(null))}>{t("prof.packDeductBtn")}</button>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}
