import "server-only";
import { Icon } from "@/components/Icon";
import { LogoMark } from "@/components/Logo";
import type { checkpointResult } from "@/lib/checkpoints/definition";
import { getT } from "@/lib/i18n/server";

type FullResult = ReturnType<typeof checkpointResult>;
type Result = Omit<FullResult, "rows" | "pending"> & { rows: Omit<FullResult["rows"][number], "key" | "first">[] };

export async function CheckpointStudentReport({ result, submittedAt, timeZone }: {
  result: Result; submittedAt: Date | null; timeZone: string;
}) {
  const { t, lang } = await getT();
  const stages = new Map<number, Result["rows"]>();
  for (const row of result.rows) {
    const assigned = stages.get(row.stageIndex);
    if (assigned) assigned.push(row);
    else stages.set(row.stageIndex, [row]);
  }
  const date = submittedAt?.toLocaleDateString(lang === "ru" ? "ru-RU" : "en-GB", { dateStyle: "long", timeZone });

  return <>
    <article className="rpt-sheet w-full [overflow-wrap:anywhere]" aria-labelledby="checkpoint-result-title">
      <header className="rpt-head flex-wrap">
        <div className="rpt-brand"><LogoMark size={34} /><span>Vibe<b>On</b></span></div>
        <div className="rpt-meta"><b>{t("st.checkpointTitle")}</b>
          {submittedAt && <time dateTime={submittedAt.toISOString()}>{date}</time>}
        </div>
      </header>
      <div className="rpt-who flex-wrap">
        <h2 className="rpt-name m-0" id="checkpoint-result-title">{t("st.checkpointResult")}</h2>
        <div className="rpt-lvl shrink-0">
          <span>{t("st.checkpointCorrectCount")}</span>
          <b>{result.correct} / {result.total}</b>
        </div>
      </div>
      {result.topics.length > 0 && <section className="rpt-b">
        <h3>{t("st.checkpointTopics")}</h3>
        <table className="rpt-tbl">
          <tbody>{result.topics.map(topic => <tr key={topic.topic}>
            <th className="px-2 py-1 text-left font-normal" scope="row">{topic.topic}</th>
            <td className="r">{topic.correct} / {topic.total}</td>
          </tr>)}</tbody>
        </table>
      </section>}
    </article>
    <section className="flex flex-col gap-3" aria-labelledby="checkpoint-answers-title">
      <h2 className="m-0" id="checkpoint-answers-title">{t("pl.answers")}</h2>
      {[...stages].map(([stage, rows]) => <section key={stage} className="card">
        <h3 className="mt-0 mb-3">{rows[0].stage}</h3>
        <ol className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map((row, index) => {
            const skipped = !row.value.trim() || row.unknown;
            return <li key={row.id} className={`plans ${row.right ? "ok" : "bad"}`}>
              <div className="flex items-start gap-2">
                <span className="plnum" aria-hidden="true">{index + 1}</span>
                <Icon name={row.right ? "check" : "close"} size="sm" />
                <div className="grow">
                  {row.context && <p className="small muted m-0 italic">{row.context}</p>}
                  <p className="m-0">{row.question}</p>
                  {row.topic && <p className="small muted m-0">{row.topic}</p>}
                  <div className="small mt-1 flex flex-wrap items-baseline gap-x-2">
                    <span className={`pill ${row.right ? "green" : skipped ? "grey" : "red"}`}>
                      {t(row.right ? "st.checkpointCorrect" : skipped ? "st.checkpointSkipped" : "st.checkpointIncorrect")}
                    </span>
                    {row.unknown ? <span>{t("pl.dontKnow")}</span> : !skipped && <span>{t("st.checkpointYourAnswer")} <b>{row.value}</b></span>}
                  </div>
                  {!row.right && row.expected && <div className="small mt-1">{t("pl.correct")} <b>{row.expected}</b></div>}
                </div>
              </div>
            </li>;
          })}
        </ol>
      </section>)}
    </section>
  </>;
}
