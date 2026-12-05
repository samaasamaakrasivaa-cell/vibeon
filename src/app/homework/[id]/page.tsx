import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { loadWritingHomework, writingView } from "@/lib/homework-writing-server";
import { HomeworkWriting } from "@/components/class/HomeworkWriting";

export default async function HomeworkWritingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ edit?: string }> }) {
  const user = await requireUser();
  const data = await loadWritingHomework(db, (await params).id, user);
  if (!data || !data.tasks.length) notFound();
  return <HomeworkWriting initial={writingView(data, user.role === "TEACHER")} teacher={user.role === "TEACHER"} editId={(await searchParams).edit} />;
}
