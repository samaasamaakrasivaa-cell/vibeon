"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { rankItems, validRanking, type Ranking } from "@/lib/tasks/free-columns";
import { useSlot, useTaskRole } from "./store";
import type { TaskData } from "./TaskView";
import styles from "./FreeColumns.module.css";

export function FreeRank({ task }: { task: TaskData }) {
  const ru = useT().lang === "ru";
  const teacher = useTaskRole() === "teacher";
  const items = rankItems(task.content);
  const [saved, set] = useSlot<Ranking | null>(task.id, "place", null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [message, say] = useState("");
  if (items.length < 2 || items.length > 1000)
    return <p>{ru ? "Введите от 2 до 1000 вариантов" : "Enter 2 to 1000 ideas"}</p>;
  if (saved && !validRanking(items.length, saved))
    return <p role="alert">{ru ? "Ответ другой версии" : "Different version"}</p>;
  const order = saved?.order ?? items.map((_, i) => i);
  const locked = teacher || saved?.finished;
  function move(from: number, to: number) {
    if (locked || from === to || to < 0 || to >= items.length) return;
    const next = order.slice();
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    set({ order: next, finished: false });
    say((ru ? "Место " : "Position ") + (to + 1) + " · " + items[item]);
  }
  return (
    <div className={styles.board}>
      <div className="small">
        {ru ? "Без оценки" : "Ungraded"} ·{" "}
        {saved?.finished
          ? ru
            ? "Завершено"
            : "Finished"
          : teacher
            ? saved
              ? ru
                ? "Черновик"
                : "Draft"
              : ru
                ? "Исходный список · ответа пока нет"
                : "Original list · no response yet"
            : ru
              ? "Перетащите варианты или используйте стрелки. Расположите варианты по заданному критерию."
              : "Drag or use the arrows. Rank from highest to lowest."}
      </div>
      <ol className={styles.ranking}>
        {order.map((id, i) => (
          <li
            key={id}
            draggable={!locked}
            data-over={over === i}
            onDragStart={(e) => {
              e.dataTransfer.setData("text/plain", String(id));
              setDrag(id);
            }}
            onDragOver={(e) => {
              if (drag !== null) {
                e.preventDefault();
                setOver(i);
              }
            }}
            onDragEnd={() => {
              setDrag(null);
              setOver(null);
            }}
            onDrop={(e) => {
              if (drag !== null) {
                e.preventDefault();
                move(order.indexOf(drag), i);
                setDrag(null);
                setOver(null);
              }
            }}
          >
            <b>{i + 1}</b>
            <span>{items[id]}</span>
            {!locked && (
              <div>
                {[-1, 1].map((delta) => {
                  const blocked = i + delta < 0 || i + delta >= items.length;
                  return (
                    <button
                      type="button"
                      className="btn tinted"
                      key={delta}
                      aria-disabled={blocked}
                      aria-label={(delta < 0 ? (ru ? "Выше" : "Up") : ru ? "Ниже" : "Down") + " · " + items[id]}
                      onClick={() => move(i, i + delta)}
                    >
                      {delta < 0 ? "↑" : "↓"}
                    </button>
                  );
                })}
              </div>
            )}
          </li>
        ))}
      </ol>
      <span role="status" className="sr-only">
        {message}
      </span>
      {!locked && (
        <div>
          <button className="btn primary" type="button" onClick={() => set({ order, finished: true })}>
            {ru ? "Завершить ранжирование" : "Finish ranking"}
          </button>
          <div className="small">
            {ru
              ? "После завершения порядок нельзя изменить в этой попытке."
              : "Finishing locks this order for this attempt."}
          </div>
        </div>
      )}
    </div>
  );
}
