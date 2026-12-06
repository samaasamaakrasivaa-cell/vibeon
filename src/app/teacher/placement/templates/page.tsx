import Link from "next/link";
import { CheckpointBuilder } from "@/components/checkpoints/CheckpointBuilder";
import { savedCheckpointTemplates } from "@/components/checkpoints/StudentTesting";
import { requireUser } from "@/lib/auth/session";

export default async function CheckpointTemplates({ searchParams }: { searchParams: Promise<{ template?: string }> }) {
  const teacher = await requireUser("TEACHER");
  const templates = await savedCheckpointTemplates(teacher.id);
  const selected = (await searchParams).template;
  return <div className="page max-w-4xl">
    <Link className="alink" href="/teacher/placement">Тесты</Link>
    <h1>Шаблоны срезов</h1>
    {templates.length > 0 && <ul className="list m-0 mb-4 p-0">{templates.map(item => <li className="row flex-wrap" key={item.id}>
      <div className="grow"><b>{item.title}</b><p className="muted small m-0">{[item.topic, item.definition.level].filter(Boolean).join(" · ")}</p>
        <p className="muted small m-0">{[...new Set(item.definition.stages.flatMap(stage => stage.tasks.flatMap(task => task.topic ? [task.topic] : [])))].join(", ")}</p></div>
      <Link className="btn secondary sm" href={`/teacher/placement/templates?template=${item.id}`}>Открыть</Link>
    </li>)}</ul>}
    <CheckpointBuilder key={selected ?? "new"} template={templates.find(item => item.id === selected)} />
  </div>;
}
