"use client";

import Link from "next/link";
import { useLayoutEffect, useMemo, useRef } from "react";
import { useT } from "@/lib/i18n/client";
import type { HwState } from "@/lib/homework";
import { Icon } from "../Icon";
import styles from "./ClassRoom.module.css";

export type HomeworkHistoryEntry = {
  id: string;
  slotId: string | null;
  sid: string;
  title: string;
  course?: string;
  date: string;
  longDate?: string;
  optional?: {total:number;done:number}; blocked?: number; practice?:number;
  done: number;
  total: number;
  remaining: number;
  state: HwState;
  needsRevision: boolean;
};

const stateStyle = { checked: "green", review: "orange", partial: "blue", notdone: "grey" };
const stateLabel = {
  checked: "cls.hwTimelineDone", review: "hwT.review", partial: "cls.hwTimelineInProgress", notdone: "cls.hwTimelineNotStarted",
} as const;

const submitted = (entry: HomeworkHistoryEntry) => entry.total > 0 && !entry.remaining && !entry.blocked;

export function homeworkHistoryTone(entry: HomeworkHistoryEntry) {
  if (entry.needsRevision) return "orange";
  if (!entry.total) return "grey";
  return stateStyle[entry.state];
}

export function homeworkHistoryStatusText(entry: HomeworkHistoryEntry, t: ReturnType<typeof useT>["t"], lang: string) {
  if (entry.needsRevision) return t("cls.hwHistoryRevision");
  if (entry.blocked && !entry.remaining) return lang === "ru" ? "Проверить задание" : "Check exercise";
  if (!entry.total && entry.optional?.total) return lang === "ru" ? "По желанию" : "Optional";
  if (!entry.total && entry.practice) return t("stl.hwPractice");
  if (!entry.total) return t("cls.hwTimelineAssigned");
  return t(stateLabel[entry.state]);
}

export function homeworkHistoryLink(lessonId: string, historyFrom?: string, learner?: string, preview?: boolean) {
  const search = new URLSearchParams({ tab: "homework" });
  if (historyFrom) search.set("historyFrom", historyFrom);
  if (learner) search.set("learner", learner);
  if (preview) search.set("preview", "student");
  return `/class/${lessonId}?${search}`;
}

