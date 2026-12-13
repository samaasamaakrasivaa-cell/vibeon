"use client";

import type { checkpointQuestionTopics } from "@/lib/checkpoints/definition";
import { useT } from "@/lib/i18n/client";

export function CheckpointTopics({ topics }: { topics: ReturnType<typeof checkpointQuestionTopics> }) {
  const { t } = useT();
  if (!topics.length) return null;
  return <>
    <table className="prtbl checkpoint-topic-table">
      <thead><tr>
        <th scope="col">{t("st.checkpointTopicName")}</th>
        <th scope="col">{t("st.checkpointTopicAssigned")}</th>
        <th scope="col">{t("st.checkpointTopicCorrect")}</th>
        <th scope="col">{t("st.checkpointTopicPercent")}</th>
      </tr></thead>
      <tbody>{topics.map(topic => {
        const percent = topic.pending ? null : Math.round(100 * topic.correct / topic.assigned);
        const tone = percent === null ? "" : percent >= 90 ? "strong" : percent >= 75 ? "steady" : "review";
        return <tr key={topic.topic ?? ""}>
          <th scope="row">{topic.topic ?? t("st.checkpointTopicUnset")}</th>
          <td>{topic.assigned}</td>
          <td>{topic.pending ? "—" : topic.correct}</td>
          <td>{percent === null ? "—" : <span className={`checkpoint-topic-rate ${tone}`}>{percent}%</span>}</td>
        </tr>;
      })}</tbody>
    </table>
    {topics.some(topic => topic.pending > 0) && <p className="small muted mb-0">{t("st.checkpointTopicsPending")}</p>}
  </>;
}
