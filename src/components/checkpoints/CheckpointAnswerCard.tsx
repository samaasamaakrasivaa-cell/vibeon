"use client";

import type { ReactNode } from "react";
import type { checkpointResult } from "@/lib/checkpoints/definition";
import { useT } from "@/lib/i18n/client";
import { safeRichHtml } from "@/lib/tasks/rich-html";
import { Icon } from "../Icon";

export type CheckpointAnswer = Omit<ReturnType<typeof checkpointResult>["rows"][number], "key" | "first" | "recording" | "automatic" | "multiScores">;

export function CheckpointAnswerCard({ row, number, audio, actions, children, duration }: {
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

  return <li className={`plans checkpoint-answer ${tone}`}>
    <div className="pranswer-line">
      <div className="grow flex min-w-0 items-start gap-2">
        <span className="plnum">{number}</span>
        <Icon name={partial ? "pencil" : row.right === null ? "clock" : row.right ? "check" : "close"} size="sm" />
        <div className="grow min-w-0">
          {row.context && <p className="small muted m-0 italic">{row.context}</p>}
          {row.type !== "test-multi" && <div className="checkpoint-question-prompt" dangerouslySetInnerHTML={{ __html: safeRichHtml(row.question) }} />}
          {!audio && <div className="small mt-1 checkpoint-answer-text [white-space:pre-wrap]">
            {row.right || !row.expected ? <b>{given}</b> : <><s className="muted">{given}</s> → <b>{row.expected}</b></>}
          </div>}
          {audio}
          {row.questionTopic && <p className="small muted m-0 mt-1">{row.questionTopic}</p>}
          {row.right === false && row.explanation && <div className="small mt-2">
            <strong>{lang === "ru" ? "Почему так" : "Why this is the answer"}</strong>
            <div className="checkpoint-question-prompt" dangerouslySetInnerHTML={{ __html: safeRichHtml(row.explanation) }} />
          </div>}
          {row.right === false && row.rule && <details className="small mt-2">
            <summary>{lang === "ru" ? "Правило для повторения" : "Rule to review"}</summary>
            <div className="checkpoint-question-prompt" dangerouslySetInnerHTML={{ __html: safeRichHtml(row.rule) }} />
          </details>}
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
