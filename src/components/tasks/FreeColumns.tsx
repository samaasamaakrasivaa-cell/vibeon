"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import {
  emptyPlacement,
  freeColumns,
  maxOwn,
  maxText,
  ready,
  validPlacement,
  type Placement,
} from "@/lib/tasks/free-columns";
import { useSlot, useTaskRole } from "./store";
import type { TaskData } from "./TaskView";
import styles from "./FreeColumns.module.css";

export function FreeColumns({ task }: { task: TaskData }) {
  const { lang } = useT();
  const ru = lang === "ru";
  const teacher = useTaskRole() === "teacher";
  const [saved, set] = useSlot<Placement | null>(task.id, "place", null);
  const [picked, pick] = useState<number | null>(null);
  const [error, setError] = useState(false);
  const layout = freeColumns(task.content);
  if (!layout) return <p>{ru ? "Добавьте названия колонок" : "Add column names"}</p>;
  if (saved && !validPlacement(layout, saved))
    return <p role="alert">{ru ? "Ответ относится к другой версии." : "This response belongs to another version."}</p>;
  const p = saved ?? emptyPlacement(layout);
  const readOnly = teacher || p.finished;
  const items = [...layout.items.map((text, i) => ({ text, to: p.targets[i] })), ...p.own];
  const selected = picked === null ? undefined : items[picked];
  const ownStart = layout.items.length;
  const update = (next: Placement) => {
    if (readOnly) return;
    if (!validPlacement(layout, next)) {
      setError(true);
      return;
    }
    setError(false);
    set(next);
  };
  const move = (to: number) => {
    if (!selected || picked === null) return;
    update({
      ...p,
      targets: p.targets.map((v, i) => (i === picked ? to : v)),
      own: p.own.map((v, i) => (i + ownStart === picked ? { ...v, to } : v)),
    });
    pick(null);
  };
  const add = (to: number) => {
    if (!p.draft.trim() || p.own.length >= maxOwn) return;
    update({ ...p, draft: "", own: [...p.own, { text: p.draft.trim(), to }] });
  };
  const bins = new Map<number, number[]>();
  items.forEach(({ to }, i) => {
    if (!bins.has(to)) bins.set(to, []);
    bins.get(to)!.push(i);
  });
  const bin = (name: string, to: number) => (
    <section className={styles.bin} key={to} aria-label={name}>
      <strong>{name}</strong>
      <div className={styles.tiles}>
        {bins.get(to)?.map((i) => {
          const label = (
            <>
              {i >= ownStart && <small>{ru ? "Свой вариант" : "Own idea"} · </small>}
              {items[i].text}
            </>
          );
          return readOnly ? (
            <span key={i}>{label}</span>
          ) : (
            <button type="button" key={i} aria-pressed={picked === i} onClick={() => pick(picked === i ? null : i)}>
              {label}
            </button>
          );
        })}
      </div>
      {!readOnly && selected && selected.to !== to && (
        <button className="btn sm tinted" type="button" onClick={() => move(to)}>
          {to < 0 ? (ru ? "Убрать из колонки" : "Return to bank") : ru ? "Перенести сюда" : "Move here"}
        </button>
      )}
      {!readOnly && to >= 0 && p.draft.trim() && (
        <button type="button" className="btn sm" onClick={() => add(to)}>
          {ru ? "+ Добавить сюда" : "+ Add here"}
        </button>
      )}
    </section>
  );
  return (
    <div className={styles.board}>
      <div aria-live="polite" className="small">
        {ru ? "Без оценки" : "Ungraded"} ·{" "}
        {p.finished
          ? ru
            ? "Завершено"
            : "Finished"
          : teacher
            ? ru
              ? "Для обсуждения"
              : "For discussion"
            : selected
              ? ru
                ? "Выберите колонку для «" + selected.text + "»"
                : "Choose a column for “" + selected.text + "”"
              : ru
                ? "Нажмите на вариант, затем выберите колонку."
                : "Select an idea, then a column."}
      </div>
      {(!readOnly || bins.has(-1)) && bin(ru ? "Варианты" : "Ideas", -1)}
      {!readOnly && p.own.length < maxOwn && (
        <label>
          {ru ? "Свой вариант" : "Your idea"}
          <input
            className="input"
            placeholder={ru ? "Введите текст и нажмите «Добавить сюда» в колонке" : "Type an idea and choose Add here"}
            value={p.draft}
            maxLength={maxText}
            onChange={(e) => {
              pick(null);
              update({ ...p, draft: e.target.value });
            }}
          />
        </label>
      )}
      {teacher && p.draft && (
        <small>
          {ru ? "Черновик" : "Draft"} · {p.draft}
        </small>
      )}
      <div className={styles.grid}>{layout.names.map(bin)}</div>
      {error && <p role="alert">{ru ? "Сократите текст варианта" : "Shorten your idea"}</p>}
      {!readOnly && (
        <div>
          <button
            type="button"
            className="btn primary"
            disabled={!ready(p)}
            onClick={() => update({ ...p, finished: true })}
          >
            {ru ? "Завершить распределение" : "Finish sorting"}
          </button>
          <div className="small">
            {ru
              ? "Распределите все предложенные варианты. После завершения ответ будет закрыт для правок."
              : "Place all suggested ideas. Finishing locks this response."}
          </div>
        </div>
      )}
    </div>
  );
}
