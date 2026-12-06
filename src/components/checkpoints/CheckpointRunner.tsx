"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateCheckpointAttempt } from "@/lib/checkpoints/actions";
import type { Answers } from "@/lib/checkpoints/definition";
import { CheckpointStep, type StudentCard } from "./CheckpointExercise";

export function CheckpointRunner({ id, cards, initial, initialIndex }: { id: string; cards: StudentCard[]; initial: Answers; initialIndex: number }) {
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
    <CheckpointStep card={card} position={index + 1} total={cards.length} answers={answers} pending={pending}
      onChange={(key, value) => setAnswers(current => ({ ...current, [key]: value }))} />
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
