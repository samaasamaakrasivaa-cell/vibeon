"use client";

import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { productive, splitResult } from "@/lib/checkpoints/master";
import { checkpointMistakes, checkpointQuestionTopics } from "@/lib/checkpoints/definition";
import { checkpointCardTime, checkpointDuration, checkpointOutcome, checkpointPercent, checkpointReportStats, type CheckpointTimes, type CheckpointVerdict } from "@/lib/checkpoints/report";
import { useT } from "@/lib/i18n/client";
import { printPart, toWord } from "@/lib/report-export";
import { Icon } from "@/components/Icon";
import { CheckpointAnswerCard, type CheckpointAnswer } from "./CheckpointAnswerCard";
import { PreviousAttempt, SubmitRevision, type RevisionPrompt, type SharedAttempt } from "./CheckpointRevision";
import { CheckpointFeedback } from "./CheckpointFeedback";
import type { PublishedFeedback } from "@/lib/checkpoints/feedback";
import { CheckpointTopics } from "./CheckpointTopics";

export type ReportRow = CheckpointAnswer & {
  audio?: string; feedback?: PublishedFeedback;
  practice?: { id: string; history?: SharedAttempt[]; active?: "open" | "submitted" | "published";
    retry?: { master?: boolean; prompt: RevisionPrompt; version: string } };
};
export type CheckpointReportMeta = {
  topic: string; title: string; student: string; studentHref?: string; submittedAt?: string;
  gender?: string | null; verdict?: CheckpointVerdict;
  timeZone: string; times?: CheckpointTimes; passPercent: number | null;
};

function ReportSection({ title, children, print = false }: { title: string; children: ReactNode; print?: boolean }) {
  if (print) return <section className="card"><h2 className="mt-0">{title}</h2>{children}</section>;
  return <details open className="card checkpoint-report-section">
    <summary><span>{title}</span><Icon name="chevd" size="sm" /></summary>
    <div className="checkpoint-report-section-content">{children}</div>
  </details>;
}

function TopicNames({ title, names, print }: { title: string; names: string[]; print: boolean }) {
  if (!names.length) return null;
  const list = <ul className="checkpoint-topic-names">{names.map(name => <li key={name}>{name}</li>)}</ul>;
  return print ? <section><h3>{title}</h3>{list}</section> :
    <details open className="checkpoint-nested-section"><summary>{title}</summary>{list}</details>;
}

