"use client";

import { Fragment, useState } from "react";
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

export function CheckpointTopics({ topics, print = false }: { topics: ReturnType<typeof checkpointQuestionTopics>; print?: boolean }) {
  const { t, lang } = useT();
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  if (!topics.length) return null;
  return <>
    <table className="prtbl checkpoint-topic-table">
      <thead><tr>
        <th scope="col">{lang === "ru" ? "Тема" : "Topic"}</th>
        <th scope="col">{t("st.checkpointTopicAssigned")}</th>
        <th scope="col">{t("st.checkpointTopicCorrect")}</th>
        <th scope="col">{t("st.checkpointTopicPercent")}</th>
      </tr></thead>
      <tbody>{checkpointTopicGroups(topics).map((topic, index) => {
        const open = print || !!expanded[index];
        const title = topic.topic ?? t("st.checkpointTopicUnset");
        return <Fragment key={index}>
          <tr>
            <th scope="row">{print || !topic.details.length ? title :
              <button type="button" className="flex items-center gap-2 w-full text-left text-[var(--accent-text)] py-2"
                aria-expanded={open} onClick={() => setExpanded(current => ({ ...current, [index]: !current[index] }))}>
                <span aria-hidden="true">{open ? "▾" : "▸"}</span><span className="min-w-0">{title}</span>
              </button>}</th>
            <Counts item={topic} />
          </tr>
          {open && topic.details.map(detail => <tr key={detail.topic} className="bg-[var(--surface2)] small">
            <th scope="row"><span className="block pl-4 font-normal">{detail.topic ?? t("st.checkpointTopicUnset")}</span></th>
            <Counts item={detail} />
          </tr>)}
        </Fragment>;
      })}</tbody>
    </table>
    {topics.some(topic => topic.pending > 0) && <p className="small muted mb-0">{t("st.checkpointTopicsPending")}</p>}
  </>;
}
