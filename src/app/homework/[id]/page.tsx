import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { loadWritingHomework, writingView } from "@/lib/homework-writing-server";
import { HomeworkWriting } from "@/components/class/HomeworkWriting";

export default async function HomeworkWritingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ edit?: string; task?: string; historyFrom?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const { edit, task, historyFrom } = await searchParams;
  const teacher = user.role === "TEACHER";
  const data = await db.$transaction((client) => loadWritingHomework(client, id, user, {
    taskId: teacher ? edit ?? task : task, latestWriting: true,
  }), { isolationLevel: "RepeatableRead" });
  if (!data || !data.tasks.length) notFound();
  const origin = typeof historyFrom === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(historyFrom) ? historyFrom : id;
  const classHref = teacher
    ? `/class/${origin}?tab=homework&err=0${data.lesson.studentId ? `&learner=${encodeURIComponent(data.lesson.studentId)}` : ""}#homework-assignment-history`
    : `/class/${id}?tab=homework`;
  return <HomeworkWriting initial={writingView(data, teacher)} teacher={teacher} editId={edit}
    classHref={classHref} />;
}
