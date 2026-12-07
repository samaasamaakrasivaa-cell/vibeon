import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { loadWritingHomework, writingView } from "@/lib/homework-writing-server";
import { HomeworkWriting } from "@/components/class/HomeworkWriting";

export default async function HomeworkWritingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ edit?: string; historyFrom?: string }> }) {
  const user = await requireUser();
  const data = await loadWritingHomework(db, (await params).id, user);
  if (!data || !data.tasks.length) notFound();
  const { edit, historyFrom } = await searchParams;
  const teacher = user.role === "TEACHER";
  return <HomeworkWriting initial={writingView(data, teacher)} teacher={teacher} editId={edit}
    historyFrom={teacher && typeof historyFrom === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(historyFrom) ? historyFrom : undefined} />;
}
