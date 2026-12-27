"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import type { CheckpointAssignmentSettings } from "@/lib/checkpoints/settings";
import { saveCheckpointDraft } from "@/lib/checkpoints/actions";
import { matchesCheckpointTemplate } from "@/lib/checkpoints/definition";
import { CheckpointBuilder, type Template } from "./CheckpointBuilder";
import { CheckpointAssignmentDialog, type AssignmentChoice } from "./CheckpointAssignmentDialog";

export function CheckpointTemplateList({ master, templates, recipients }: { master?: boolean; templates: Template[]; recipients: AssignmentChoice[] }) {
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [assigning, setAssigning] = useState<Template>();
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const operationIds = useRef(new Map<string, string>());
  const filtered = templates.filter(template => matchesCheckpointTemplate(template, query));
  function assign(studentId: string, settings: CheckpointAssignmentSettings) {
    if (!assigning || pending) return;
    const operation = `${assigning.id}:${studentId}`;
    const id = operationIds.current.get(operation) ?? crypto.randomUUID();
    operationIds.current.set(operation, id);
    setError("");
    start(async () => {
      try {
        const result = await saveCheckpointDraft(assigning.definition, assigning.topic, id, studentId, undefined, undefined, settings);
        if (result.error) return setError(result.error);
        operationIds.current.delete(operation);
        const recipient = recipients.find(person => person.id === studentId);
        setConfirmation(recipient ? `Срез назначен → ${recipient.label}.` : "Срез назначен.");
        setAssigning(undefined);
      } catch {
        setError("Не удалось назначить срез. Попробуйте ещё раз.");
      }
    });
  }
  return <div className="flex min-w-0 flex-col gap-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="m-0">Библиотека срезов</h2>
      <button className="btn primary" type="button" aria-expanded={creating} aria-controls="new-checkpoint"
        onClick={() => setCreating(current => !current)}>
        {!creating && <Icon name="plus" size="sm" />}{creating ? "Свернуть" : "Новый срез"}
      </button>
    </header>
    <div id="new-checkpoint" hidden={!creating}>
      <section className="flex min-w-0 flex-col gap-3" aria-labelledby="new-checkpoint-title">
        <h3 id="new-checkpoint-title" className="m-0">Новый срез</h3>
        <CheckpointBuilder master={master} />
      </section>
    </div>
    {confirmation && <p className="alert ok m-0" role="status">{confirmation}</p>}
    {templates.length > 0 && <label className="searchbox w-full max-w-lg">
      <Icon name="search" size="sm" />
      <input className="min-w-0 w-full" type="search" aria-label="Поиск шаблонов" placeholder="Поиск по названию, теме и уровню"
        value={query} onChange={event => setQuery(event.target.value)} />
    </label>}
    {filtered.length ? <ul className="grid list-none gap-3 m-0 p-0">{filtered.map(item => {
      const { level, stages, subtopic } = item.definition;
      const topics = [...new Set(stages.flatMap(stage => stage.tasks.flatMap(task => task.topic ? [task.topic] : [])))];
      return <li className="card min-w-0 flex flex-col gap-3 [overflow-wrap:anywhere]" key={item.id}>
        <header className="flex flex-wrap items-baseline gap-2">
          <h2 className="m-0">{item.title}</h2>
          {level && <span className="pill violet whitespace-normal!">{level}</span>}
        </header>
        {item.topic !== item.title && <p className="muted m-0">{item.topic}</p>}
        {subtopic && <p className="m-0 small">{subtopic}</p>}
        <footer className="flex flex-wrap items-start justify-between gap-3">
          {topics.length > 0 && <details className="min-w-0 flex-1">
            <summary className="small muted cursor-pointer">Темы заданий</summary>
            <ul className="small mt-2 mb-0 pl-5">
              {topics.map(topic => <li key={topic}>{topic}</li>)}
            </ul>
          </details>}
          <div className="ml-auto flex flex-wrap gap-2">
            <Link className="btn secondary sm" href={`/teacher/placement/templates?template=${item.id}`}>Открыть</Link>
            <button type="button" className="btn primary sm" onClick={() => {
              setAssigning(item); setError(""); setConfirmation("");
            }}>Назначить</button>
          </div>
        </footer>
      </li>;
    })}</ul> : <p className="muted m-0" role="status">{templates.length ? "Шаблоны не найдены." : "Сохранённых срезов пока нет."}</p>}
    {assigning && <CheckpointAssignmentDialog mode="student" title={assigning.title} choices={recipients} pending={pending}
      error={error} onChange={() => setError("")} onClose={() => setAssigning(undefined)} onAssign={assign} />}
  </div>;
}
