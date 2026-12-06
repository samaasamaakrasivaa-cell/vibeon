"use client";

import { useId, useState } from "react";
import { Dialog } from "@/components/Dialog";

export type AssignmentChoice = { id: string; label: string; detail?: string };

export function CheckpointAssignmentDialog({ mode, title, choices, pending, error, match, onChange, onClose, onAssign }: {
  mode: "student" | "template"; title?: string; choices: AssignmentChoice[]; pending: boolean; error: string;
  match?: (id: string, query: string) => boolean;
  onChange: () => void; onClose: () => void; onAssign: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [choiceId, setChoiceId] = useState("");
  const selectId = useId();
  const student = mode === "student";
  const name = student ? "Назначить тест" : "Назначить из готовых";
  const normalized = query.trim().toLocaleLowerCase();
  const visible = choices.filter(choice => match ? match(choice.id, query) : choice.label.toLocaleLowerCase().includes(normalized));
  const choice = visible.find(item => item.id === choiceId);
  return <Dialog open title={name} locked={pending} onClose={onClose}>
    <form className="flex flex-col gap-3" onSubmit={event => {
      event.preventDefault();
      if (choice && !pending) onAssign(choice.id);
    }}>
      {title && <p className="m-0 [overflow-wrap:anywhere]">{title}</p>}
      {student && !choices.length ? <p className="muted m-0">Нет активных учеников.</p> : <>
        <label className="field">{student ? "Поиск ученика" : "Поиск среза"}
          <input className="input" type="search" value={query} disabled={pending}
            onChange={event => { setQuery(event.target.value); setChoiceId(""); onChange(); }} />
        </label>
        <div className="field">
          <label htmlFor={selectId}>{student ? "Ученик" : "Сохранённый срез"}</label>
          <select id={selectId} className="select" value={choiceId} disabled={pending} required
            onChange={event => { setChoiceId(event.target.value); onChange(); }}>
            <option value="">{student ? "Выберите ученика" : "Выберите срез"}</option>
            {visible.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
          </select>
        </div>
        {!visible.length && <p className="muted small m-0">{student ? "Ученики не найдены." : "Срезы не найдены."}</p>}
        {choice?.detail && <p className="muted small m-0 [overflow-wrap:anywhere]">{choice.detail}</p>}
      </>}
      {error && <p className="alert m-0" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn secondary" disabled={pending} onClick={onClose}>Отмена</button>
        <button type="submit" className="btn primary" disabled={pending || !choice}>{pending ? "Назначаем…" : "Назначить"}</button>
      </div>
    </form>
  </Dialog>;
}
