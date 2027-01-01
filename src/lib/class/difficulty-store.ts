import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { difficultyItems, type Difficulty, type DifficultySnapshot } from "./difficulties";

const subject = (lesson: string) => "class-difficulty:v1:" + lesson;
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
export function itemIdentities(type: string, items: unknown[]) {
  const seen = new Map<string, number>();
  return items.map(item => {
    const value = JSON.stringify(item);
    const occurrence = seen.get(value) ?? 0;
    seen.set(value, occurrence + 1);
    return digest([type, value, occurrence]);
  });
}

// Legacy reset erases the Answer row. Keep its attempt boundary private,
// without putting any teacher-only data into Lesson.live or an answer.
export async function resetDifficulty(tx: Prisma.TransactionClient, userId: string, lesson: string, task: string) {
  const id = "difficulty-reset:" + digest([userId, lesson, task]);
  const text = JSON.stringify({ lesson, task, reset: randomUUID() });
  await tx.note.upsert({ where: { id, userId, subject: subject(lesson) },
    create: { id, userId, subject: subject(lesson), text }, update: { text } });
}

export async function readDifficulties(tx: Prisma.TransactionClient, userId: string, lessons: string[]) {
  const snapshot: DifficultySnapshot = { flags: [], resets: {} };
  const rows = await tx.note.findMany({ where: { userId, subject: { in: lessons.map(subject) }, done: false },
    select: { id: true, text: true, createdAt: true }, orderBy: { createdAt: "desc" } });
  for (const row of rows) {
    const data = JSON.parse(row.text);
    if (row.id.startsWith("difficulty-reset:")) snapshot.resets[JSON.stringify([data.lesson, data.task])] = data.reset;
    else snapshot.flags.push({ ...data, id: row.id, at: row.createdAt.toISOString() });
  }
  return snapshot;
}

// Old cards can have no builderRevision. Never display their old ordinal
// on a different prompt after a legacy edit or source-order change.
export async function displayDifficulties(tx: Prisma.TransactionClient, userId: string, lessons: string[]) {
  const snapshot = await readDifficulties(tx, userId, lessons);
  const legacy = snapshot.flags.filter(f => !f.revision);
  if (legacy.length) {
    const tasks = await tx.task.findMany({ where: { id: { in: [...new Set(legacy.map(f => f.task))] },
      template: { unit: { course: { teacherId: userId } } } },
      select: { id: true, type: true, content: true, options: true } });
    const lookup = new Map(tasks.map(task => {
      const items = difficultyItems(task);
      const indices = new Map(itemIdentities(task.type, items).map((id, i) => [id, i]));
      // A whole-task observation covers every row, even when just the last one changed.
      indices.set(itemIdentities(task.type, [items])[0], 0);
      return [task.id, indices];
    }));
    for (const f of legacy) {
      const index = lookup.get(f.task)?.get(f.itemId);
      if (index === undefined) f.archived = true;
      else f.index = index;
    }
  }
  return snapshot;
}

export async function recordDifficulty(tx: Prisma.TransactionClient, userId: string, flag: Omit<Difficulty, "id" | "at">) {
  await tx.note.create({ data: { userId, subject: subject(flag.lesson), text: JSON.stringify(flag) } });
}