export function HomeworkTimeline({ history, members, learner, selectLearner, currentLesson, currentStudent, historyFrom, navigate, preview }: {
  history: HomeworkHistoryEntry[];
  members?: { sid: string; name: string }[];
  learner?: string;
  selectLearner: (sid: string) => void;
  currentLesson: string;
  currentStudent: string;
  historyFrom?: string;
  preview?: boolean;
  navigate: (href: string) => void;
}) {
  const { t, lang } = useT();
  const group = !!members && !learner;
  const entries = useMemo(() => {
    const rows = new Map<string, HomeworkHistoryEntry[]>();
    for (const entry of history) {
      if (learner && learner !== entry.sid) continue;
      const key = group ? entry.slotId ?? entry.id : entry.id;
      const row = rows.get(key);
      if (row) row.push(entry);
      else rows.set(key, [entry]);
    }
    return [...rows.values()];
  }, [group, history, learner]);
  const actionable = useMemo(() => group ? [] : entries.map(([entry]) => entry).filter((entry) => entry.total > 0), [group, entries]);
  const listRef = useRef<HTMLElement>(null);
  const scrollable = entries.length > 3;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !scrollable) return;
    const first = Array.from(list.children).slice(0, 3);
    const size = () => {
      const height = first[2].getBoundingClientRect().bottom - first[0].getBoundingClientRect().top;
      list.style.setProperty("--homework-history-list-height", `${Math.ceil(height)}px`);
    };
    size();
    const observer = new ResizeObserver(size);
    first.forEach((card) => observer.observe(card));
    return () => {
      observer.disconnect();
      list.style.removeProperty("--homework-history-list-height");
    };
  }, [entries, scrollable]);
  useLayoutEffect(() => {
    const list = listRef.current;
    const selected = list?.querySelector('[aria-current="page"]');
    if (!scrollable || !list || !selected) return;
    const bounds = list.getBoundingClientRect();
    const row = selected.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
  }, [currentLesson, learner, scrollable]);
  return (
    <section id="homework-assignment-history" className={`${styles.sideCard} ${styles.homeworkHistory}`} aria-labelledby="homework-timeline-title">
      <h2 id="homework-timeline-title"><Icon name="home" size="sm" />{t("cls.hwTimelineTitle")}</h2>
      {!!members?.length && <label className={styles.homeworkLearner}>
        {t("cls.hwTimelineLearner")}
        <select className="input" value={learner ?? ""} onChange={(event) => selectLearner(event.target.value)}>
          <option value="">{t("cls.hwTimelineGroup")}</option>
          {members.map(({ sid, name }) => <option key={sid} value={sid}>{name}</option>)}
        </select>
      </label>}
      {!!actionable.length && <p className="small muted m-0">{t("cls.hwTimelineSummary", { n: actionable.filter((entry) => submitted(entry)).length, total: actionable.length })}</p>}
      {entries.length ? <nav ref={listRef}
        className={`${styles.homeworkHistoryList} ${scrollable ? styles.homeworkHistoryScrollable : ""}`}
        aria-labelledby="homework-timeline-title" tabIndex={scrollable ? 0 : undefined}>
        {entries.map((lessons) => {
          const entry = lessons.find((lesson) => lesson.sid === currentStudent) ?? lessons[0];
          const counted = lessons.filter((lesson) => lesson.total > 0);
          const done = counted.filter(submitted).length;
          const state = group
            ? counted.some((lesson) => lesson.state === "review") ? "review" : counted.length > 0 && done === counted.length ? "checked" : counted.some((lesson) => lesson.state !== "notdone") ? "partial" : "notdone"
            : entry.state;
          const label = !group && entry.needsRevision ? "cls.hwHistoryRevision" : counted.length ? stateLabel[state] : "cls.hwTimelineAssigned";
          const selected = lessons.some((lesson) => lesson.id === currentLesson);
          const href = homeworkHistoryLink(entry.id, historyFrom, learner, preview);
          return (
            <Link key={lessons[0].id} href={href} prefetch={false} aria-current={selected ? "page" : undefined}
              onNavigate={(event) => { event.preventDefault(); navigate(href); }}>
              <span className={styles.homeworkHistoryDate}>{entry.date}</span>
              <span className={`pill ${styles.homeworkHistoryStatus} ${!group && entry.needsRevision ? "orange" : counted.length ? stateStyle[state] : "grey"}`}>
                {counted.length>0 && state === "checked" && !entry.needsRevision && <Icon name="check" size="sm" />}
                {entry.blocked && !entry.remaining ? lang==="ru"?"Проверить задание":"Check exercise" : !counted.length && entry.optional?.total ? lang==="ru"?"По желанию":"Optional" : !counted.length && entry.practice ? t("stl.hwPractice") : t(label)}
              </span>
              <b className={styles.homeworkHistoryTitle}>{entry.title}</b>
              {!!entry.course && entry.course !== entry.title && <span className={`muted ${styles.homeworkHistoryCourse}`}>{entry.course}</span>}
              {!group && !!entry.optional?.total && <span className="small muted">{lang==="ru"?"По желанию":"Optional"} · {entry.optional.done}/{entry.optional.total}</span>}
              {counted.length > 0 && <span className={`small muted ${styles.homeworkHistoryProgress}`}>
                {group ? t("cls.hwTimelineGroupProgress", { n: done, total: counted.length, left: counted.length - done })
                  : entry.remaining > 0
                    ? t("cls.hwTimelineRemaining", { n: entry.remaining, total: entry.total })
                    : t("cls.hwTimelineExerciseProgress", { n: entry.done, total: entry.total })}
              </span>}
            </Link>
          );
        })}
      </nav> : <p className="small muted m-0">{t("cls.hwTimelineEmpty")}</p>}
    </section>
  );
}
