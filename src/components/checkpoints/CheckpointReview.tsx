"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { confirmCheckpoint } from "@/lib/checkpoints/actions";
import type { checkpointResult, Marks } from "@/lib/checkpoints/definition";

type Result = ReturnType<typeof checkpointResult>;

export function CheckpointTopics({ topics }: { topics: Result["topics"] }) {
  return topics.length > 0 && <ul className="list m-0 p-0">
    {topics.map(topic => <li className="row" key={topic.topic}><span className="grow">{topic.topic}</span><b>{topic.correct} / {topic.total}</b></li>)}
  </ul>;
}

export function CheckpointReview({ id, result, published }: { id: string; result: Result; published: boolean }) {
  const [marks, setMarks] = useState<Marks>({});
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  return <div className="flex flex-col gap-3">
    <section className="card">
      <h2 className="mt-0">{published ? "Результат опубликован" : "Проверка среза"}</h2>
      {!published && <p className="muted mt-0">{result.pending ? "Оцените открытые ответы и опубликуйте результат." :
        "Проверьте ответы и опубликуйте результат. Он появится у ученика во вкладке «Тесты» раздела «Мой прогресс»."}</p>}
      {!result.pending && <>
        <p className="mt-0">Верных ответов · {result.correct} / {result.total}</p>
        <CheckpointTopics topics={result.topics} />
      </>}
    </section>
    {result.rows.map(row => {
      const right = marks[row.id] ?? row.right;
      return <section className="card" key={row.id}>
        <p className="muted m-0">{row.stage}{!row.graded ? " · тренировка вне зачёта" : ""}{row.topic ? ` · ${row.topic}` : ""}</p>
        {row.context && <p className="small muted mb-0 italic">{row.context}</p>}
        <p className="font-semibold">{row.question}</p>
        <p>{row.unknown ? "Не знаю" : row.value || "Пропущено"} · {right === null ? "Ждёт проверки" : row.graded ? (right ? "Зачтено" : "0 баллов") : (right ? "Верно" : "Требует исправления")}</p>
        {row.expected && <p className="small">Ответ по ключу · {row.expected}</p>}
        {row.key && <p className="small">Ключ для преподавателя · {row.key}</p>}
        {row.first && row.first !== row.value && <p className="small muted">Первый ответ · {row.first}</p>}
        {row.value.trim() && !row.unknown && <label className="field">
          <span>Решение преподавателя</span>
          <select className="select" value={right === null ? "" : String(right)} onChange={event => setMarks(current => ({ ...current, [row.id]: event.target.value === "true" }))}>
            {right === null && <option value="" disabled>Поставить балл</option>}
            <option value="true">Зачесть</option><option value="false">Не зачесть</option>
          </select>
        </label>}
      </section>;
    })}
    {error && <p className="alert" role="alert">{error}</p>}
    <button className="btn primary self-start" disabled={pending || result.rows.some(row => row.right === null && marks[row.id] === undefined)} onClick={() => start(async () => {
      try {
        const response = await confirmCheckpoint(id, marks);
        if (response.error) return setError(response.error);
        setMarks({}); setError(""); router.refresh();
      } catch { setError("Не удалось сохранить оценки. Попробуйте ещё раз."); }
    })}>Сохранить и опубликовать результат</button>
  </div>;
}
