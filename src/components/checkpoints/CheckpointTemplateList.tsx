"use client";

import { useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import { matchesCheckpointTemplate } from "@/lib/checkpoints/definition";
import type { Template } from "./CheckpointBuilder";

export function CheckpointTemplateList({ templates }: { templates: Template[] }) {
  const [query, setQuery] = useState("");
  const filtered = templates.filter(template => matchesCheckpointTemplate(template, query));
  if (!templates.length) return null;
  return <section className="flex min-w-0 flex-col gap-3">
    <label className="searchbox w-full max-w-lg">
      <Icon name="search" size="sm" />
      <input className="min-w-0 w-full" type="search" aria-label="Поиск шаблонов" placeholder="Поиск по названию, теме и уровню"
        value={query} onChange={event => setQuery(event.target.value)} />
    </label>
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
          <Link className="btn secondary sm ml-auto" href={`/teacher/placement/templates?template=${item.id}`}>Открыть</Link>
        </footer>
      </li>;
    })}</ul> : <p className="muted m-0" role="status">Шаблоны не найдены.</p>}
  </section>;
}
