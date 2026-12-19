"use server";

import { z } from "zod";
import { getSessionUser } from "../auth/session";
import { db } from "../db";
import { getLang } from "../i18n/server";
import { classAccess, type LiveState } from "../live/access";
import { parse } from "../tasks/parse";
import type { TaskOptions } from "../tasks/catalog";
import { reviewExample } from "../ai/word-example";

const id = z.string().min(1).max(100);
const sourceSchema = z.union([
  z.object({ wordId: id }).strict(),
  z.object({ lessonId: id, taskId: id, index: z.number().int().nonnegative() }).strict(),
]);
export type ExampleSource = z.infer<typeof sourceSchema>;

// Only review a draft for a card the current student can access. Never write the model's answer here.
export async function checkWordExample(source: ExampleSource, word: string, text: string) {
  const denied = { status: "unavailable" } as const;
  const user = await getSessionUser();
  if (user?.role !== "STUDENT" || !sourceSchema.safeParse(source).success ||
      typeof word !== "string" || word.length > 120 || typeof text !== "string" || text.length > 400) return denied;
  const student = await db.student.findUnique({ where: { userId: user.id },
    select: { id: true, teacherId: true, name: true, lastName: true } });
  if (!student) return denied;

  if ("wordId" in source) {
    const card = await db.word.findFirst({ where: { id: source.wordId, studentId: student.id }, select: { word: true } });
    if (card?.word !== word) return denied;
  } else {
    const access = await classAccess(source.lessonId, user);
    if (!access?.host.templateId || access.own?.studentId !== student.id || access.host.teacherId !== student.teacherId ||
        (access.host.live as LiveState | null)?.hidden?.includes(source.taskId)) return denied;
    const task = await db.task.findFirst({
      where: { id: source.taskId, templateId: access.host.templateId, type: "wordset", hidden: false, section: { not: "homework" } },
      select: { content: true, options: true },
    });
    if (!task || (task.options as TaskOptions | null)?.teacherOnly) return denied;
    const parsed = parse("wordset", task.content);
    if (parsed.kind !== "wordset" || parsed.items[source.index]?.word !== word) return denied;
  }

  return reviewExample(word, text, await getLang(), {
    userId: user.id, teacherId: student.teacherId, names: [user.name, user.lastName, student.name, student.lastName],
  });
}
