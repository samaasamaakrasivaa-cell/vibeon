"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useT } from "@/lib/i18n/client";
import {
  homeworkHistoryLink,
  homeworkHistoryStatusText,
  homeworkHistoryTone,
  type HomeworkHistoryEntry,
} from "./HomeworkTimeline";
import styles from "./ClassRoom.module.css";

export function HomeworkProgressLine({ done, total, remaining, label }: {
  done: number; total: number; remaining: number; label: string;
}) {
  const { t } = useT();
  const complete = total > 0 && remaining <= 0;
  const width = complete ? 100 : total > 0 ? Math.max(0, Math.min(100, done / total * 100)) : 0;
  return <div className={styles.homeworkProgressLine}>
    <span className="hwbar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={complete ? total : done}>
      <i style={{ width: `${width}%` }} />
    </span>
    <span>{t("cls.hwLeft", { n: remaining })}</span>
  </div>;
}

export function HomeworkPlaque({ date, title, status, tone, done, total, remaining, action }: {
  date: string; title: string; status: string; tone: string; done: number; total: number; remaining: number;
  action?: ReactNode;
}) {
  const { t } = useT();
  return <div className={styles.homeworkPlaque}>
    <span className={styles.homeworkPlaqueDate}>{date}</span>
    <span className={`pill ${tone}`}>{status}</span>
    <strong className={styles.homeworkPlaqueTitle}>{title}</strong>
    {action && <div className={styles.homeworkPlaqueAction}>{action}</div>}
    {total > 0 && <HomeworkProgressLine done={done} total={total} remaining={remaining} label={t("cls.hwTimelineTitle")} />}
  </div>;
}

export function StudentHomeworkSummary({ entry, history, currentLesson, currentStudent, historyFrom, preview, navigate }: {
  entry?: HomeworkHistoryEntry;
  history: HomeworkHistoryEntry[];
  currentLesson: string;
  currentStudent: string;
  historyFrom?: string;
  preview?: boolean;
  navigate: (href: string) => void;
}) {
  const { t, lang } = useT();
  const [open, setOpen] = useState(false);
  const others = history.filter((item) => item.sid === currentStudent && item.id !== currentLesson);
  const outstanding = others.filter(item => item.remaining > 0 || item.needsRevision || (item.optional && item.optional.done < item.optional.total));
  const otherLinks = others.filter(item => !outstanding.includes(item));
  const renderLink = (item: HomeworkHistoryEntry) => {
    const href = homeworkHistoryLink(item.id, historyFrom, undefined, preview);
    return <Link key={item.id} href={href} prefetch={false}
      onNavigate={(event) => { event.preventDefault(); navigate(href); setOpen(false); }}>
      <span className={styles.homeworkPlaqueDate}>{item.longDate ?? item.date}</span>
      <span className={`pill ${homeworkHistoryTone(item)}`}>{homeworkHistoryStatusText(item, t, lang)}</span>
      <strong className={styles.homeworkPlaqueTitle}>{item.title}</strong>
      {item.total > 0 && <HomeworkProgressLine done={item.done} total={item.total} remaining={item.remaining} label={item.title} />}
    </Link>;
  };
  if (!entry && !others.length) return null;
  return <div className={styles.studentHomeworkSummary}>
    {entry && <HomeworkPlaque
      date={entry.longDate ?? entry.date}
      title={entry.title}
      status={homeworkHistoryStatusText(entry, t, lang)}
      tone={homeworkHistoryTone(entry)}
      done={entry.done}
      total={entry.total}
      remaining={entry.remaining}
    />}
    {!!outstanding.length && <nav className={styles.homeworkOtherList} aria-label={lang === "ru" ? "Незавершённые домашние задания" : "Unfinished homework"}>
      <strong>{lang === "ru" ? "Незавершённые домашние задания" : "Unfinished homework"}</strong>
      {outstanding.map(renderLink)}
    </nav>}
    {!!otherLinks.length && <>
      <div className={styles.homeworkOtherRow}>
        <button type="button" className="btn plain sm" aria-expanded={open} aria-controls="student-homework-other" onClick={() => setOpen((value) => !value)}>
          {t("cls.hwOther")}
        </button>
      </div>
      {open && <nav id="student-homework-other" className={styles.homeworkOtherList} aria-label={t("cls.hwOther")}>
        {otherLinks.map(renderLink)}
      </nav>}
    </>}
  </div>;
}
