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
  const begin = (to: number, index: number | null) => {
    if (p.draft) return;
    pick(null);
    update({ ...p, draft: { to, index, text: index === null ? "" : p.own[index].text } });
  };
  const save = () => {
    if (!p.draft?.text.trim()) return;
    const { to, index, text } = p.draft;
    const entry = { to, text: text.trim() };
    update({
      ...p,
      draft: null,
      own: index === null ? [...p.own, entry] : p.own.map((x, i) => (i === index ? entry : x)),
    });
  };
  const remove = (index: number) => {
    pick(null);
    update({ ...p, own: p.own.filter((_, i) => i !== index) });
  };
  const bins = new Map<number, number[]>();
  items.forEach(({ to }, i) => {
    if (!bins.has(to)) bins.set(to, []);
    bins.get(to)!.push(i);
  });
  const bin = (name: string, to: number) => (
    <section className={styles.bin} key={to} aria-label={name}>
      <div className={styles.head}>
        <strong>{name}</strong>
        {!readOnly && to >= 0 && (
          <button
            type="button"
            className={styles.plus}
            disabled={!!p.draft || p.own.length >= maxOwn}
            aria-label={(ru ? "Добавить вариант · " : "Add idea · ") + name}
            onClick={() => begin(to, null)}
          >
            +
          </button>
        )}
      </div>
      {p.draft?.to === to &&
        (readOnly ? (
          <small>
            {ru ? "Черновик" : "Draft"} · {p.draft.text}
          </small>
        ) : (
          <div className={styles.composer}>
            <input
              className="input"
              autoFocus
              maxLength={maxText}
              value={p.draft.text}
              aria-label={ru ? "Свой вариант" : "Your idea"}
              placeholder={ru ? "Свой вариант" : "Your idea"}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  save();
                }
              }}
              onChange={(e) => update({ ...p, draft: { ...p.draft!, text: e.target.value } })}
            />
            <button className="btn sm tinted" type="button" disabled={!p.draft.text.trim()} onClick={save}>
              {p.draft.index === null ? (ru ? "Добавить" : "Add") : ru ? "Сохранить" : "Save"}
            </button>
            <button className="btn sm" type="button" onClick={() => update({ ...p, draft: null })}>
              {ru ? "Отмена" : "Cancel"}
            </button>
          </div>
        ))}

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
            <button
              type="button"
              key={i}
              disabled={!!p.draft}
              aria-pressed={picked === i}
              onClick={() => pick(picked === i ? null : i)}
            >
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
      {!readOnly && !p.draft && picked !== null && picked >= ownStart && selected?.to === to && (
        <div className={styles.composer}>
          <button type="button" className="btn sm" onClick={() => begin(to, picked - ownStart)}>
            {ru ? "Изменить" : "Edit"}
          </button>
          <button type="button" className="btn sm" onClick={() => remove(picked - ownStart)}>
            {ru ? "Удалить вариант" : "Delete idea"}
          </button>
        </div>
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
                ? "Выберите карточку и колонку. Нажмите + для своей идеи."
                : "Select a card and a column. Use + for your own idea."}
      </div>
      {(!readOnly || bins.has(-1)) && bin(ru ? "Варианты" : "Ideas", -1)}
      {!readOnly && p.own.length >= maxOwn && (
        <small>{ru ? "Достигнут лимит своих вариантов" : "Own idea limit reached"}</small>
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
