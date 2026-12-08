"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { CheckpointAnswerCard, type CheckpointAnswer } from "./CheckpointAnswerCard";

export type PublishedCheckpointAnswer = CheckpointAnswer & { audio?: string };

export function CheckpointStudentAnswers({ rows }: { rows: PublishedCheckpointAnswer[] }) {
  const { t } = useT();
  const [errorsOnly, setErrorsOnly] = useState(false);
  const stages = new Map<number, { row: PublishedCheckpointAnswer; number: number }[]>();
  rows.forEach((row, index) => {
    if (errorsOnly && row.right !== false) return;
    const entries = stages.get(row.stageIndex) ?? [];
    entries.push({ row, number: index + 1 });
    stages.set(row.stageIndex, entries);
  });

  return <section className="flex flex-col gap-3" aria-labelledby="checkpoint-answers-title">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="m-0" id="checkpoint-answers-title">{t("pl.answers")}</h2>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`btn sm ${errorsOnly ? "secondary" : "primary"}`} aria-pressed={!errorsOnly}
          onClick={() => setErrorsOnly(false)}>{t("st.checkpointAllQuestions")}</button>
        <button type="button" className={`btn sm ${errorsOnly ? "primary" : "secondary"}`} aria-pressed={errorsOnly}
          onClick={() => setErrorsOnly(true)}>{t("st.checkpointErrorsOnly")}</button>
      </div>
    </div>
    {errorsOnly && !stages.size && <p className="card m-0" role="status">{t("st.checkpointNoErrors")}</p>}
    {[...stages].map(([stage, entries]) => <section key={stage} className="flex flex-col gap-2">
      <h3 className="m-0">{entries[0].row.stage}</h3>
      {!entries[0].row.graded && <span className="pill violet self-start">{t("st.checkpointPractice")}</span>}
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {entries.map(({ row, number }) => <CheckpointAnswerCard key={row.id} row={row} number={number}
          audio={row.audio ? <audio controls preload="none" src={row.audio} className="w-full mt-2"
            aria-label={t("st.checkpointYourAnswer")} /> : undefined} />)}
      </ol>
    </section>)}
  </section>;
}
