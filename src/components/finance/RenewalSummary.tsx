import { MessageButton, PaidButton } from "../student/PaymentsParts";
import type { RenewalTerms } from "@/lib/billing/renewal-details";
import { translate, type LangCode } from "@/lib/i18n/dict";

type SummaryProps = Pick<RenewalTerms, "previous" | "completed" | "message" | "options"> & {
  included: RenewalTerms["previous"];
  invoiceId?: string;
  reported?: boolean;
  lessons: number;
  amount: number;
  timezone: string;
  language: LangCode;
};

export function renewalDate(at: string, timezone: string, language: LangCode) {
  return new Date(at).toLocaleString(language === "ru" ? "ru-RU" : "en-GB", {
    timeZone: timezone, day: "numeric", month: "long", hour: "2-digit", minute: "2-digit",
  });
}

/** Both roles see the same terms, using the learner's timezone in the preview. */
export function RenewalSummary({ previous, completed, included, lessons, amount, message, timezone, language, options, invoiceId, reported }: SummaryProps) {
  const ru = language === "ru";
  const alternatives = options.filter(o => o.n !== lessons);
  const postpaid = ru ? "Хочу постоплату за каждый урок" : "Ask to pay after each lesson";
  const request = (label: string, text: string) => invoiceId
    ? <MessageButton className="btn secondary sm" label={label} text={text} />
    : <button className="btn secondary sm" type="button" disabled>{label}</button>;
  const format = (at: string) => renewalDate(at, timezone, language);
  const rows = (items: RenewalTerms["previous"]) => (
    <ul className="my-2 flex list-none flex-wrap gap-2 p-0">
      {items.map(({ at, missed }, index) => (
        <li key={index} className="rounded-xl bg-white px-3 py-1 text-[13px]">
          {format(at)}{missed && (ru ? " · оплачиваемый пропуск" : " · charged absence")}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="rounded-2xl bg-[#eef4ff] p-4 text-left text-[15px] font-normal text-[#233958] whitespace-normal [&_.btn]:max-w-full [&_.btn]:whitespace-normal">
      <b>{ru ? "Предыдущий абонемент завершён" : "Previous pack finished"}</b>
      {completed && previous.length > 0 && <div>{new Date(previous[previous.length - 1].at).toLocaleDateString(ru ? "ru-RU" : "en-GB", {
        timeZone: timezone, day: "numeric", month: "long", year: "numeric",
      })}</div>}
      {previous.length > 0 && <div className="mt-2 text-sm">{ru ? "Списано из прошлого абонемента" : "Used in your last pack"}</div>}
      {rows(previous)}
      {!completed && <div className="text-sm">{ru ? "Часть дат списаний недоступна" : "Some dates are unavailable"}</div>}
      <div className="mt-3 border-t border-[#cad9f1] pt-3">
        <b className="block text-lg">{translate(language, "fin.renewalLessons", { n: lessons })}</b>
        {included.length ? <>
          <div className="mt-2">{ru ? "Занятия в новом абонементе" : "Included in the new pack"}</div>
          {rows(included)}
        </> : <div>{ru ? "Начнётся со следующего занятия" : "Starts with your next lesson"}</div>}
        <div className="mt-2 flex flex-wrap gap-1.5" aria-hidden="true">
          {Array.from({ length: lessons }, (_, i) => <span key={i} className={`size-3 rounded-full border border-blue-500 ${i < included.length ? "bg-blue-500" : "bg-white"}`} />)}
        </div>
        <div className="mt-2">{ru ? "После оплаты останется" : "Remaining after payment"} <b>{lessons - included.length} {ru ? "из" : "of"} {lessons}</b></div>
        <div className="mt-3 text-lg font-bold">{reported ? translate(language, "pay.checking") : translate(language, "pay.toPay")} · {amount.toLocaleString(ru ? "ru-RU" : "en-GB")} ₽</div>
        {reported ? <p>{translate(language, "pay.confirmByTeacher")}</p> : <>
          {message && <p className="mt-2 mb-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{message}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {invoiceId ? <PaidButton id={invoiceId} className="btn primary sm" /> :
              <button type="button" className="btn primary sm" disabled>{translate(language, "pay.iPaid")}</button>}
            {invoiceId ? <a className="underline" href={`/student/payments?tab=bills#details-${invoiceId}`}>{ru ? "Реквизиты" : "Payment details"}</a>
              : <span>{ru ? "Реквизиты" : "Payment details"}</span>}
          </div>
          <div className="mt-4 border-t border-[#cad9f1] pt-3">
            <b>{ru ? "Хотите другой пакет или постоплату?" : "Prefer another pack or pay per lesson?"}</b>
            <p className="my-1 text-sm">{ru ? "До оплаты выберите вариант и отправьте сообщение преподавателю. Дождитесь подтверждения новых условий." :
              "Message your teacher before paying to agree on the new terms and update your bill."}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {alternatives.map(o => {
                const label = translate(language, "pay.lessonsN", { n: o.n }) + " · " + o.price.toLocaleString(ru ? "ru-RU" : "en-GB") + " ₽";
                return <div key={o.n}>{request(label, ru ? `Хочу другой абонемент — ${label}. Обновите, пожалуйста, счёт.` :
                  `I'd like a different pack — ${label}. Please update my invoice.`)}</div>;
              })}
              {!alternatives.length && request(ru ? "Выбрать другой пакет" : "Ask about other packs",
                ru ? "Хочу изменить количество занятий. Какие есть варианты?" : "Could we discuss a different pack size?")}
              {request(postpaid, ru ? "Хочу перейти на постоплату за каждый урок. Давайте согласуем условия." :
                "I'd like to pay after each lesson. Could we agree on the terms?")}
            </div>
          </div>
        </>}
      </div>
    </div>
  );
}
