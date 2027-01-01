import "server-only";
import { db } from "../db";
import { attemptKey } from "../class/difficulties";
import { readDifficulties } from "../class/difficulty-store";
import { topicLabel } from "../tasks/tags";

export type ReviewTopic = { key: string; name: string; count: number; last: string };

// Teacher roadmap only. Use the snapshot taken at marking time, even when a
// later reset, re-pin or task edit has moved that attempt into the archive.
export async function difficultyReview(studentId: string, teacherId: string, lang: "ru" | "en") {
  const lessons = await db.lessonInstance.findMany({
    where: { studentId, teacherId, student: { teacherId, teacher: { blockedAt: null } } },
    select: { id: true },
  });
  const owned = new Set(lessons.map(l => l.id));
  if (!owned.size) return [];
  const { flags } = await readDifficulties(db, teacherId, [...owned]);
  const topics = new Map<string, ReviewTopic>();
  const seen = new Set<string>();
  for (const f of flags) {
    if (f.sid !== studentId || !owned.has(f.lesson)) continue;
    const identity = JSON.stringify([attemptKey(f), f.itemId, f.option]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const tag = f.itemTopic || f.topic || f.topicName;
    const key = !tag ? "task:" + f.task : /^(g|v)-/.test(tag) ? tag : "n:" + tag.toLowerCase();
    const name = topicLabel(tag, tag, lang) || f.title || (lang === "ru" ? "Без темы" : "Untagged");
    // readDifficulties excludes withdrawn marks and returns newest first.
    const current = topics.get(key);
    if (current) current.count++;
    else topics.set(key, { key, name, count: 1, last: f.at });
  }
  return [...topics.values()].sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
}
