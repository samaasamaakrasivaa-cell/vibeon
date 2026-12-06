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
  return <section className="mb-4 flex flex-col gap-3">
    <label className="searchbox">
      <Icon name="search" size="sm" />
      <input type="search" aria-label="Поиск шаблонов" placeholder="Название, уровень, тема или подтема"
        value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    {filtered.length ? <ul className="list m-0 p-0">{filtered.map(item => <li className="row flex-wrap" key={item.id}>
      <div className="grow min-w-0">
        <b>{item.title}</b>
        <p className="muted small m-0">{[item.topic, item.definition.level].filter(Boolean).join(" · ")}</p>
        {item.definition.subtopic && <span className="pill violet mt-1">{item.definition.subtopic}</span>}
        <p className="muted small m-0">{[...new Set(item.definition.stages.flatMap(stage => stage.tasks.flatMap(task => task.topic ? [task.topic] : [])))].join(", ")}</p>
      </div>
      <Link className="btn secondary sm" href={`/teacher/placement/templates?template=${item.id}`}>Открыть</Link>
    </li>)}</ul> : <p className="muted m-0" role="status">Шаблоны не найдены.</p>}
  </section>;
}
