"use client";

import { useId, useState } from "react";
import { checkpointTopicGroups, checkpointTopicMistakes, type checkpointQuestionTopics, type CheckpointTopicGroup } from "@/lib/checkpoints/definition";
import { useT } from "@/lib/i18n/client";
import { CheckpointAnswerCard } from "./CheckpointAnswerCard";
import { CheckpointFeedback } from "./CheckpointFeedback";
import type { ReportRow } from "./CheckpointReport";

type Report = { mistakes: { row: ReportRow; number: number }[]; print?: boolean };

function TopicRow({ item, mistakes, print, depth = 0, parent }: Report & { item: CheckpointTopicGroup; depth?: number; parent?: string }) {
  const { t, lang } = useT();
  const [expanded, setExpanded] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const panel = useId();
  const title = item.topic ?? t("st.checkpointTopicUnset");
  const path = parent ? parent + " · " + title : title;
  const percent = item.pending ? null : Math.round(100 * item.correct / item.assigned);
  const tone = percent === null ? "" : percent >= 90 ? "strong" : percent >= 75 ? "steady" : "review";
  const count = item.assigned - item.correct - item.pending;
  const clickable = !print && percent !== null && count > 0;
  const rate = percent === 100 && count ? "<100%" : percent + "%";
  const action = lang === "ru" ? showErrors ? "Скрыть ошибки" : "Показать ошибки" : showErrors ? "Hide mistakes" : "Show mistakes";
  return <>
    <tr className={depth ? "bg-[var(--surface2)] small" : ""}>
      <th scope="row">
        <div style={{ paddingInlineStart: depth * 12 }}>
          {print || !item.details.length ? <span className={depth && !item.details.length ? "font-normal" : ""}>{title}</span> :
            <button type="button" className="flex items-center gap-2 max-[380px]:gap-1 max-[380px]:text-xs w-full text-left text-[var(--accent-text)] py-2"
              aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
              <span aria-hidden="true">{expanded ? "▾" : "▸"}</span><span className="min-w-0">{title}</span>
            </button>}
        </div>
      </th>
      <td>{item.assigned}</td>
      <td>{item.pending ? "—" : item.correct}</td>
      <td>{percent === null ? "—" : clickable ?
        <button type="button" className={`checkpoint-topic-rate ${tone} min-h-8 underline underline-offset-4 aria-expanded:ring-2`}
          title={action} aria-label={`${rate} · ${action} (${count}) · ${path}`} aria-expanded={showErrors}
          aria-controls={showErrors ? panel : undefined} onClick={() => setShowErrors(value => !value)}>{rate}</button>
        : <span className={`checkpoint-topic-rate ${tone}`}>{rate}</span>}</td>
    </tr>
    {clickable && showErrors && <tr id={panel} className="bg-[var(--surface2)] noprint">
      <td colSpan={4}>
        <ol className="grid gap-2 m-0 list-none p-0" aria-label={path}>
          {checkpointTopicMistakes(mistakes, item).map(({ row, number }) =>
            <CheckpointAnswerCard key={row.id} row={row} number={number} topicReview
              audio={row.audio ? <audio controls preload="none" src={row.audio} className="w-full mt-2" aria-label={t("st.checkpointYourAnswer")} /> : undefined}>
              {row.feedback && <CheckpointFeedback feedback={row.feedback} score={row.score} max={row.max} expanded />}
            </CheckpointAnswerCard>)}
        </ol>
      </td>
    </tr>}
    {(print || expanded) && item.details.map((skill, i) =>
      <TopicRow key={i} item={skill} depth={depth + 1} parent={path} mistakes={mistakes} print={print} />)}
  </>;
}

export function CheckpointTopics({ topics, mistakes, print = false }: Report & { topics: ReturnType<typeof checkpointQuestionTopics> }) {
  const { t, lang } = useT();
  const groups = checkpointTopicGroups(topics);
  const practice = groups.filter(group => group.practice);
  const subjects = groups.filter(group => !group.practice);
  if (!topics.length) return null;
  return <>
    {!print && topics.some(topic => !topic.pending && topic.correct < topic.assigned) &&
      <p className="small muted mb-2">{lang === "ru" ? "Нажмите на подчёркнутый процент, чтобы разобрать ошибки." : "Select an underlined percentage to review mistakes."}</p>}
    <table className="prtbl checkpoint-topic-table">
      <thead><tr>
        <th scope="col">{lang === "ru" ? "Тема" : "Topic"}</th>
        <th scope="col">{t("st.checkpointTopicAssigned")}</th>
        <th scope="col">{t("st.checkpointTopicCorrect")}</th>
        <th scope="col">{t("st.checkpointTopicPercent")}</th>
      </tr></thead>
      <tbody>
        {subjects.map((topic, i) => <TopicRow key={i} item={topic} mistakes={mistakes} print={print} />)}
        {subjects.length > 0 && practice.length > 0 && <tr><th colSpan={4} className="small muted">
          {lang === "ru" ? "Практические задания" : "Practical tasks"}
        </th></tr>}
        {practice.map(topic => <TopicRow key="communication" item={topic} mistakes={mistakes} print={print} />)}
      </tbody>
    </table>
    {topics.some(topic => topic.pending > 0) && <p className="small muted mb-0">{t("st.checkpointTopicsPending")}</p>}
  </>;
}
