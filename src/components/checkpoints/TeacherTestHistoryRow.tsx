import Link from "next/link";
import type { ReactNode } from "react";

export function TeacherTestHistoryRow({ name, badge, context, date, formattedDate, status, tone, result, action, options }: {
  name: string;
  badge?: string;
  context?: string;
  date: Date;
  formattedDate: string;
  status: string;
  tone: "grey" | "blue" | "orange" | "green";
  result?: string;
  action: { href: string; label: string };
  options?: ReactNode;
}) {
  return <li className="teacher-test-history-row">
    <div className="teacher-test-history-info">
      <strong>{name}</strong>{badge && <span className="pill ml-2">{badge}</span>}
      {context && <div className="teacher-test-history-context small">{context}</div>}
      <time className="muted small block" dateTime={date.toISOString()}>{formattedDate}</time>
    </div>
    <span className={`teacher-test-history-status pill ${tone}`}>{status}</span>
    {result && <strong className="teacher-test-history-result tabular-nums">{result}</strong>}
    <div className="teacher-test-history-actions">
      <Link href={action.href} prefetch={false} className="btn secondary sm" aria-label={`${action.label}: ${name}`}>
        {action.label}
      </Link>
      {options}
    </div>
  </li>;
}