export function CheckpointReport({ meta, rows, correct, total, pending, draft, interim, renderRow, lockFilter }: {
  meta: CheckpointReportMeta; rows: ReportRow[]; correct: number; total: number; pending?: boolean; draft?: boolean; interim?: boolean;
  lockFilter?: boolean;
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
  const split = splitResult(rows);
  const recommendation = pending || interim ? null : checkpointOutcome(correct, total, meta.passPercent, meta.verdict, split);
  const feminine = meta.gender === "f";
  const masculine = meta.gender === "m";
  const completed = ru
    ? feminine ? "Выполнила контрольный срез" : masculine ? "Выполнил контрольный срез" : "Контрольный срез выполнен"
    : "Completed the checkpoint";
  const accepted = ru ? feminine ? "Сдала" : masculine ? "Сдал" : "Сдано" : "Passed";
  const needsWork = ru ? feminine ? "Не сдала · на доработку" : masculine ? "Не сдал · на доработку" : "На доработку" : "Needs revision";
  const questions = rows.map((row, index) => ({ row, index }));
  // The teacher filters only keyed questions. Keep every manual editor mounted, including
  // ungraded writing and recordings. Final student reports retain their original errors-only view.
  const filterTheory = Boolean(renderRow);
  const errors = questions.filter(({ row }) => row.right === false && !(filterTheory && row.manual));
  const selected = errorsOnly ? questions.filter(({ row }) => row.right === false || (filterTheory && row.manual)) : questions;
  const { stages, growth, blockGrowth, strengths } = checkpointReportStats(rows);
  const topics = checkpointQuestionTopics(rows);
  const recorded = Object.values(meta.times ?? {});
  const duration = recorded.length ? checkpointDuration(recorded.reduce((a, b) => a + b, 0), lang) : undefined;
  const covered = new Set(rows.map(row => row.id.slice(0, row.id.lastIndexOf(":"))));
  const timingIncomplete = !!duration && [...covered].some(id => meta.times?.[id] === undefined);
  const fileName = `${meta.student} - ${meta.title}`;
  const errorLabel = filterTheory ? (ru ? "Ошибки в теории" : "Theory errors") : ru ? "Только ошибки" : t("st.checkpointErrorsOnly");
  const answersTitle = errorsOnly ? (filterTheory ? ru ? "Ошибки в теории и вся практика" : "Theory errors and all practice" : errorLabel) : t("st.checkpointAllQuestions");
  const draftLabel = ru ? "Предварительный результат" : "Provisional result";
  const rowsByCard = new Map<string, number>();
  for (const { row } of questions) {
    const card = row.id.slice(0, row.id.lastIndexOf(":"));
    rowsByCard.set(card, (rowsByCard.get(card) ?? 0) + 1);
  }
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
          const shared = (rowsByCard.get(row.id.slice(0, row.id.lastIndexOf(":"))) ?? 0) > 1;
          const timeLabel = ru ? shared ? "Время карточки" : "Время задания" : shared ? "Card time" : "Task time";
          const label = time === undefined ? undefined : `${timeLabel} · ${checkpointDuration(time, lang)}`;
          return interactive && renderRow ? renderRow(row, index, label) :
            <CheckpointAnswerCard key={row.id} row={row} number={index + 1} duration={label}
              audio={interactive && row.audio ? <audio controls preload="none" src={row.audio} className="w-full mt-2"
                aria-label={t("st.checkpointYourAnswer")} /> : undefined}>
              {!renderRow && row.feedback && (row.score !== null || interim) && <CheckpointFeedback feedback={row.feedback} score={row.score} max={row.max} print={!interactive} />}
              {interactive && row.practice && <div className="mt-3 grid gap-2 min-w-0 noprint">
                {!!row.practice.history?.length && <strong className="small">
                  {ru ? "Учтено" : "Counted score"} · {score.format(row.score!)} / {score.format(row.max)}
                </strong>}
                {row.practice.history?.map((prior, i) => <details key={i} className="p-3 rounded-xl bg-[var(--surface2)]">
                  <summary className="cursor-pointer font-semibold">
                    {ru ? "Попытка в истории" : "Archived attempt"} {i + 1}
                    {prior.mark && <> · {score.format(prior.mark.score)} / {score.format(prior.mark.max)}</>}
                  </summary>
                  <PreviousAttempt id={row.practice!.id} item={row.id} revision={prior} />
                </details>)}
                {row.practice.active && <a className="alink" href={"#attempt-" + row.id}>
                  {row.practice.active === "open" ? ru ? "Перейти к доработке" : "Go to revision" :
                    ru ? "Новый ответ на проверке" : "Revised answer under review"}
                </a>}
                {row.practice.retry && <SubmitRevision key={row.practice.retry.version} id={row.practice.id} item={row.id}
                  prompt={row.practice.retry.prompt} attempt={{ kind: "voluntary", master: row.practice.retry.master, score: row.score, max: row.max, version: row.practice.retry.version }} />}
              </div>}
            </CheckpointAnswerCard>;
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
  const banner = (interactive: boolean) => <section className="checkpoint-report-hero">
    <div className="checkpoint-report-identity">
      <span className="checkpoint-report-icon" aria-hidden="true"><Icon name="target" /></span>
      <div className="checkpoint-report-nameblock">
        {interactive ? <h1 className="checkpoint-report-name">
          {meta.studentHref ? <a href={meta.studentHref}>{meta.student}</a> : meta.student}
        </h1> : <h2 className="checkpoint-report-name">{meta.student}</h2>}
        <p className="checkpoint-report-caption">{completed}</p>
        <div className="checkpoint-report-topic">
          <strong>{meta.topic}</strong>
          {meta.topic !== meta.title && <span>{meta.title}</span>}
        </div>
      </div>
    </div>
    <div className="checkpoint-report-score">
      <span className="checkpoint-report-caption">{ru ? "Результат" : "Result"}</span>
      {pending ? <span>{ru ? "Ожидает оценки" : "Awaiting grading"}</span> : <>
        <strong className="checkpoint-report-percent">{checkpointPercent(correct, total, score, meta.passPercent, split)}</strong>
        {!split && <span>{t("st.checkpointOutOf", { correct: score.format(correct), total: score.format(total) })}</span>}
      </>}
      {split && <div className="grid gap-1">
        {split.theory && <span>{ru ? "Теория" : "Theory"} · {score.format(split.theory.score)} / {score.format(split.theory.max)} · {score.format(split.theory.percent)}%</span>}
        {split.practice !== null && <span>{ru ? "Практика" : "Practice"} · {score.format(split.practice)}%</span>}
        {rows.filter(r=>r.graded && productive(r)).map((r,i)=><span key={r.id}>{i+1}. {r.type==="record" ? "Speaking" : "Writing"} · {r.score==null ? "—" : score.format(r.score)+" / "+score.format(r.max)+" · "+checkpointPercent(r.score,r.max,score)}</span>)}
        {split.theory && split.practice !== null && <small>{ru ? "Теория и практика дают по 50% итога" : "Theory and practice each count for 50%"}</small>}
      </div>}
      {recommendation && <span className={`pill ${recommendation === "passed" ? "green" : "orange"} self-start`}>
        {recommendation === "passed" ? accepted : needsWork}
      </span>}
      {draft && <span className="small checkpoint-report-caption">{draftLabel}</span>}
      {date && <time className="small checkpoint-report-caption" dateTime={meta.submittedAt}>{date}</time>}
    </div>
  </section>;
  const breakdown = (print = false) => <>
    {stages.length > 0 && <section className="card min-w-0"><h2 className="mt-0">{ru ? "Результаты по блокам" : "Results by section"}</h2>
      <table className="prtbl checkpoint-topic-table"><thead><tr><th scope="col">{ru ? "Блок" : "Section"}</th>
        <th scope="col">{ru ? "Баллы" : "Points"}</th><th scope="col">%</th></tr></thead>
        <tbody>{stages.map((block, index) => <tr key={index}><th scope="row">{block.name}</th>
          <td>{block.pending ? "—" : `${score.format(block.points / 100)} / ${score.format(block.max / 100)}`}</td>
          <td>{block.pending ? "—" : checkpointPercent(block.points / 100, block.max / 100, score)}</td></tr>)}</tbody>
      </table>
    </section>}
    {topics.length > 0 && <section className="card min-w-0"><h2 className="mt-0">{t("st.checkpointTopics")}</h2>
      <CheckpointTopics mistakes={print ? [] : checkpointMistakes(rows)} topics={topics} print={print} />
    </section>}
  </>;
  const errorTopics = new Map<number, typeof growth>();
  for (const item of blockGrowth) {
    const block = errorTopics.get(item.stageIndex) ?? [];
    block.push(item);
    errorTopics.set(item.stageIndex, block);
  }
  const topicList = [...errorTopics].map(([stageIndex, items]) =>
    <section key={stageIndex}>
      <h3 className="mb-2">{items[0].stage}</h3>
      <ul className="list-none p-0 m-0 flex flex-col gap-2">
        {items.map(item => {
          const priority = item.errors * 2 >= item.count;
          return <li key={item.name} className={`checkpoint-topic-issue ${priority ? "needs-review" : "to-practise"}`}>
            <strong>{item.name}</strong>
            <span>{item.count - item.errors}/{item.count}</span>
            <small>{priority ? (ru ? "Нужно повторить" : "Needs review") : (ru ? "Стоит закрепить" : "Worth practising")}</small>
          </li>;
        })}
      </ul>
    </section>);
  const conclusions = (print: boolean) => <>
    {blockGrowth.length > 0 && <ReportSection title={ru ? "Темы с ошибками" : "Topics with errors"} print={print}>
      {topicList}
    </ReportSection>}
    <ReportSection title={ru ? "Итоговая сводка" : "Summary"} print={print}>
      <dl className="m-0"><dt className="font-semibold">{ru ? "Активное время" : "Active time"}</dt>
        <dd className="m-0 mt-1">{duration ?? (ru ? "Нет данных" : "No data")}
          {timingIncomplete && <span className="muted"> · {ru ? "замер есть не для всех заданий" : "timing is missing for some tasks"}</span>}</dd>
      </dl>
      <TopicNames print={print} title={ru ? "Темы без ошибок" : "Topics answered correctly"} names={strengths.map(item => item.name)} />
      <TopicNames print={print} title={ru ? "Темы для повторения" : "Topics to review"} names={growth.map(item => item.name)} />
    </ReportSection>
  </>;
  return <div className="flex flex-col gap-4 checkpoint-report" id={interim ? "interim" : undefined}>
    {interim && <section className="alert calm">
      <h2 className="m-0">{ru ? "Промежуточные результаты" : "Interim results"}</h2>
      <p className="m-0 mt-2">{ru ? "Проверка продолжается. Здесь показаны ответы и баллы на момент публикации. Итоговый зачёт появится после утверждения преподавателем." :
        "Review is in progress. These answers and scores reflect the last shared review. Your teacher will confirm the final result."}</p>
    </section>}
    {banner(true)}
    {!interim && downloads("report", fileName, ru ? "Скачать отчёт" : "Download report")}
    {breakdown()}
    <ReportSection title={t("pl.answers")}>
      <div className="flex flex-col gap-3">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div className="seg xs">
          <button type="button" disabled={lockFilter} aria-pressed={!errorsOnly} onClick={() => setErrorsOnly(false)}>{t("st.checkpointAllQuestions")} · {rows.length}</button>
          <button type="button" disabled={lockFilter} aria-pressed={errorsOnly} onClick={() => setErrorsOnly(true)}>{errorLabel} · {errors.length}</button>
        </div>
        {!interim && downloads("answers", `${fileName} - ${answersTitle}`, ru ? "Скачать разбор" : "Download answers")}
      </div>
      {filterTheory && errorsOnly && <p className="small muted m-0" role="status">
        {ru ? "Фильтр действует только на теорию. Все задания с ручной проверкой остаются в списке." :
          "Only theory is filtered. All manually graded tasks stay visible."}
      </p>}
      {!selected.length && errorsOnly && <p className="card m-0" role="status">{t("st.checkpointNoErrors")}</p>}
      {stageGroups(selected, true)}
      </div>
    </ReportSection>
    {conclusions(false)}
    {exportKind === "report" && <div className="checkpoint-export" ref={exportTarget}>
      {banner(false)}
      {breakdown(true)}
      <h2>{t("pl.answers")}</h2>
      {stageGroups(questions, false)}
      {conclusions(true)}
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
