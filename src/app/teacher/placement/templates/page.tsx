import Link from "next/link";
import { CheckpointTemplateList } from "@/components/checkpoints/CheckpointTemplateList";
import { CheckpointBuilder } from "@/components/checkpoints/CheckpointBuilder";
import { savedCheckpointTemplates } from "@/components/checkpoints/StudentTesting";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { notFound } from "next/navigation";
import { Icon } from "@/components/Icon";

export default async function CheckpointTemplates({ searchParams }: { searchParams: Promise<{ template?: string }> }) {
  const teacher = await requireUser("TEACHER");
  const templates = await savedCheckpointTemplates(teacher.id);
  const selected = (await searchParams).template;
  if (selected) {
    const template = templates.find(item => item.id === selected);
    if (!template) notFound();
    const students = await db.student.findMany({
      where: { teacherId: teacher.id, archivedAt: null },
      orderBy: [{ name: "asc" }, { lastName: "asc" }, { id: "asc" }],
      select: { id: true, name: true, lastName: true },
    });
    const recipients = students.map(student => ({ id: student.id, label: [student.name, student.lastName].filter(Boolean).join(" ") }));
    return <div className="page max-w-4xl flex min-w-0 flex-col gap-4">
      <Link className="alink self-start" href="/teacher/placement/templates">Шаблоны срезов</Link>
      <h1 className="m-0 [overflow-wrap:anywhere]">{template.title}</h1>
      <CheckpointBuilder key={template.id} template={template} recipients={recipients} />
    </div>;
  }
  return <div className="page max-w-4xl flex min-w-0 flex-col gap-5">
    <header className="flex flex-col gap-2">
      <Link className="alink self-start" href="/teacher/placement">Тесты</Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="m-0">Шаблоны срезов</h1>
        <a className="btn primary" href="#new-checkpoint"><Icon name="plus" size="sm" />Новый срез</a>
      </div>
    </header>
    <CheckpointTemplateList templates={templates} />
    <section id="new-checkpoint" className="flex min-w-0 flex-col gap-3">
      <h2 className="m-0">Новый срез</h2>
      <CheckpointBuilder />
    </section>
  </div>;
}
