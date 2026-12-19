import "server-only";
import type { User } from "@prisma/client";
import { db } from "./db";
import { homeworkTaskDone } from "./homework-review";
import { loadWritingHomework } from "./homework-writing-server";

export async function sendHomeworkReminder(id: string, user: Pick<User, "id" | "role" | "name" | "lastName">, taskId?: string, batchId?: string) {
  if (user.role !== "TEACHER") return { status: 403 } as const;
  return db.$transaction(async (tx) => {
    // Serialize reminders for the same lesson before checking assignment, progress and recent sends.
    await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${id} AND "teacherId" = ${user.id} FOR UPDATE`;
    const data = await loadWritingHomework(tx, id, user, { batchId });
    const student = data?.lesson.student?.user;
    if (!data || !student || (taskId && !data.assigned.some((task) => task.id === taskId))) return { status: 404 } as const;
    const pending = data.assigned.filter((task) => {
      if (taskId && task.id !== taskId) return false;
      const answer = data.answerById.get(task.id);
      return data.work.exercises[task.id]?.state === "returned" ||
        (answer?.teacherReview as { ok?: boolean } | null)?.ok === false || homeworkTaskDone(task, answer?.payload) === false;
    });
    const task = pending[0];
    if (!task) return { status: 409 } as const;
    const kind = "homework_reminder";
    const link = `/class/${encodeURIComponent(id)}?tab=homework&err=0#task-${encodeURIComponent(task.id)}`;
    const recent = await tx.notification.findFirst({
      where: { userId: student.id, kind, link, createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
      select: { id: true },
    });
    if (recent) return { status: 200, alreadySent: true } as const;

    const exercise = task.title.trim().replace(/\s+/g, " ").slice(0, 170);
    const title = !taskId ? student.lang === "EN"
      ? `Your teacher reminds you to finish your homework. Exercises left: ${pending.length}.`
      : `Преподаватель напоминает закончить домашнюю работу. Осталось упражнений · ${pending.length}.`
      : student.lang === "EN"
      ? `Your teacher reminded you to finish ${exercise ? `“${exercise}”` : "an exercise"} in your homework.`
      : `Преподаватель напоминает закончить упражнение${exercise ? ` «${exercise}»` : ""} в домашней работе.`;
    await tx.notification.create({ data: { userId: student.id, kind, title, action: "open", link } });
    return { status: 200, alreadySent: false } as const;
  });
}
