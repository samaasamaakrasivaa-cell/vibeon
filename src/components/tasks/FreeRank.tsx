"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { maxOwn, maxText, rankItems, validRanking, type Ranking } from "@/lib/tasks/free-columns";
import { useSlot, useTaskRole } from "./store";
import type { TaskData } from "./TaskView";
import styles from "./FreeColumns.module.css";

export function FreeRank({ task }: { task: TaskData }) {
  const ru = useT().lang === "ru";
  const teacher = useTaskRole() === "teacher";
  const initial = rankItems(task.content);
  const [saved, set] = useSlot<Ranking | null>(task.id, "place", null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [error, setError] = useState(false);
  const [message, say] = useState("");
  if (initial.length < 2 || initial.length > 1000)
    return <p>{ru ? "Введите от 2 до 1000 вариантов" : "Enter 2 to 1000 ideas"}</p>;
  if (saved && !validRanking(initial.length, saved))
    return <p role="alert">{ru ? "Ответ другой версии" : "Different version"}</p>;
  const p: Ranking = saved ?? { order: initial.map((_, i) => i), own: [], draft: null, finished: false };
  const { order, own, draft } = p;
  const items = [...initial, ...own];
  const firstOwn = initial.length;
  const locked = teacher || saved?.finished;
  function update(next: Ranking) {
    if (locked) return;
    if (!validRanking(firstOwn, next)) {
      setError(true);
      return;
    }
    setError(false);
    set(next);
  }
  function save() {
    if (!draft?.text.trim()) return;
    const value = draft.text.trim();
    update({
      ...p,
      draft: null,
      order: draft.index === null ? [...order, items.length] : order,
      own: draft.index === null ? [...own, value] : own.map((v, i) => (i === draft.index ? value : v)),
    });
  }
  function remove(id: number) {
    if (id < firstOwn || draft) return;
    update({
      ...p,
      own: own.filter((_, i) => i + firstOwn !== id),
      order: order.filter((n) => n !== id).map((n) => (n > id ? n - 1 : n)),
    });
  }
  function move(from: number, to: number) {
    if (locked || from < 0 || from === to || to < 0 || to >= items.length) return;
    const next = order.slice();
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    update({ ...p, order: next });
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
            <span>
              {id >= firstOwn && <small>{ru ? "Свой вариант" : "Own idea"} · </small>}
              {items[id]}
              {id >= firstOwn && !locked && !draft && (
                <span className={styles.edit}>
                  <button
                    type="button"
                    aria-label={(ru ? "Изменить · " : "Edit · ") + items[id]}
                    onClick={() => update({ ...p, draft: { index: id - firstOwn, text: items[id] } })}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    aria-label={(ru ? "Удалить · " : "Delete · ") + items[id]}
                    onClick={() => remove(id)}
                  >
                    ×
                  </button>
                </span>
              )}
            </span>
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
      {draft &&
        (locked ? (
          <small>
            {ru ? "Черновик" : "Draft"} · {draft.text}
          </small>
        ) : (
          <div className={styles.composer}>
            <input
              autoFocus
              className="input"
              aria-label={ru ? "Свой пункт" : "Your item"}
              maxLength={maxText}
              value={draft.text}
              onChange={(e) => update({ ...p, draft: { ...draft, text: e.target.value } })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  save();
                }
              }}
            />
            <button type="button" className="btn sm tinted" disabled={!draft.text.trim()} onClick={save}>
              {draft.index === null ? (ru ? "Добавить" : "Add") : ru ? "Сохранить" : "Save"}
            </button>
            <button type="button" className="btn sm" onClick={() => update({ ...p, draft: null })}>
              {ru ? "Отмена" : "Cancel"}
            </button>
          </div>
        ))}
      {!locked && !draft && own.length < maxOwn && (
        <div>
          <button
            type="button"
            className="btn tinted sm"
            onClick={() => update({ ...p, draft: { index: null, text: "" } })}
          >
            {ru ? "+ Свой пункт" : "+ Your item"}
          </button>
        </div>
      )}
      {error && <p role="alert">{ru ? "Сократите текст" : "Shorten your item"}</p>}
      <span role="status" className="sr-only">
        {message}
      </span>
      {!locked && (
        <div>
          <button
            className="btn primary"
            type="button"
            disabled={!!draft}
            onClick={() => update({ ...p, finished: true })}
          >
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
