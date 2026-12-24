"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { adjustPaidPack, readPaidPack } from "@/lib/billing/actions";
import type { PaidPackDraft } from "@/lib/billing/paid-pack";
import { renewalAmount, renewalCount } from "@/lib/billing/renewal-details";
import { useT } from "@/lib/i18n/client";
import { Dialog } from "../Dialog";

export function PaidPackEdit({ id, tone = "inline" }: { id: string; tone?: "inline" | "ticket" }) {
  const { t, lang } = useT();
  const ru = lang === "ru";
  const router = useRouter();
  const [draft, setDraft] = useState<PaidPackDraft | null>(null);
  const [count, setCount] = useState("");
  const [sum, setSum] = useState("");
  const [sumOwn, setSumOwn] = useState(false);
  const [day, setDay] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const open = () => start(async () => {
    setError("");
    try {
      const current = await readPaidPack(id);
      if (!current) return setError(ru ? "Не удалось сверить платёж с абонементом. Обновите страницу." : "Couldn't match the payment to a pack. Refresh the page.");
      setCount(String(current.total));
      setSum(String(current.amount));
      setSumOwn(false);
      setDay(current.day);
      setDraft(current);
    } catch { setError(t("pl.err.net")); }
  });
  const total = renewalCount(count);
  const money = renewalAmount(sum);
  const used = draft ? draft.total - draft.left : 0;
  const left = total - used;
  const badDate = !!draft && (!day || day < "1970-01-01" || day > draft.today);
  const changed = !!draft && (total !== draft.total || money !== draft.amount || day !== draft.day);
  const lockedChange = !!draft?.locked && !!draft && (total !== draft.total || money !== draft.amount);
  const valid = changed && total > 0 && money > 0 && left >= 0 && !badDate && !lockedChange;
  const setLessons = (value: string) => {
    setCount(value);
    if (!draft || sumOwn || draft.locked) return;
    const next = renewalCount(value);
    if (next) setSum(String(Math.round(draft.amount * next / draft.total)));
  };
  const save = () => start(async () => {
    if (!draft || !valid) return;
    setError("");
    try {
      const result = await adjustPaidPack(id, draft.revision, total, day, money);
      if (!result.ok) return setError(ru
        ? "Данные изменились. Закройте окно и откройте корректировку заново, чтобы сверить остаток."
        : "Details changed. Close and reopen the editor to review the current balance.");
      setDraft(null);
      router.refresh();
    } catch { setError(t("pl.err.net")); }
  });
  const date = (value: string) => new Date(value.length === 10 ? value + "T12:00:00Z" : value).toLocaleDateString(ru ? "ru-RU" : "en-GB", {
    timeZone: value.length === 10 ? "UTC" : draft?.timezone, day: "numeric", month: "short", year: "numeric",
  });
  const balance = (n: number, size: number) => ru ? `${n} из ${size}` : `${n} of ${size}`;
  const onTicket = tone === "ticket";
  return <>
    <button type="button" className={onTicket ? "pt-btn" : "btn tinted sm"} disabled={pending} onClick={open}>
      {onTicket ? (ru ? "Редактировать" : "Edit") : (ru ? "Скорректировать" : "Adjust pack")}
    </button>
    {!draft && error && <span role="alert" className={onTicket ? "pt-edit-err" : "small text-bad"}>{error}</span>}
    {draft && <Dialog open locked={pending} onClose={() => { setDraft(null); setError(""); }}
      title={<><span className="block small muted break-words">{draft.name}</span>
        {ru ? "Исправить абонемент" : "Adjust paid pack"}</>}>
      <div className="mb-4 rounded-2xl bg-[var(--fill)] px-4 py-3">
        <div className="flex flex-wrap justify-between gap-1">
          <b>{ru ? "Оплачено" : "Paid"} · {draft.amount.toLocaleString("ru-RU")} ₽</b>
          <span>{date(draft.day)}</span>
        </div>
        <div className="small mt-1">{ru ? "Списано" : "Used"} · {t("pay.lessonsN", { n: used })}</div>
      </div>
      <label className="field mb-3">
        <span className="flabel">{ru ? "Всего занятий в абонементе" : "Total lessons in pack"}</span>
        <input className="input" inputMode="numeric" value={count} disabled={draft.locked}
          aria-invalid={!total || left < 0} onChange={e => setLessons(e.target.value)} />
      </label>
      <label className="field mb-3">
        <span className="flabel">{ru ? "Сумма оплаты" : "Amount paid"}</span>
        <input className="input" inputMode="numeric" value={sum} disabled={draft.locked}
          aria-invalid={!money} onChange={e => { setSumOwn(true); setSum(e.target.value); }} />
        {!!total && money > 0 && <span className="small muted">{ru
          ? `За одно занятие · ${Math.round(money / total).toLocaleString("ru-RU")} ₽`
          : `Per lesson · ${Math.round(money / total).toLocaleString("en-GB")} ₽`}</span>}
      </label>
      {draft.lockReason && <p className="small muted">{ru ? "Можно исправить только дату. " : "Only the date can be edited. "}
        {draft.lockReason === "archived" ? (ru ? "Ученик в архиве." : "This student is archived.")
          : draft.lockReason === "invoice" ? (ru ? "Есть открытый счёт за абонемент." : "A pack invoice is open.")
          : draft.lockReason === "pack" ? (ru ? "Есть более новый или другой действующий абонемент." : "There is a newer or another active pack.")
          : (ru ? "Проверьте статус ученика и способ оплаты." : "Check the student status and payment plan.")}</p>}
      {!total ? <p className="small text-bad" role="alert">{ru ? "Укажите от 1 до 100 занятий." : "Enter 1 to 100 lessons."}</p>
        : left < 0 && <p className="small text-bad" role="alert">{ru
          ? `Уже списано ${used}. В абонементе не может быть меньше занятий.`
          : `${used} lessons already used. The pack cannot be smaller.`}</p>}
      <label className="field">
        <span className="flabel">{ru ? "Фактическая дата оплаты" : "Actual payment date"}</span>
        <input className="input min-w-0" type="date" min="1970-01-01" max={draft.today} value={day}
          aria-invalid={badDate} onChange={e => setDay(e.target.value)} />
        {badDate && <span className="small text-bad" role="alert">{ru ? "Укажите дату не позднее сегодняшней." : "Choose today or an earlier date."}</span>}
      </label>
      <div className="mt-4 rounded-2xl bg-[var(--accent-bg)] p-4" aria-live="polite">
        <div className="small">{ru ? "Остаток сейчас" : "Current balance"} · {balance(draft.left, draft.total)}</div>
        {!!total && left >= 0 && <b className="block mt-1 text-[var(--accent)]">
          {ru ? "После исправления" : "New balance"} · {balance(left, total)}
        </b>}
        {!badDate && draft.day !== day && <div className="small mt-2">{ru ? "Дата в «Получено»" : "Income date"} · {date(day)}</div>}
        {money > 0 && money !== draft.amount && <div className="small mt-2">{ru ? "Сумма" : "Amount"} · {draft.amount.toLocaleString("ru-RU")} ₽ → {money.toLocaleString("ru-RU")} ₽</div>}
      </div>
      <p className="hint mt-2">{ru
        ? "Списанные занятия сохраняются. Сумма пересчитывается по цене одного занятия — её можно поправить. Новый счёт ученику не придёт."
        : "Used lessons stay. The amount follows the price of one lesson and can be edited. No new bill will be sent."}</p>
      {draft.edits.length > 0 && <details className="small mt-3">
        <summary className="cursor-pointer font-semibold">{ru ? "История исправлений" : "Edit history"} · {draft.edits.length}</summary>
        {[...draft.edits].reverse().map(({ at, before, after }, index) => <div key={index} className="mt-2">
          <b>{date(at)}</b>
          {before.total !== after.total && <div>{ru ? "Остаток" : "Balance"} · {balance(before.left, before.total)} → {balance(after.left, after.total)}</div>}
          {before.amount && after.amount && before.amount !== after.amount && <div>{ru ? "Сумма" : "Amount"} · {before.amount.toLocaleString("ru-RU")} ₽ → {after.amount.toLocaleString("ru-RU")} ₽</div>}
          {before.paidAt !== after.paidAt && <div>{ru ? "Оплата" : "Payment"} · {date(before.paidAt)} → {date(after.paidAt)}</div>}
        </div>)}
      </details>}
      {error && <p className="alert" role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn secondary" disabled={pending} onClick={() => { setDraft(null); setError(""); }}>{t("common.cancel")}</button>
        <button type="button" className="btn primary whitespace-normal" disabled={pending || !valid} onClick={save}>
          {ru ? "Сохранить изменения" : "Save changes"}
        </button>
      </div>
    </Dialog>}
  </>;
}
