"use client";

import { useState } from "react";
import { checkpointTopicGroups, type checkpointQuestionTopics } from "@/lib/checkpoints/definition";
import { useT } from "@/lib/i18n/client";

type Topic = ReturnType<typeof checkpointTopicGroups>[number];

function Counts({ item }: { item: Omit<Topic, "details"> }) {
  const percent = item.pending ? null : Math.round(100 * item.correct / item.assigned);
  const tone = percent === null ? "" : percent >= 90 ? "strong" : percent >= 75 ? "steady" : "review";
  return <>
    <td>{item.assigned}</td>
    <td>{item.pending ? "—" : item.correct}</td>
    <td>{percent === null ? "—" : <span className={`checkpoint-topic-rate ${tone}`}>{percent}%</span>}</td>
  </>;
}

function TopicRow({ item, print, depth = 0 }: { item: Topic; print: boolean; depth?: number }) {
  const { t } = useT();
  const [expanded, setExpanded] = useState(false);
  const title = item.topic ?? t("st.checkpointTopicUnset");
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
      <Counts item={item} />
    </tr>
    {(print || expanded) && item.details.map((skill, i) =>
      <TopicRow key={i} item={skill} depth={depth + 1} print={print} />)}
  </>;
}

export function CheckpointTopics({ topics, print = false }: { topics: ReturnType<typeof checkpointQuestionTopics>; print?: boolean }) {
  const { t, lang } = useT();
  const groups = checkpointTopicGroups(topics);
  const practice = groups.filter(group => group.topic?.toLowerCase() === "communication");
  const subjects = groups.filter(group => !practice.includes(group));
  if (!topics.length) return null;
  return <>
    <table className="prtbl checkpoint-topic-table">
      <thead><tr>
        <th scope="col">{lang === "ru" ? "Тема" : "Topic"}</th>
        <th scope="col">{t("st.checkpointTopicAssigned")}</th>
        <th scope="col">{t("st.checkpointTopicCorrect")}</th>
        <th scope="col">{t("st.checkpointTopicPercent")}</th>
      </tr></thead>
      <tbody>
        {subjects.map((topic, i) => <TopicRow key={i} item={topic} print={print} />)}
        {subjects.length > 0 && practice.length > 0 && <tr><th colSpan={4} className="small muted">
          {lang === "ru" ? "Практические задания" : "Practical tasks"}
        </th></tr>}
        {practice.map(topic => <TopicRow key="communication" item={topic} print={print} />)}
      </tbody>
    </table>
    {topics.some(topic => topic.pending > 0) && <p className="small muted mb-0">{t("st.checkpointTopicsPending")}</p>}
  </>;
}
