import { translate, type LangCode } from "@/lib/i18n/dict";
import { Icon } from "../Icon";
import styles from "./PackDates.module.css";

export function LessonDates({ dates }: { dates: string[] }) {
  return dates.length ? <div className={styles.dates}>
    {dates.map((date, i) => <span key={i}>{date}</span>)}
  </div> : null;
}

export function PackDots({ total, used }: { total: number; used: number }) {
  return <div className={styles.dots} aria-hidden="true">
    {Array.from({ length: total }, (_, i) => <i key={i} className={i < used ? styles.used : ""} />)}
  </div>;
}

type FinishedProps = {
  language: LangCode; total?: number; since?: string; purchased?: boolean;
  completedAt?: string; dates: string[]; incomplete?: boolean;
};

export function FinishedPack({ language, total, since, purchased, completedAt, dates, incomplete }: FinishedProps) {
  const ru = language === "ru";
  return <div className={styles.finished}>
    <div className={styles.head}>
      <div>
        <div className={styles.label}>{ru ? "Прошлый абонемент" : "Previous pack"}</div>
        <strong>{total ? translate(language, "pt.left", { n: 0, total }) : (ru ? "Завершён" : "Finished")}</strong>
      </div>
      {!!total && <PackDots total={total} used={total} />}
    </div>
    {!!dates.length && <div className="pt-used">
      <b><Icon name="check" size="sm" />{translate(language, "pt.usedTitle")}</b>
      <LessonDates dates={dates} />
    </div>}
    {incomplete && <div>{ru ? "Часть дат списаний недоступна" : "Some dates are unavailable"}</div>}
    {(since || completedAt) && <div className={styles.period}>
      {since && <span>{purchased ? (ru ? "Куплен" : "Bought") : (ru ? "Начало" : "Started")} <b>{since}</b></span>}
      {completedAt && <span>{ru ? "Завершён" : "Finished"} <b>{completedAt}</b></span>}
    </div>}
  </div>;
}
