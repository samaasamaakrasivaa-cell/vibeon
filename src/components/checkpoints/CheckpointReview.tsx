"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { confirmCheckpoint } from "@/lib/checkpoints/actions";
import { pointMark, type checkpointResult, type Marks } from "@/lib/checkpoints/definition";
import type { CheckpointLanguage } from "@/lib/checkpoints/language";
import { CheckpointResponseLanguage } from "./CheckpointResponseLanguage";

type Result = ReturnType<typeof checkpointResult>;

export function CheckpointTopics({ topics }: { topics: Result["topics"] }) {
  return topics.length > 0 && <ul className="list m-0 p-0">
    {topics.map(topic => <li className="row" key={topic.topic}><span className="grow">{topic.topic}</span><b>{topic.correct} / {topic.total}</b></li>)}
  </ul>;
}

export function CheckpointReview({ id, result, published, language }: {
  id: string; result: Result; published: boolean; language?: Record<string, CheckpointLanguage>;
}) {
  const [marks, setMarks] = useState<Marks>({});
  const [points, setPoints] = useState<Record<string, { max: string; score: string }>>({});
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  const input: Marks = { ...marks };
  let canPublish = true;
  for (const row of result.rows) {
    const change = points[row.id];
    if (!change) {
      if (row.score === null) canPublish = false;
      continue;
    }
    const parsed = pointMark.safeParse({ max: Number(change.max), score: Number(change.score) });
    if (!change.score.trim() || !parsed.success) canPublish = false;
    else input[row.id] = parsed.data;
  }
  return <div className="flex flex-col gap-3">
    <section className="card">
      <h2 className="mt-0">{published ? "Результат опубликован" : "Проверка среза"}</h2>
      {!published && <p className="muted mt-0">{result.pending ? "Оцените открытые ответы и опубликуйте результат." :
        "Проверьте ответы и опубликуйте результат. Он появится у ученика во вкладке «Тесты» раздела «Мой прогресс»."}</p>}
      {!result.pending && <>
        <p className="mt-0">Баллы · {result.correct} / {result.total}</p>
        <CheckpointTopics topics={result.topics} />
      </>}
    </section>
    {result.rows.map(row => {
      const right = typeof marks[row.id] === "boolean" ? marks[row.id] : row.right;
      const fields = points[row.id] ?? { max: row.score === null ? "" : String(row.max), score: row.score === null ? "" : String(row.score) };
      const edit = (name: "max" | "score", value: string) =>
        setPoints(current => ({ ...current, [row.id]: { ...fields, ...current[row.id], [name]: value } }));
      return <section className="card" key={row.id}>
        <p className="muted m-0">{row.stage}{!row.graded ? " · тренировка вне зачёта" : ""}{row.topic ? ` · ${row.topic}` : ""}</p>
        {row.context && <p className="small muted mb-0 italic">{row.context}</p>}
        <p className="font-semibold">{row.question}</p>
        <p>{row.unknown ? "Не знаю" : row.recording ? "Голосовой ответ" : row.value || "Пропущено"}
          {!row.manual && (row.graded ? (right ? " · Зачтено" : " · 0 баллов") : (right ? " · Верно" : " · Требует исправления"))}</p>
        {row.answered && ["open", "essay", "record"].includes(row.type) && <CheckpointResponseLanguage id={id} itemId={row.id}
          recording={row.recording} answer={row.value} initial={language?.[row.id]} />}
        {row.expected && <p className="small">Ответ по ключу · {row.expected}</p>}
        {row.key && <p className="small">Ключ для преподавателя · {row.key}</p>}
        {row.first && row.first !== row.value && <p className="small muted">Первый ответ · {row.first}</p>}
        {row.manual ? <div className="grid gap-3 sm:grid-cols-2 mt-3">
          <label className="field">Максимальный балл
            <input className="input" type="number" min="0.01" max="1000" step="0.01" inputMode="decimal" value={fields.max}
              disabled={pending} onChange={event => edit("max", event.target.value)} />
          </label>
          <label className="field">Балл ученика
            <input className="input" type="number" min="0" max={fields.max || undefined} step="0.01" inputMode="decimal"
              value={fields.score} readOnly={!row.answered} disabled={pending} onChange={event => edit("score", event.target.value)} />
          </label>
          {points[row.id] && (!fields.score.trim() || !pointMark.safeParse({ max: Number(fields.max), score: Number(fields.score) }).success) &&
            <p className="small muted sm:col-span-2 m-0">Укажите максимум больше нуля и балл от нуля до максимума.</p>}
        </div> : row.answered && <label className="field">
          <span>Решение преподавателя</span>
          <select className="select" value={right === null ? "" : String(right)} disabled={pending}
            onChange={event => setMarks(current => ({ ...current, [row.id]: event.target.value === "true" }))}>
            {right === null && <option value="" disabled>Поставить балл</option>}
            <option value="true">Зачесть</option><option value="false">Не зачесть</option>
          </select>
        </label>}
      </section>;
    })}
    {error && <p className="alert" role="alert">{error}</p>}
    <button className="btn primary self-start" disabled={pending || !canPublish} onClick={() => start(async () => {
      try {
        const response = await confirmCheckpoint(id, input);
        if (response.error) return setError(response.error);
        setMarks({}); setPoints({}); setError(""); router.refresh();
      } catch { setError("Не удалось сохранить оценки. Попробуйте ещё раз."); }
    })}>Сохранить и опубликовать результат</button>
  </div>;
}
