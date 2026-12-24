"use client";

import { EgeReportText } from "../ai/EgeReportText";

import { useId, useState } from "react";
import type { Speaking4Report } from "@/lib/speaking4-review";
import styles from "./Speaking4Published.module.css";

const categories: Record<string, string> = {
  grammar: "Грамматика",
  word_order: "Порядок слов",
  vocabulary: "Лексика",
  collocation: "Сочетаемость слов",
  pronunciation: "Произношение",
  transcription: "Расшифровка",
  typo: "Опечатка",
  spelling: "Орфография",
  punctuation: "Пунктуация",
  phrasing: "Формулировка",
  register: "Регистр",
  cohesion: "Связность",
  comment: "Комментарий",
  style: "Стиль",
  task: "Выполнение задания",
};

function PublishedTranscript({ report }: { report: Speaking4Report }) {
  const [selected, select] = useState<number>();
  const noteId = useId();
  const { text } = report;
  const marks = report.marks.filter(({ start, end }) =>
    Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= text.length);
  const borders = [...new Set([0, text.length, ...marks.flatMap(({ start, end }) => [start, end])])].sort((a, b) => a - b);
  const segments = borders.slice(0, -1).map((start, index) => {
    const end = borders[index + 1];
    const notes = marks.filter((mark) => mark.start <= start && mark.end >= end)
      .sort((a, b) => (a.end - a.start) - (b.end - b.start));
    return { start, text: text.slice(start, end), notes };
  });
  const notes = segments.find(({ start }) => start === selected)?.notes ?? [];

  return <div className={`pl-annotated ${styles.transcript}`} onKeyDown={(event) => {
    if (event.key === "Escape") select(undefined);
  }}>
    <strong>{report.mode === "audio" ? "Расшифровка ответа" : "Текст ответа"}</strong>
    <div className={styles.text}>
      {segments.map(({ start, text: fragment, notes }) => notes.length
        ? <button type="button" className={`pl-error-mark ${styles.mark}`} key={start} data-category={notes[0].kind}
            data-counted={notes.some(({ countsAsError }) => countsAsError)} aria-controls={noteId} aria-pressed={selected === start}
            aria-label={`${fragment} · ${[...new Set(notes.map(({ kind }) => categories[kind] ?? "Замечание"))].join(", ")}`}
            onFocus={() => select(start)} onPointerEnter={() => select(start)} onClick={() => select(start)}>{fragment}</button>
        : <span key={start}>{fragment}</span>)}
    </div>
    <div id={noteId} aria-live="polite">
      {notes.length > 0 && <ul className={styles.notes}>
        {notes.map(({ start, end, kind, note, replacement, countsAsError }, index) => <li key={index} data-category={kind}>
          <strong>{categories[kind] ?? "Замечание"}</strong>
          {!countsAsError && <span className={styles.muted}> · без зачёта ошибки</span>}
          <div>«{text.slice(start, end)}»{replacement && replacement !== text.slice(start, end) && <> → «{replacement}»</>}</div>
          {note && <div>{note}</div>}
        </li>)}
      </ul>}
    </div>
  </div>;
}

export function Speaking4Published({ report, hideText = false }: { report: Speaking4Report; hideText?: boolean }) {
  const [lower, upper] = report.range;
  const score = report.k3===null && report.formal.includes("при сохранении К1 и К2") ? "До "+upper+" из 10" : report.estimated ? `Ориентир до ${upper}/10` : lower === upper ? `${lower} из 10` : `${lower}–${upper} из 10`;
  const criteria = [
    { label: "К1 · Решение коммуникативной задачи", score: `${report.k1}/4`, note: report.comments[0] },
    { label: "К2 · Организация высказывания", score: `${report.k2}/3`, note: report.comments[1] },
    { label: "К3 · Языковое оформление", score: report.k3 === null ? (report.estimated ? "Ориентир до " + (upper - report.k1 - report.k2) + "/3" : "Точный балл не выставлен") : `${report.k3}/3`, note: report.comments[2] },
  ];
  const sections = [
    { title: "Формальные требования", body: report.formal },
    { title: "Общий комментарий", body: report.summary },
    { title: "Обратная связь", body: report.feedback },
    { title: "Рекомендации", body: report.recommendations },
  ];
  const comments = [
    ...criteria.filter(({ note }) => note?.trim()).map(({ label, note }) => ({ title: label, body: note! })),
    ...sections.filter(({ body }) => body.trim()),
  ];

  return <section className={styles.publication} aria-label="Опубликованный разбор ЕГЭ Speaking №4">
    <div className={styles.score}>
      <strong>Баллы за работу: {score}</strong>
      <span className={styles.muted}>{report.rubricMode ? "Тренировка VibeOn" : "ЕГЭ"} · Speaking №4</span>
    </div>
    <dl className={styles.report}>
      {criteria.map(({ label, score }) => <div key={label}>
        <dt><strong>{label}</strong> · {score}</dt>
      </div>)}
    </dl>
    {comments.length > 0 && <details className={styles.criteria}>
      <summary>Посмотреть комментарии</summary>
      <dl className={styles.report}>
        {comments.map(({ title, body }) => <div key={title}>
          <dt><strong>{title}</strong></dt>
          <dd><EgeReportText text={body} /></dd>
        </div>)}
      </dl>
    </details>}
    {!hideText && report.text && <PublishedTranscript key={report.text} report={report} />}
    {report.script.trim() && <details className={styles.criteria}>
      <summary>Пример ответа</summary>
      <p className={styles.script}>{report.script}</p>
    </details>}
  </section>;
}
