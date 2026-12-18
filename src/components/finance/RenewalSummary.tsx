import { MessageButton, PaidButton } from "../student/PaymentsParts";
import type { PreviousPack, RenewalTerms } from "@/lib/billing/renewal-details";
import { translate, type LangCode } from "@/lib/i18n/dict";
import { Icon } from "../Icon";
import { FinishedPack, LessonDates, PackDots } from "./PackDates";
import styles from "./RenewalSummary.module.css";

type SummaryProps = Pick<RenewalTerms, "previous" | "completed" | "message" | "options"> & {
  previousPack: PreviousPack | null;
  included: RenewalTerms["previous"];
  invoiceId?: string;
  reported?: boolean;
  paymentDetails?: string;
  lessons: number;
  amount: number;
  timezone: string;
  language: LangCode;
};

export function renewalDate(at: string, timezone: string, language: LangCode, compact = false) {
  return new Date(at).toLocaleString(language === "ru" ? "ru-RU" : "en-GB", {
    timeZone: timezone, day: "numeric", month: compact ? "short" : "long", hour: "2-digit", minute: "2-digit",
  });
}

/** Both roles see the same terms, using the learner's timezone in the preview. */
export function RenewalSummary({
  previousPack, previous, completed, included, lessons, amount, message, timezone, language, options, invoiceId, reported, paymentDetails,
}: SummaryProps) {
  const ru = language === "ru";
  const locale = ru ? "ru-RU" : "en-GB";
  const money = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 2 }) + " ₽";
  const unit = ((amount * 100) % lessons ? "≈ " : "") + money(amount / lessons);
  const date = (at: string, year = false) => new Date(at).toLocaleDateString(locale, {
    timeZone: timezone, day: "numeric", month: "short", year: year ? "numeric" : undefined,
  });
  const dates = (entries: RenewalTerms["previous"]) => entries.map(({ at, missed }) =>
    renewalDate(at, timezone, language, true) + (missed ? (ru ? " · оплачиваемый пропуск" : " · charged absence") : ""));
  const end = completed && previous.at(-1);
  const alternatives = options.filter(o => o.n !== lessons);
  const request = (label: string, text: string, className: string, placeholder?: string) => invoiceId
    ? <MessageButton className={className} label={label} text={text} placeholder={placeholder} icon="msg" />
    : <button className={className} type="button" disabled><Icon name="msg" size="sm" />{label}</button>;
  const paidLabel = translate(language, "pay.iPaid");
  const details = ru ? "Реквизиты" : "Payment details";
  return (
    <div className={styles.summary}>
      <div className={styles.banner}>
        <Icon name={reported ? "check" : "spark"} size="lg" />
        {reported ? translate(language, "pay.checking") : ru ? "Пришло время продлить абонемент!" : "Time to renew your lesson pack!"}
      </div>
      <div className={styles.packs}>
        <FinishedPack language={language} total={previousPack?.total} purchased={previousPack?.purchased}
          since={previousPack ? date(previousPack.since) : undefined} completedAt={end ? date(end.at, true) : undefined}
          dates={dates(previous)} incomplete={!completed} />
        <div className={styles.next}>
          <div className={styles.head}>
            <div>
              <div className={styles.label}>{ru ? "Новый абонемент" : "New pack"}</div>
              <strong>{translate(language, "pay.lessonsN", { n: lessons })}</strong>
            </div>
            {!reported && (invoiceId ? <PaidButton id={invoiceId} className={styles.paid} /> :
              <button type="button" disabled className={styles.paid}><Icon name="check" size="sm" />{paidLabel}</button>)}
          </div>
          <div className={styles.amount}>
            <span>{reported ? (ru ? "Сумма" : "Amount") : translate(language, "pay.toPay")} <b>{money(amount)}</b></span>
            {!reported && (invoiceId ? <a href={`/student/payments?tab=bills#details-${invoiceId}`}>{details}</a> : <u>{details}</u>)}
          </div>
          <div className={styles.remaining}>
            <span>{ru ? "После оплаты останется" : "Remaining after payment"} <b>{lessons - included.length} {ru ? "из" : "of"} {lessons}</b></span>
            <PackDots total={lessons} used={included.length} />
          </div>
          <div className={styles.included}>
            {included.length ? <>
              <b>{ru ? "Уже входит в абонемент" : "Already included"}</b>
              <LessonDates dates={dates(included)} />
            </> : (ru ? "Начнётся со следующего занятия" : "Starts with your next lesson")}
          </div>
        </div>
      </div>
      {reported ? <div className={styles.note}>{translate(language, "pay.confirmByTeacher")}</div> : <>
        {paymentDetails && invoiceId && <div id={`details-${invoiceId}`} className={styles.details}>
          <b>{details}</b>
          <div>{paymentDetails}</div>
        </div>}
        {message && <div className={styles.note}>{message}</div>}
        <div className={styles.choices}>
          <b>{ru ? "Хотите другой абонемент?" : "Prefer another pack?"}</b>
          <div>{ru ? "Оплатите удобное для вас количество занятий и сообщите о переводе кнопкой ниже. Преподаватель проверит оплату и обновит ваш абонемент." :
            "Pay for the number of lessons that suits you. Choose an option below to message your teacher. They’ll check the payment and update your pack."}</div>
          <div>{ru ? "Кнопка «Я оплатил(а)» относится только к сумме " + money(amount) + "." :
            "Use “I’ve paid” only for the " + money(amount) + " payment above."}</div>
          <div className={styles.unit}>{ru ? "За урок в предложенном пакете" : "Per lesson in the proposed pack"} <b>{unit}</b></div>
          {!!alternatives.length && <div className={styles.options}>
            {alternatives.map(o => {
              const label = translate(language, "pay.lessonsN", { n: o.n }) + " · " + money(o.price);
              return <div key={o.n}>{request(label, ru ? `Я оплатил(а) ${translate(language, "pay.lessonsN", { n: o.n })} на сумму ${money(o.price)}. Проверьте, пожалуйста, оплату и обновите абонемент.` :
                `My payment is for ${label}. Please check the payment and update my pack.`, styles.option)}</div>;
            })}
          </div>}
          {request(ru ? "Сообщить о другой сумме" : "Report another amount",
            "", styles.link, ru ? "Например, я оплатил(а) 6 занятий на сумму … ₽" : "For example, I paid … ₽ for 6 lessons")}
          {request(ru ? "Хочу постоплату за каждый урок" : "Ask to pay after each lesson",
            ru ? "Хочу перейти на постоплату за каждый урок. Давайте согласуем условия." :
              "I'd like to pay after each lesson. Could we agree on the terms?", styles.postpaid)}
        </div>
      </>}
    </div>
  );
}
