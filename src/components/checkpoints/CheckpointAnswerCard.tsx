"use client";

import type { ReactNode } from "react";
import type { checkpointResult } from "@/lib/checkpoints/definition";
import { checkpointTopicHint } from "@/lib/checkpoints/topic-hints";
import { useT } from "@/lib/i18n/client";
import { safeRichHtml } from "@/lib/tasks/rich-html";
import { Icon } from "../Icon";

export type CheckpointAnswer = Omit<ReturnType<typeof checkpointResult>["rows"][number], "key" | "first" | "recording" | "automatic" | "multiScores">;

export function CheckpointAnswerCard({ row, number, audio, actions, children, duration, topicReview = false }: {
  topicReview?: boolean;
  row: CheckpointAnswer; number: number; audio?: ReactNode; actions?: ReactNode; children?: ReactNode; duration?: string;
}) {
  const { t, lang } = useT();
  const showPoints = row.manual || row.type === "test-multi";
  const partial = row.score !== null && row.score > 0 && row.score < row.max;
  const status = !row.answered ? "st.checkpointSkipped" : partial ? "st.checkpointPartial" :
    row.right === null ? "st.checkpointUnmarked" :
    row.right ? (row.graded ? "st.checkpointCorrect" : "st.checkpointPracticeCorrect") :
      (row.graded ? "st.checkpointIncorrect" : "st.checkpointPracticeIncorrect");
  const tone = partial ? "partial" : row.right === null ? "" : row.right ? "ok" : "bad";
  const given = row.unknown ? t("pl.dontKnow") : row.type === "record" && row.answered
    ? (lang === "ru" ? "Голосовой ответ записан" : "Voice answer recorded")
    : row.value || t("pl.noAnswer");

  const sameAsKey = topicReview && !row.manual && row.type !== "test-multi" && row.answered && row.right === false && row.value === row.expected;
  const needsHint = topicReview && !sameAsKey && !row.manual && !row.explanation && !row.rule;
  const hint = needsHint
    ? checkpointTopicHint(row.questionTopic, row.expected, lang) : undefined;
  const ru = lang === "ru";
  return <li className={`plans checkpoint-answer ${tone}`}>
    <div className="pranswer-line">
      <div className="grow flex min-w-0 items-start gap-2">
        <span className="plnum">{number}</span>
        <Icon name={partial ? "pencil" : row.right === null ? "clock" : row.right ? "check" : "close"} size="sm" />
        <div className="grow min-w-0">
          {row.context && <p className="small muted m-0 italic">{row.context}</p>}
          {row.type !== "test-multi" && <div className="checkpoint-question-prompt" dangerouslySetInnerHTML={{ __html: safeRichHtml(row.question) }} />}
          {topicReview && row.choices && <ul className="pl-4 my-1">
            {row.choices.map((option, i) => <li key={i}>{option}</li>)}
          </ul>}
          {topicReview && !audio && <dl className="small grid gap-2 my-2 whitespace-pre-wrap">
            <div>
              <dt className="muted">{ru ? "Ответ ученика" : "Student answer"}</dt>
              <dd className="m-0">{given}</dd>
            </div>
            {row.expected && <div>
              <dt className="muted">{ru ? "Правильный ответ" : "Correct answer"}</dt>
              <dd className="m-0 font-semibold text-[var(--ok-text)]">{row.expected}</dd>
            </div>}
          </dl>}
          {!topicReview && !audio && <div className="small mt-1 checkpoint-answer-text [white-space:pre-wrap]">
            {row.right || !row.expected ? <b>{given}</b> : <><s className="muted">{given}</s> → <b>{row.expected}</b></>}
          </div>}
          {audio}
          {row.questionTopic && <p className="small muted m-0 mt-1">{row.questionTopic}</p>}
          {row.right === false && row.explanation && <div className="small mt-2">
            <strong>{lang === "ru" ? "Почему так" : "Why this is the answer"}</strong>
            <div className="checkpoint-question-prompt" dangerouslySetInnerHTML={{ __html: safeRichHtml(row.explanation) }} />
          </div>}
          {row.right === false && row.rule && <details open={topicReview} className="small mt-2">
            <summary>{lang === "ru" ? "Правило для повторения" : "Rule to review"}</summary>
            <div className="checkpoint-question-prompt" dangerouslySetInnerHTML={{ __html: safeRichHtml(row.rule) }} />
          </details>}
          {sameAsKey && <p className="small mt-2 mb-0">{ru
            ? "Ответ совпадает с ключом, но преподаватель его не зачёл."
            : "The answer matches the key, but the teacher did not award credit."}</p>}
          {needsHint && (hint ?
            <div className="small mt-2">
              <strong>{ru ? "Подсказка по теме" : "Topic tip"}</strong>
              <p className="m-0">{hint}</p>
            </div> :
            <p className="small muted mt-2 mb-0">{ru ? "В задании нет пояснения к ответу." : "This question has no answer explanation."}</p>)}
          <div className={showPoints || !row.answered ? "small mt-1 flex flex-wrap items-baseline gap-2" : "sr-only"}>
            <span>{t(status)}</span>
            {showPoints && row.graded && row.score !== null && <b>{row.score} / {row.max}</b>}
          </div>
          {children}
        </div>
      </div>
      {(actions || duration) && <div className="checkpoint-answer-side">
        {actions && <div className="pranswer-actions noprint">{actions}</div>}
        {duration && <span className="checkpoint-answer-time">{duration}</span>}
      </div>}
    </div>
  </li>;
}
