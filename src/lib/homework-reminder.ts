import "server-only";
import type { User } from "@prisma/client";
import { describeHomework, homeworkUrl, orderedActions } from "./homework-progress";
import { manualReminderFilter } from "./homework-notices";
import { homeworkPlanVersion } from "./homework-milestones";
import { homeworkPolicy } from "./tasks/homework-shape";
import { priorityState } from "./homework-priority";
import { db } from "./db";
import { loadWritingHomework, savedHomeworkDone } from "./homework-writing-server";

export async function sendHomeworkReminder(id: string, user: Pick<User, "id" | "role" | "name" | "lastName">, taskId?: string, batchId?: string) {
  if (user.role !== "TEACHER") return { status: 403 } as const;
  return db.$transaction(async (tx) => {
    // Serialize reminders for the same lesson before checking assignment, progress and recent sends.
    await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${id} AND "teacherId" = ${user.id} FOR UPDATE`;
    const data = await loadWritingHomework(tx, id, user, { batchId });
    const student = data?.lesson.student?.user;
    if (!data || !student || (taskId && !data.assigned.some((task) => task.id === taskId))) return { status: 404 } as const;
    const pending = data.assigned.filter((task) => {
      if (priorityState(data.lesson.live,task.id,data.work.history?.[task.id]?.length??0).priority!=="essential") return false;
      if (taskId && task.id !== taskId) return false;
      const answer = data.answerById.get(task.id);
      return data.work.exercises[task.id]?.state === "returned" ||
        (answer?.teacherReview as { ok?: boolean } | null)?.ok === false || savedHomeworkDone(data, task) === false;
    });
    const actions = orderedActions(pending.map(task => {
      const row = data.answerById.get(task.id);
      const returned = data.work.exercises[task.id]?.state === "returned" || (row?.teacherReview as {ok?:boolean}|null)?.ok === false;
      const generation = data.work.history?.[task.id]?.length ?? 0;
      return {
        ...describeHomework(task, row?.payload, false, returned),
        generation, planVersion: homeworkPlanVersion(data.lesson.live, task.id, generation),
        batch: data.batches.find(b => b.taskIds.includes(task.id))?.id,
      };
    }));
    const task = pending.find(t=>t.id===actions[0]?.id);
    if (!task) return { status: 409 } as const;
    const kind = "homework_reminder";
    const link = homeworkUrl(id,actions[0]);
    const recent = await tx.notification.findMany({
      where: { userId: student.id, ...manualReminderFilter, link:{startsWith:"/class/"+id+"?"}, createdAt: { gt: new Date(Date.now() - homeworkPolicy.interval) } },
      select: { link: true, dedupe:true },
    });
    if (recent.some(n=>actions.some(a=>n.link?.endsWith("#task-"+a.id) || n.dedupe?.endsWith(":batch:"+a.batch) || batchId && data.batches.find(b=>b.id===batchId)?.taskIds.some(tid=>n.link?.endsWith("#task-"+tid))))) return { status: 200, alreadySent: true } as const;

    const exercise = task.title.trim().replace(/\s+/g, " ").slice(0, 170);
    const title = !taskId ? student.lang === "EN"
      ? `Your teacher reminds you to finish your homework. Exercises left: ${pending.length}.`
      : `Преподаватель напоминает закончить домашнюю работу. Осталось упражнений · ${pending.length}.`
      : student.lang === "EN"
      ? `Your teacher reminded you to finish ${exercise ? `“${exercise}”` : "an exercise"} in your homework.`
      : `Преподаватель напоминает закончить упражнение${exercise ? ` «${exercise}»` : ""} в домашней работе.`;
    await tx.notification.create({ data: { userId: student.id, kind, title, action: "open", link, dedupe: ["manual", id, Date.now(), ...(taskId ? ["task",taskId] : ["batch",actions[0].batch])].join(":") } });
    return { status: 200, alreadySent: false } as const;
  });
}
