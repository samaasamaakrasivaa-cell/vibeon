import Link from "next/link";
import { CheckpointTemplateList } from "@/components/checkpoints/CheckpointTemplateList";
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
    <CheckpointTemplateList templates={templates} />
    <CheckpointBuilder key={selected ?? "new"} template={templates.find(item => item.id === selected)} />
  </div>;
}
