"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { readRenewal, renewFinishedPack } from "@/lib/billing/actions";
import type { RenewalDraft } from "@/lib/billing/renewal-details";
import { useT } from "@/lib/i18n/client";
import { translate } from "@/lib/i18n/dict";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { RenewalSummary, renewalDate } from "./RenewalSummary";

type Props = { studentId: string; packId: string; profile?: boolean; replace?: string };
type Form = RenewalDraft & { mode: "invoice" | "paid"; gift: boolean };

export function PackRenewalActions({ studentId, packId, profile, replace }: Props) {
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
      const draft = await readRenewal(studentId, packId, replace);
      if (draft) setForm({ ...draft, mode, gift: false });
      else setError(t("fin.renewalChanged"));
    } catch { setError(t("pl.err.net")); }
  });
  const submit = (data: Form) => start(async () => {
    setError("");
    try {
      const { revision, selected, message, lessons, amount, mode } = data;
      const result = await renewFinishedPack(studentId, packId, lessons, data.gift ? 0 : amount, data.gift ? "gift" : mode, { revision, selected, message, replace });
      if (!result.ok) return setError(result.error);
      setForm(null);
      router.refresh();
    } catch { setError(t("pl.err.net")); }
  });
  const included = form?.choices.filter(l => form.selected.includes(l.id)) ?? [];
  const valid = form && form.lessons >= 1 && form.lessons <= 100 && (form.gift || form.amount > 0) &&
    form.amount < 10000000 && included.length <= form.lessons;
  return <>
    {!replace && <button type="button" className={profile ? "btn primary sm" : "btn tinted sm"} disabled={pending} onClick={() => open("paid")}>
      <Icon name={profile ? "plus" : "check"} size="sm" />{t(profile ? "prof.newPack" : "fin.renewalPaid")}
    </button>}
    <button type="button" className="btn secondary sm" disabled={pending} onClick={() => open("invoice")}>
      {replace ? edit : profile ? request : t("prof.requestPay")}
    </button>
    {!form && error && <span role="alert" className="small text-bad">{error}</span>}
    {form && <Dialog open locked={pending} onClose={() => setForm(null)}
      title={preview ? view : form.mode === "paid" ? t("prof.newPack") : replace ? edit : request}>
      {preview ? <>
        <RenewalSummary {...form} included={included} message={form.message.trim()} />
        <details className="small mt-3">
          <summary className="cursor-pointer font-semibold">{ru ? "Уведомление ученику" : "Student notification"}</summary>
          {translate(form.language, "pay.packRenewalInvoice", { amount: form.amount.toLocaleString("ru-RU") + " ₽" })}
        </details>
      </> : <>
        <div className="flex flex-wrap gap-3">
          <label className="field flex-1"><span className="flabel">{t("prof.packLessons")}</span>
            <input className="input" inputMode="numeric" value={form.lessons || ""} onChange={e => setForm({ ...form, lessons: Number(e.target.value.replace(/\D/g, "").slice(0, 3)) })} />
          </label>
          <label className="field flex-1"><span className="flabel">{t("prof.packPrice")}</span>
            <input className="input" inputMode="numeric" disabled={form.gift} value={form.gift ? "0" : form.amount || ""} onChange={e => setForm({ ...form, amount: Number(e.target.value.replace(/\D/g, "").slice(0, 7)) })} />
          </label>
        </div>
        {form.mode === "paid" && <label className="mt-3 flex items-center gap-2">
          <input type="checkbox" checked={form.gift} onChange={e => setForm({ ...form, gift: e.target.checked })} />
          {ru ? "Бесплатный абонемент" : "Complimentary pack"}
        </label>}
        {!form.gift && !!form.options.length && <div className="my-3 flex flex-wrap gap-2">
          {form.options.map(option => <button key={option.n} type="button" className="btn secondary sm"
            onClick={() => setForm({ ...form, lessons: option.n, amount: option.price })}>
            {t("pay.lessonsN", { n: option.n })} · {option.price.toLocaleString("ru-RU")} ₽
          </button>)}
        </div>}
        {form.reviewChanges && <p className="alert" role="status">{ru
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
        {included.length > form.lessons ? <p role="alert" className="text-bad">{ru ? "Выбрано больше занятий, чем в абонементе." : "Too many lessons selected."}</p> :
          <p aria-live="polite" className="my-3 font-semibold">{ru ? "Останется" : "Remaining"} · {form.lessons - included.length} / {form.lessons}</p>}
      </>}
      {form.mode === "invoice" && <label className="field mt-3">
        <span className="flabel">{ru ? "Сообщение ученику" : "Message to student"}</span>
        <textarea className="textarea" maxLength={600} rows={3} value={form.message} onChange={e => setForm({ ...form, message: e.target.value })} />
      </label>}
      {preview && form.otherPayer && <p className="hint">{ru ? "Счёт также получит указанный плательщик." : "The designated payer will also receive the bill."}</p>}
      {error && <div role="alert" className="alert mt-2">{error}</div>}
      <div className="actions flex-wrap">
        <button type="button" className="btn secondary" disabled={pending} onClick={() => preview ? setPreview(false) : setForm(null)}>
          {t(preview ? "common.back" : "common.cancel")}
        </button>
        {form.mode === "invoice" && !preview
          ? <button type="button" className="btn primary" disabled={!valid || pending} onClick={() => setPreview(true)}>{view}</button>
          : <button type="button" className="btn primary" disabled={!valid || pending} onClick={() => submit(form)}>
            {form.gift ? (ru ? "Добавить бесплатно" : "Add free pack") : form.mode === "paid" ? t("prof.addPack") : ru ? "Утвердить и отправить" : "Approve and send"}
          </button>}
      </div>
    </Dialog>}
  </>;
}
