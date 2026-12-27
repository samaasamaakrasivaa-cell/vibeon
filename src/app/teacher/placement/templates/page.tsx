import { newAssessmentVersion } from "@/lib/assessment-profiles";
import Link from "next/link";
import { CheckpointTemplateList } from "@/components/checkpoints/CheckpointTemplateList";
import { CheckpointBuilder } from "@/components/checkpoints/CheckpointBuilder";
import { TeacherTestsTabs } from "@/components/checkpoints/TeacherTestsTabs";
import { CheckpointAssignmentHistory } from "@/components/checkpoints/CheckpointAssignmentHistory";
import { savedCheckpointTemplates } from "@/components/checkpoints/StudentTesting";
import { requireUser } from "@/lib/auth/session";
import { getT } from "@/lib/i18n/server";
import { db } from "@/lib/db";
import { notFound } from "next/navigation";

export default async function CheckpointTemplates({ searchParams }: { searchParams: Promise<{ template?: string }> }) {
  const teacher = await requireUser("TEACHER");
  const [{ t }, templates, students] = await Promise.all([
    getT(),
    savedCheckpointTemplates(teacher.id),
    db.student.findMany({
      where: { teacherId: teacher.id, archivedAt: null },
      orderBy: [{ name: "asc" }, { lastName: "asc" }, { id: "asc" }],
      select: { id: true, name: true, lastName: true },
    }),
  ]);
  const recipients = students.map(student => ({ id: student.id, label: [student.name, student.lastName].filter(Boolean).join(" ") }));
  const selected = (await searchParams).template;
  if (selected) {
    const template = templates.find(item => item.id === selected);
    if (!template) notFound();
    return <div className="page max-w-4xl flex min-w-0 flex-col gap-4">
      <Link className="alink self-start" href="/teacher/placement/templates">{t("pl.checkpointsTab")}</Link>
      <h1 className="m-0 [overflow-wrap:anywhere]">{template.title}</h1>
      <CheckpointBuilder master={!!newAssessmentVersion("checkpoints")} key={template.id} template={template} recipients={recipients} />
    </div>;
  }
  return <div className="page max-w-4xl min-w-0">
    <h1>{t("pl.tab")}</h1>
    <TeacherTestsTabs active="checkpoints" />
    <div className="flex flex-col gap-5">
      <a className="alink self-start" href="#checkpoint-history">{t("pl.assignmentHistory")}</a>
      <CheckpointTemplateList master={!!newAssessmentVersion("checkpoints")} templates={templates} recipients={recipients} />
      <CheckpointAssignmentHistory teacherId={teacher.id} timeZone={teacher.timezone} />
    </div>
  </div>;
}
