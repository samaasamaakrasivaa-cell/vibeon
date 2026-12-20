import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { homeworkComparison } from "@/lib/class/homework-comparison";
import { loadWritingHomework } from "@/lib/homework-writing-server";
import { currentEge38Publication } from "@/lib/homework-writing-publication";

const headers = { "Cache-Control": "private, no-store" };
const failure = (status: number) => NextResponse.json({ ok: false }, { status, headers });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return failure(401);
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const taskId = query.get("taskId");
  const raw = query.get("generation");
  if (!taskId || !/^[\w-]{1,100}$/.test(taskId) || (raw !== null && !/^(0|[1-9]\d{0,8})$/.test(raw))) return failure(400);

  // The slot's classAccess alone would let a different member enter the class.
  // Read only the requested lesson under the same ownership checks as its review.
  const view = await db.$transaction(async tx => {
    const data = await loadWritingHomework(tx, id, user, { taskId });
    const task = data?.assigned.find(item => item.id === taskId);
    if (!data || !task || !data.lesson.studentId || !data.lesson.teacherId) return null;
    const active = await tx.student.findFirst({
      where: { id: data.lesson.studentId, teacherId: data.lesson.teacherId, status: { not: "ARCHIVED" }, teacher: { blockedAt: null } },
      select: { id: true },
    });
    if (!active) return null;
    const answer = data.answerById.get(taskId);
    return homeworkComparison(data.lesson, task, answer, data.work, raw === null ? undefined : Number(raw),
      currentEge38Publication(data.work, task, answer)?.language);
  }, { isolationLevel: "RepeatableRead" });
  return view ? NextResponse.json(view, { headers }) : failure(404);
}
