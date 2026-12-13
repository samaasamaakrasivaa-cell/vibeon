"use client";

import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { checkpointQuestionTopics, checkpointRecommendation } from "@/lib/checkpoints/definition";
import { checkpointCardTime, checkpointDuration, checkpointPercent, checkpointReportStats, type CheckpointTimes } from "@/lib/checkpoints/report";
import { useT } from "@/lib/i18n/client";
import { printPart, toWord } from "@/lib/report-export";
import { Icon } from "@/components/Icon";
import { CheckpointAnswerCard, type CheckpointAnswer } from "./CheckpointAnswerCard";
import { CheckpointTopics } from "./CheckpointTopics";

export type ReportRow = CheckpointAnswer & { audio?: string };
export type CheckpointReportMeta = {
  topic: string; title: string; student: string; studentHref?: string; submittedAt?: string;
  timeZone: string; times?: CheckpointTimes; passPercent: number | null;
};

export function CheckpointReport({ meta, rows, correct, total, pending, draft, renderRow }: {
  meta: CheckpointReportMeta; rows: ReportRow[]; correct: number; total: number; pending?: boolean; draft?: boolean;
  renderRow?: (row: ReportRow, index: number, duration?: string) => ReactNode;
}) {
  const { lang, t } = useT();
  const ru = lang === "ru";
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [exportKind, setExportKind] = useState<"report" | "answers">();
  const exportTarget = useRef<HTMLDivElement>(null);
  const locale = ru ? "ru-RU" : "en-GB";
  const score = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const date = meta.submittedAt && new Date(meta.submittedAt).toLocaleString(locale, { dateStyle: "long", timeStyle: "short", timeZone: meta.timeZone });
  const recommendation = pending ? null : checkpointRecommendation(correct, total, meta.passPercent);
  const questions = rows.map((row, index) => ({ row, index }));
  const errors = questions.filter(({ row }) => row.right === false);
  const selected = errorsOnly ? errors : questions;
  const { stages, priority, polish, strengths } = checkpointReportStats(rows);
  const topics = checkpointQuestionTopics(rows);
  const recorded = Object.values(meta.times ?? {});
  const duration = recorded.length ? checkpointDuration(recorded.reduce((a, b) => a + b, 0), lang) : undefined;
  const covered = new Set(rows.map(row => row.id.slice(0, row.id.lastIndexOf(":"))));
  const timingIncomplete = !!duration && [...covered].some(id => meta.times?.[id] === undefined);
  const fileName = `${meta.student} - ${meta.title}`;
  const errorLabel = ru ? "Только ошибки" : t("st.checkpointErrorsOnly");
  const answersTitle = errorsOnly ? errorLabel : t("st.checkpointAllQuestions");
  const draftLabel = ru ? "Предварительный результат" : "Provisional result";
  const stageGroups = (entries: typeof questions, interactive: boolean) => {
    const blocks = new Map<number, typeof entries>();
    for (const entry of entries) {
      const stage = blocks.get(entry.row.stageIndex) ?? [];
      stage.push(entry);
      blocks.set(entry.row.stageIndex, stage);
    }
    return [...blocks].map(([index, stage]) => <section key={index} className="flex flex-col gap-2">
      <h3 className="m-0">{stage[0].row.stage}</h3>
      {!stage[0].row.graded && <span className="pill violet self-start">{t("st.checkpointPractice")}</span>}
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {stage.map(({ row, index }) => {
          const time = checkpointCardTime(meta.times ?? {}, row.id);
          const label = time === undefined ? undefined : `${ru ? "Время задания" : "Task time"} · ${checkpointDuration(time, lang)}`;
          return interactive && renderRow ? renderRow(row, index, label) :
            <CheckpointAnswerCard key={row.id} row={row} number={index + 1} duration={label}
              audio={interactive && row.audio ? <audio controls preload="none" src={row.audio} className="w-full mt-2"
                aria-label={t("st.checkpointYourAnswer")} /> : undefined} />;
        })}
      </ol>
    </section>);
  };
  function download(kind: "report" | "answers", format: "pdf" | "word", name: string) {
    flushSync(() => setExportKind(kind));
    try {
      if (format === "pdf") printPart(exportTarget.current, true);
      else toWord(exportTarget.current, name);
    } finally { setExportKind(undefined); }
  }
  const downloads = (kind: "report" | "answers", name: string, group: string) =>
    <div className="flex flex-wrap items-center gap-1 noprint" role="group" aria-label={group}>
      <span className="small muted mr-1">{group}</span>
      <button type="button" className="btn plain sm" onClick={() => download(kind, "pdf", name)}>
        <Icon name="dl" size="sm" />PDF
      </button>
      <button type="button" className="btn plain sm" onClick={() => download(kind, "word", name)}>
        <Icon name="dl" size="sm" />Word
      </button>
    </div>;
  const banner = (interactive: boolean) => <section className="student-home-task student-home-placement-active student-home-checkpoint checkpoint-result-banner">
    <header className="student-home-task-head">
      <span className="student-home-task-icon" aria-hidden="true"><Icon name="target" /></span>
      <div className="student-home-checkpoint-copy min-w-0">
        <p className="muted">{meta.studentHref ? (ru ? "Ученик выполнил контрольный срез" : "Student completed the checkpoint") : t("st.checkpointFinished")}</p>
        {interactive ? <h1 className="student-home-checkpoint-topic">{meta.title}</h1> : <h2 className="student-home-checkpoint-topic">{meta.title}</h2>}
        {meta.topic !== meta.title && <p className="m-0">{meta.topic}</p>}
        <div className="flex flex-wrap gap-x-3 gap-y-1 small">
          {interactive && meta.studentHref ? <a className="underline underline-offset-2" href={meta.studentHref}>{meta.student}</a> : meta.student && <strong>{meta.student}</strong>}
          {date && <time className="muted" dateTime={meta.submittedAt}>{date}</time>}
        </div>
        {draft && <span className="pill orange self-start mt-1">{draftLabel}</span>}
      </div>
    </header>
    <div className="checkpoint-result-score">
      <span>{meta.studentHref ? (ru ? "Результат" : "Result") : t("st.checkpointScore")}</span>
      {pending ? <span>{ru ? "Ожидает оценки" : "Awaiting grading"}</span> : <>
        <strong>{checkpointPercent(correct, total, score, meta.passPercent)}</strong>
        <span>{t("st.checkpointOutOf", { correct: score.format(correct), total: score.format(total) })}</span>
      </>}
      {recommendation && <p className="m-0">{meta.studentHref
      ? recommendation === "passed" ? (ru ? "Порог зачёта достигнут" : "Pass threshold reached") : (ru ? "Нужна пересдача" : "Retake required")
        : recommendation === "passed" ? t("st.checkpointPass") : t("st.checkpointRetake", { percent: meta.passPercent ?? 0 })}</p>}
    </div>
  </section>;
  const breakdown = <>
    {stages.length > 0 && <section className="card min-w-0"><h2 className="mt-0">{ru ? "Результаты по блокам" : "Results by section"}</h2>
      <table className="prtbl checkpoint-topic-table"><thead><tr><th scope="col">{ru ? "Блок" : "Section"}</th>
        <th scope="col">{ru ? "Баллы" : "Points"}</th><th scope="col">%</th></tr></thead>
        <tbody>{stages.map((block, index) => <tr key={index}><th scope="row">{block.name}</th>
          <td>{block.pending ? "—" : `${score.format(block.points / 100)} / ${score.format(block.max / 100)}`}</td>
          <td>{block.pending ? "—" : checkpointPercent(block.points / 100, block.max / 100, score)}</td></tr>)}</tbody>
      </table>
    </section>}
    {topics.length > 0 && <section className="card min-w-0"><h2 className="mt-0">{t("st.checkpointTopics")}</h2>
      <CheckpointTopics topics={topics} />
    </section>}
  </>;
  const topicList = (items: typeof priority, title: string, tone: string) => items.length > 0 &&
    <section><h3 className="mb-2">{title}</h3><ul className="list-none p-0 m-0 flex flex-col gap-2">
      {items.map(item => <li key={item.name} className={`plans ${tone} flex flex-wrap items-start justify-between gap-2`}>
        <strong>{item.name}</strong>
        <span>{ru ? "Верно" : "Correct"} · {item.count - item.errors}/{item.count}</span>
      </li>)}
    </ul></section>;
  const conclusions = <>
    {(priority.length > 0 || polish.length > 0) && <section className="card">
      <h2 className="mt-0">{ru ? "Темы с ошибками" : "Topics with errors"}</h2>
      {topicList(priority, ru ? "Разобрать в первую очередь" : "Review first", "bad")}
      {topicList(polish, ru ? "Закрепить" : "Practise again", "partial")}
    </section>}
    <section className="card">
      <h2 className="mt-0">{ru ? "Итоговая сводка" : "Summary"}</h2>
      <dl className="m-0 grid gap-2">
        <div><dt className="font-semibold">{ru ? "Активное время" : "Active time"}</dt>
          <dd className="m-0">{duration ?? (ru ? "Нет данных" : "No data")}
            {timingIncomplete && <span className="muted"> · {ru ? "замер есть не для всех заданий" : "timing is missing for some tasks"}</span>}</dd></div>
        {strengths.length > 0 && <div><dt className="font-semibold">{ru ? "Темы без ошибок" : "Topics answered correctly"}</dt>
          <dd className="m-0">{strengths.map(item => item.name).join(", ")}</dd></div>}
        {priority.length + polish.length > 0 && <div><dt className="font-semibold">{ru ? "Темы для повторения" : "Topics to review"}</dt>
          <dd className="m-0">{[...priority, ...polish].map(item => item.name).join(", ")}</dd></div>}
      </dl>
    </section>
  </>;
  return <div className="flex flex-col gap-4 checkpoint-report">
    {banner(true)}
    {downloads("report", fileName, ru ? "Скачать отчёт" : "Download report")}
    {breakdown}
    <section className="flex flex-col gap-3" aria-labelledby="checkpoint-answers-title">
      <h2 className="m-0" id="checkpoint-answers-title">{t("pl.answers")}</h2>
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div className="seg xs">
          <button type="button" aria-pressed={!errorsOnly} onClick={() => setErrorsOnly(false)}>{t("st.checkpointAllQuestions")} · {rows.length}</button>
          <button type="button" aria-pressed={errorsOnly} onClick={() => setErrorsOnly(true)}>{errorLabel} · {errors.length}</button>
        </div>
        {downloads("answers", `${fileName} - ${answersTitle}`, ru ? "Скачать разбор" : "Download answers")}
      </div>
      {!selected.length && errorsOnly && <p className="card m-0" role="status">{t("st.checkpointNoErrors")}</p>}
      {stageGroups(selected, true)}
    </section>
    {conclusions}
    {exportKind === "report" && <div className="checkpoint-export" ref={exportTarget}>
      {banner(false)}
      {breakdown}
      <h2>{t("pl.answers")}</h2>
      {stageGroups(questions, false)}
      {conclusions}
    </div>}
    {exportKind === "answers" && <div className="checkpoint-export" ref={exportTarget}>
      <p>{meta.title} · {meta.student}{date ? ` · ${date}` : ""}</p>
      {draft && <p>{draftLabel}</p>}
      <h2>{answersTitle}</h2>
      {!selected.length && errorsOnly && <p>{t("st.checkpointNoErrors")}</p>}
      {stageGroups(selected, false)}
    </div>}
  </div>;
}
