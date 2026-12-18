"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { readRenewal, renewFinishedPack } from "@/lib/billing/actions";
import { renewalAmount, renewalCount, type RenewalDraft } from "@/lib/billing/renewal-details";
import { useT } from "@/lib/i18n/client";
import { translate } from "@/lib/i18n/dict";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { RenewalSummary, renewalDate } from "./RenewalSummary";

type Props = { studentId: string; packId: string; profile?: boolean; replace?: string; correction?: { name: string } };
type Form = RenewalDraft & { rawAmount?: string; rawLessons?: string; mode: "invoice" | "paid" | "correct"; gift: boolean; paymentDay: string; issued: { amount: number; lessons: number } };

export function PackRenewalActions({ studentId, packId, profile, replace, correction }: Props) {
  const { t, lang } = useT();
  const ru = lang === "ru";
  const router = useRouter();
  const [form, setForm] = useState<Form | null>(null);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const request = ru ? "Запросить новый абонемент" : "Request payment for a new pack";
  const edit = ru ? "Изменить запрос" : "Edit request";
  const view = ru ? "Как увидит ученик" : "Student preview";
  const open = (mode: Form["mode"]) => start(async () => {
    setError("");
    setPreview(false);
    try {
      const draft = await readRenewal(studentId, packId, replace, !!correction);
      if (draft) setForm({ ...draft, mode, gift: false, paymentDay: draft.today,
        issued: { amount: draft.amount, lessons: draft.lessons } });
      else setError(t("fin.renewalChanged"));
    } catch { setError(t("pl.err.net")); }
  });
  const submit = (data: Form) => start(async () => {
    setError("");
    try {
      const { revision, selected, message, lessons, amount, mode } = data;
      const result = await renewFinishedPack(studentId, packId, lessons, data.gift ? 0 : amount, data.gift ? "gift" : mode, {
        revision, selected, message, replace, paymentDay: mode !== "invoice" && !data.gift ? data.paymentDay : undefined,
      });
      if (!result.ok) return setError(result.error);
      if (result.deliveryWarning) window.alert(ru
        ? "Оплата записана, абонемент обновлён. Не удалось подтвердить отправку уведомления."
        : "Payment saved and pack updated. Notification delivery could not be confirmed.");
      setForm(null);
      router.refresh();
    } catch { setError(t("pl.err.net")); }
  });
  const included = form?.choices.filter(l => form.selected.includes(l.id)) ?? [];
  const badDate = form && form.mode !== "invoice" && !form.gift &&
    (!form.paymentDay || form.paymentDay < "1970-01-01" || form.paymentDay > form.today);
  const valid = form && !badDate && form.lessons >= 1 && form.lessons <= 100 && (form.gift || form.amount > 0) &&
    form.amount < 10000000 && included.length <= form.lessons;
  return <>
    {!replace && <button type="button" className={profile ? "btn primary sm" : "btn tinted sm"} disabled={pending} onClick={() => open("paid")}>
      <Icon name={profile ? "plus" : "check"} size="sm" />{t(profile ? "prof.newPack" : "fin.renewalPaid")}
    </button>}
    <button type="button" className={correction ? "btn tinted sm" : "btn secondary sm"} disabled={pending} onClick={() => open(correction ? "correct" : "invoice")}>
      {correction ? (ru ? "Скорректировать" : "Adjust payment") : replace ? edit : profile ? request : t("prof.requestPay")}
    </button>
    {!form && error && <span role="alert" className="small text-bad">{error}</span>}
    {form && <Dialog open locked={pending} onClose={() => setForm(null)}
      title={correction ? <><span className="block small muted break-words">{correction.name}</span>
        {ru ? "Подтверждение оплаты абонемента" : "Confirm pack payment"}</> : preview ? view : form.mode === "paid" ? t("prof.newPack") : replace ? edit : request}>
      {preview ? <>
        <RenewalSummary {...form} included={included} message={form.message.trim()} />
        <details className="small mt-3">
          <summary className="cursor-pointer font-semibold">{ru ? "Уведомление ученику" : "Student notification"}</summary>
          {translate(form.language, "pay.packRenewalInvoice", { amount: form.amount.toLocaleString("ru-RU") + " ₽" })}
        </details>
      </> : <>
        {correction && <div className="mb-3 rounded-2xl bg-[var(--fill)] px-4 py-3">
          <div className="small muted">{ru ? "Выставлено" : "Requested"}</div>
          <b>{t("pay.lessonsN", { n: form.issued.lessons })} · {form.issued.amount.toLocaleString("ru-RU")} ₽</b>
        </div>}
        {correction && <div className="mb-2 font-semibold">{ru ? "Фактически оплачено" : "Actual payment"}</div>}
        <div className="grid grid-cols-2 gap-3">
          <label className="field min-w-0"><span className="flabel">{t("prof.packLessons")}</span>
            <input className="input" inputMode="numeric" value={form.rawLessons ?? String(form.lessons)} aria-invalid={!form.lessons} onChange={e => {
              const lessons = renewalCount(e.target.value);
              const price = lessons === form.issued.lessons ? form.issued.amount : form.options.find(o => o.n === lessons)?.price;
              const updatePrice = correction && lessons !== form.lessons;
              setForm({ ...form, rawLessons: e.target.value, lessons, rawAmount: updatePrice ? undefined : form.rawAmount,
                amount: updatePrice ? price ?? 0 : form.amount });
            }} />
          </label>
          <label className="field min-w-0"><span className="flabel">{correction ? (ru ? "Сумма, ₽" : "Amount, ₽") : t("prof.packPrice")}</span>
            <input className="input" inputMode="numeric" disabled={form.gift} aria-invalid={!form.gift && !form.amount}
              value={form.gift ? "0" : form.rawAmount ?? (form.amount || "")}
              onChange={e => setForm({ ...form, rawAmount: e.target.value, amount: renewalAmount(e.target.value) })} />
          </label>
        </div>
        {!form.lessons && <div role="alert" className="small text-bad">{ru ? "Укажите от 1 до 100 занятий." : "Enter 1 to 100 lessons."}</div>}
        {!form.gift && !form.amount && <div role="alert" className="small text-bad">{ru
          ? "Укажите сумму в целых рублях от 1 до 9 999 999." : "Enter a whole amount from 1 to 9,999,999 rubles."}</div>}
        {form.mode === "paid" && <label className="mt-3 flex items-center gap-2">
          <input type="checkbox" checked={form.gift} onChange={e => setForm({ ...form, gift: e.target.checked })} />
          {ru ? "Бесплатный абонемент" : "Complimentary pack"}
        </label>}
        {!form.gift && !!form.options.length && <div className="my-3 flex flex-wrap gap-2">
          {form.options.map(option => <button key={option.n} type="button" className={form.lessons === option.n && form.amount === option.price ? "btn tinted sm" : "btn secondary sm"}
            onClick={() => setForm({ ...form, lessons: option.n, amount: option.price, rawAmount: undefined, rawLessons: undefined })}>
            {t("pay.lessonsN", { n: option.n })} · {option.price.toLocaleString("ru-RU")} ₽
          </button>)}
        </div>}
        {form.mode !== "invoice" && !form.gift && <label className="field mt-3">
          <span className="flabel">{ru ? "Фактическая дата оплаты" : "Actual payment date"}</span>
          <input type="date" className="input min-w-0" min="1970-01-01" max={form.today} required
            value={form.paymentDay} onChange={e => setForm({ ...form, paymentDay: e.target.value })} />
          {badDate && <span role="alert" className="small text-bad">{ru ? "Укажите дату не позднее сегодняшней." : "Choose today or an earlier date."}</span>}
        </label>}
        {form.reviewChanges && correction && <p className="small muted" role="status">{ru
          ? "Список изменился. Новые занятия уже отмечены. Проверьте даты и выбор."
          : "Lessons changed. New lessons are preselected. Check the dates and selection."}</p>}
        {form.reviewChanges && !correction && <p className="alert" role="status">{ru
          ? "После отправки изменились занятия. Проверьте список. Новые и перенесённые уроки нужно отметить вручную."
          : "Lessons changed after sending. Check the list and select any new or rescheduled lessons."}</p>}
        {!!form.choices.length && <fieldset className="mt-4 border-0 p-0">
          <legend className="font-semibold">{ru ? "Включить в новый абонемент" : "Include in the new pack"}</legend>
          {form.choices.map(l => <label key={l.id} className="flex cursor-pointer items-center gap-3 py-2">
            <input type="checkbox" className="size-5" checked={form.selected.includes(l.id)} onChange={e => setForm({
              ...form, selected: e.target.checked ? [...form.selected, l.id] : form.selected.filter(id => id !== l.id),
            })} />
            {renewalDate(l.at, form.teacherTimezone, lang)}{l.missed && " · " + t("sch.st.missed")}
          </label>)}
          <div className="hint">{ru ? "Уроки без галочки останутся для ручного учёта." : "Unchecked lessons will be left for manual handling."}</div>
        </fieldset>}
        {!form.lessons || (!form.gift && !form.amount) ? null : included.length > form.lessons ? <p role="alert" className="text-bad">{ru ? "Выбрано больше занятий, чем в абонементе." : "Too many lessons selected."}</p> :
          correction ? <div aria-live="polite" className="mt-4 rounded-2xl bg-[var(--accent-bg)] p-4">
            <b>{ru ? "Новый абонемент" : "New pack"} · {t("pay.lessonsN", { n: form.lessons })}</b>
            <div className="mt-1 flex flex-wrap justify-between gap-2"><span>{ru ? "Получено" : "Received"}{!badDate && " · " +
              new Date(form.paymentDay + "T12:00:00Z").toLocaleDateString(ru ? "ru-RU" : "en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}</span><b>{form.amount.toLocaleString("ru-RU")} ₽</b></div>
            <div className="flex justify-between gap-2"><span>{ru ? "Списать" : "Deduct"}</span><span>{t("pay.lessonsN", { n: included.length })}</span></div>
            <div className="mt-1 font-semibold text-[var(--accent)]">{ru ? "Останется" : "Remaining"} · {t("pay.leftOf", { n: form.lessons - included.length, total: form.lessons })}</div>
          </div> : <p aria-live="polite" className="my-3 font-semibold">{ru ? "Останется" : "Remaining"} · {form.lessons - included.length} / {form.lessons}</p>}
      </>}
      {form.mode === "invoice" && <label className="field mt-3">
        <span className="flabel">{ru ? "Сообщение ученику" : "Message to student"}</span>
        <textarea className="textarea" maxLength={600} rows={3} value={form.message} onChange={e => setForm({ ...form, message: e.target.value })} />
      </label>}
      {preview && form.otherPayer && <p className="hint">{ru ? "Счёт также получит указанный плательщик." : "The designated payer will also receive the bill."}</p>}
      {correction && <p className="hint mt-2">{form.hasAccount && (ru ? "Ученик получит подтверждение. " : "The student will receive a confirmation. ")}
        {ru ? "Повторный счёт не отправится." : "No new bill will be sent."}</p>}
      {error && <div role="alert" className="alert mt-2">{error}</div>}
      <div className="actions flex-wrap">
        <button type="button" className="btn secondary" disabled={pending} onClick={() => preview ? setPreview(false) : setForm(null)}>
          {t(preview ? "common.back" : "common.cancel")}
        </button>
        {form.mode === "invoice" && !preview
          ? <button type="button" className="btn primary" disabled={!valid || pending} onClick={() => setPreview(true)}>{view}</button>
          : <button type="button" className={correction ? "btn primary w-full whitespace-normal py-2" : "btn primary"} disabled={!valid || pending} onClick={() => submit(form)}>
            {correction ? (ru ? "Подтвердить оплату и обновить абонемент" : "Confirm payment and update pack") : form.gift ? (ru ? "Добавить бесплатно" : "Add free pack") : form.mode === "paid" ? t("prof.addPack") : ru ? "Утвердить и отправить" : "Approve and send"}
          </button>}
      </div>
    </Dialog>}
  </>;
}
