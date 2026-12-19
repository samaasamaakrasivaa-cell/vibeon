import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/Icon";
import type { StudyProgress } from "@/lib/student/test-progress";

export function StudyPanel({ id, title, history, en, rows, footer, empty }: {
  id: string; title: string; history: string; en: boolean; rows: ReactNode[]; footer?: ReactNode; empty: ReactNode;
}) {
  const more = rows.length - 3;
  return <section className="card study-panel" id={id} aria-labelledby={id + "-title"}>
    <header>
      <h3 id={id + "-title"}>{title}</h3>
      <Link href={history} prefetch={false}>{en ? "History" : "История"} <Icon name="right" size="sm" /></Link>
    </header>
    {rows.length ? rows.slice(0, 3) : empty}
    {more > 0 && <details className="study-more">
      <summary><span>{en ? "Show more" : "Показать ещё"} {more}</span><span>{en ? "Collapse" : "Свернуть"}</span><Icon name="chevd" size="sm" /></summary>
      {rows.slice(3)}
    </details>}
    {footer}
  </section>;
}

export function StudyRow({ title, href, status, color, date, detail, action, progress, en }: {
  title: string; href: string; status: string; color: "blue" | "violet" | "orange" | "green" | "muted";
  date: string; detail?: string; action: string; progress?: StudyProgress; en: boolean;
}) {
  const unit = progress?.unit;
  const count = progress && [progress.done, en ? "of" : "из", progress.total].join(" ");
  const label = unit === "sections" ? en ? "Sections" : "Разделы" :
    unit === "questions" ? en ? "Questions" : "Вопросы" : en ? "Exercises" : "Упражнения";
  return <Link className="study-row" href={href} prefetch={false}>
    <span className="study-copy">
      <strong>{title}</strong>
      <span className="study-meta"><span className={`pill ${color}`}>{status}</span>{date}</span>
      {detail && <span className="small muted">{detail}</span>}
      {progress && progress.total > 0 && <span className="study-progress">
        <span className="hwbar" role="progressbar" aria-label={label} aria-valuenow={progress.done}
          aria-valuemax={progress.total} aria-valuemin={0}>
          <i style={{ width: progress.done / progress.total * 100 + "%" }} />
        </span>
        <span>{unit !== "exercises" && <span className="study-unit">{label} · </span>}{count}</span>
      </span>}
    </span>
    <span className="btn tinted sm">{action}</span>
  </Link>;
}
