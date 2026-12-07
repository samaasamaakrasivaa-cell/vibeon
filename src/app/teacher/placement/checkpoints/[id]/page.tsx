import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckpointReview } from "@/components/checkpoints/CheckpointReview";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { progress, snapshot } from "@/lib/checkpoints/data";
import { checkpointKind, checkpointStatus, checkpointResult } from "@/lib/checkpoints/definition";

export default async function ReviewCheckpoint({ params }: { params: Promise<{ id: string }> }) {
  const teacher = await requireUser("TEACHER");
  const { id } = await params;
  const checkpoint = await db.checkpoint.findFirst({
    where: { id, kind: checkpointKind, student: { teacherId: teacher.id }, status: { in: [checkpointStatus.review, checkpointStatus.done] } },
  });
  const data = snapshot(checkpoint?.results);
  if (!checkpoint || !data) notFound();
  const result = checkpointResult(data.definition, progress(checkpoint.answers).answers, data.marks);
  return <div className="page max-w-3xl">
    <Link className="alink" href={`/teacher/students/${checkpoint.studentId}?tab=tests`}>Тестирование и срезы</Link>
    <h1>{data.topic}</h1>
    {data.definition.subtopic && <p className="muted">{data.definition.subtopic}</p>}
    <CheckpointReview id={id} result={result} language={data.language} published={checkpoint.status === checkpointStatus.done} />
  </div>;
}
