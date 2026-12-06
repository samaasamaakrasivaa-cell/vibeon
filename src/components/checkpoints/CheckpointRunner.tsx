"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateCheckpointAttempt } from "@/lib/checkpoints/actions";
import type { Answer, Answers, studentCards } from "@/lib/checkpoints/definition";
import { Rich } from "@/components/tasks/TaskView";

type Cards = ReturnType<typeof studentCards>;

export function CheckpointCardFields({ card, answers, onChange }: { card: Cards[number]; answers: Answers; onChange: (id: string, value: Answer) => void }) {
  return <section className="card flex flex-col gap-3">
    {card.title && <h2 className="m-0"><Rich text={card.title} /></h2>}
    {card.instructions && <Rich text={card.instructions} flow />}
    {card.help && <details><summary>Посмотреть правило</summary><Rich text={card.help} flow /></details>}
    {card.items.map(item => {
      const current = answers[item.id];
      return <div key={item.id} className="field">
        <label htmlFor={item.id}><Rich text={item.question} /></label>
        {item.options ?
          <select className="select" id={item.id} value={current?.value ?? ""} disabled={current?.unknown} onChange={event => onChange(item.id, { value: event.target.value, unknown: false })}>
            <option value="">Выбрать ответ</option>
            {item.options.map(option => <option key={option}>{option}</option>)}
          </select> :
          <textarea className="textarea" id={item.id} rows={2} maxLength={8000} value={current?.value ?? ""} disabled={current?.unknown}
            onChange={event => onChange(item.id, { value: event.target.value, unknown: false })} />}
        {card.graded && <label className="small flex items-center gap-2">
          <input type="checkbox" checked={current?.unknown ?? false} onChange={event => onChange(item.id, { value: "", unknown: event.target.checked })} />
          Не знаю
        </label>}
      </div>;
    })}
  </section>;
}

export function CheckpointRunner({ id, cards, initial, initialIndex }: { id: string; cards: Cards; initial: Answers; initialIndex: number }) {
  const router = useRouter();
  const [index, setIndex] = useState(initialIndex);
  const [answers, setAnswers] = useState(initial);
  const [started, setStarted] = useState(initialIndex > 0 || Object.keys(initial).length > 0);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const card = cards[index];
  const last = index === cards.length - 1;
  const save = (next: number, mode: "save" | "submit" = "save", exit = false) => start(async () => {
    setError("");
    try {
      const current = Object.fromEntries(card.items.flatMap(item => answers[item.id] ? [[item.id, answers[item.id]]] : []));
      const response = await updateCheckpointAttempt(id, index, current, mode, next);
      if (response.error) return setError(response.error);
      if (exit) router.push("/student/tests");
      else if (mode === "submit") router.refresh();
      else setIndex(next);
    } catch { setError("Не удалось сохранить ответы. Попробуйте ещё раз."); }
  });
  if (!started) return <section className="card">
    <h2 className="mt-0">Перед началом</h2>
    <p>Проходи срез в своём темпе. Можно сохранить ответы и продолжить позже. Если не знаешь ответ, отметь «Не знаю».</p>
    <button className="btn primary" onClick={() => setStarted(true)}>Начать</button>
  </section>;
  if (!card) return null;
  return <div className="flex flex-col gap-3">
    <p className="muted m-0">{card.stage} · {index + 1} из {cards.length}{card.graded ? "" : " · тренировка"}</p>
    <fieldset disabled={pending} className="border-0 p-0 m-0 min-w-0">
      <CheckpointCardFields card={card} answers={answers} onChange={(key, value) => setAnswers(current => ({ ...current, [key]: value }))} />
    </fieldset>
    {error && <p className="alert" role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {index > 0 && <button className="btn secondary" disabled={pending} onClick={() => save(index - 1)}>Назад</button>}
      <button className="btn plain" disabled={pending} onClick={() => save(index, "save", true)}>Сохранить и выйти</button>
      {last ? <button className="btn primary" disabled={pending} onClick={() => {
        if (window.confirm("Отправить ответы преподавателю?")) save(index, "submit");
      }}>Отправить ответы</button> : <button className="btn primary" disabled={pending} onClick={() => save(index + 1)}>Далее</button>}
    </div>
  </div>;
}
