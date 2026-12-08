import "server-only";
import { Icon } from "@/components/Icon";
import { checkpointQuestionTopics, checkpointRecommendation } from "@/lib/checkpoints/definition";
import { getT } from "@/lib/i18n/server";
import { CheckpointStudentAnswers, type PublishedCheckpointAnswer } from "./CheckpointStudentAnswers";
import { CheckpointTopics } from "./CheckpointTopics";

export async function CheckpointStudentReport({ topic, correct, total, rows, submittedAt, timeZone, passPercent }: {
  topic: string; correct: number; total: number; rows: PublishedCheckpointAnswer[]; submittedAt: Date | null; timeZone: string; passPercent: number | null;
}) {
  const { t, lang } = await getT();
  const locale = lang === "ru" ? "ru-RU" : "en-GB";
  const formatScore = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const date = submittedAt?.toLocaleDateString(locale, { dateStyle: "long", timeZone });
  const recommendation = checkpointRecommendation(correct, total, passPercent);
  const topics = checkpointQuestionTopics(rows);

  return <>
    <section className="student-home-task student-home-placement-active student-home-checkpoint checkpoint-result-banner"
      aria-labelledby="checkpoint-result-title">
      <header className="student-home-task-head">
        <span className="student-home-task-icon" aria-hidden="true"><Icon name="target" /></span>
        <div className="student-home-checkpoint-copy">
          <p className="muted">{t("st.checkpointFinished")}</p>
          <h1 className="student-home-checkpoint-topic" id="checkpoint-result-title">{topic}</h1>
          {submittedAt && <time className="small muted" dateTime={submittedAt.toISOString()}>{date}</time>}
        </div>
      </header>
      <div className="checkpoint-result-score">
        <span>{t("st.checkpointScore")}</span>
        <strong>{t("st.checkpointOutOf", { correct: formatScore.format(correct), total: formatScore.format(total) })}</strong>
      </div>
      {recommendation && <p className="m-0">{recommendation === "passed" ? t("st.checkpointPass") :
        t("st.checkpointRetake", { percent: passPercent ?? 0 })}</p>}
      <a className="btn plwhite" href={topics.length ? "#checkpoint-topics" : "#checkpoint-answers-title"}>{t("st.checkpointViewDetails")}</a>
    </section>
    {topics.length > 0 && <section className="card scroll-mt-24" id="checkpoint-topics" aria-labelledby="checkpoint-topics-title">
      <h2 className="mt-0" id="checkpoint-topics-title">{t("st.checkpointTopics")}</h2>
      <CheckpointTopics topics={topics} />
    </section>}
    <CheckpointStudentAnswers rows={rows} />
  </>;
}
