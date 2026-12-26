import "server-only";
import { db } from "../db";
import type { classAccess, LiveState } from "../live/access";
import { lessonDictionaryContext } from "../live/context-dictionary";
import { wordTranslations } from "../student/word-translations";
import { lookupLessonPhrase } from "./context-dictionary";
import { dictionaryOptions } from "./dictionary";
import { provider } from "./providers";
import { allowDictionaryRequest, searchDictionary } from "./dictionary-lookup";
import { AiError, scrub, translateLessonText } from "./gateway";
import { lessonHeadword, translationText, translationUnit, type TranslationResult } from "./lesson-translation";

type Access = NonNullable<Awaited<ReturnType<typeof classAccess>>>;

export async function classTranslate(access: Access, userId: string, body: unknown, selection: boolean): Promise<TranslationResult | { source: "alice" | "mock-alice"; meanings: string[] }> {
  const teacherId = access.lesson.teacherId;
  if (!teacherId || !body || typeof body !== "object" || !("query" in body) ||
      !("v2" in body) || body.v2 !== true) return { error: "input" };
  if (access.role === "student" && (access.host.live as LiveState | null)?.contextTranslation === false)
    return { error: "input" };
  const adding = "intent" in body && body.intent === "add";
  // The independent Alice lookup charges its own dictionary rate limit.
  if (!adding && !await allowDictionaryRequest({ userId, teacherId })) return { error: "limit" };
  const text = translationText(body.query);
  if (!text) return { error: "input" };
  const word = lessonHeadword(text);
  if ((adding || !selection) && !word) return { error: "input" };
  const sentence = adding && selection && "sentence" in body ? translationText(body.sentence) : text;
  if (!sentence || (adding && sentence.length > 320) || !sentence.includes(text)) return { error: "input" };
  if (selection && !await lessonDictionaryContext(access, { taskId: "taskId" in body ? body.taskId : undefined, query: sentence }, true)) return { error: "input" };
  const users = await db.user.findMany({
    where: { id: { in: [teacherId, userId, ...access.slot.flatMap(m => m.student?.userId ? [m.student.userId] : [])] } },
    select: { name: true, lastName: true },
  });
  const names = [...users, ...access.slot.map(m => m.student)].flatMap(u => [u?.name, u?.lastName])
    .flatMap(name => name?.split(/\s+/) ?? []);
  if (scrub(text, names) !== text) return { error: "input" };
  try {
    if (adding && word) {
      const ctx = { userId, teacherId, names };
      const lookup = selection
        ? await lookupLessonPhrase({ word, sentence }, ctx)
        : await searchDictionary(async () => word, ctx);
      if ("error" in lookup) return { error: lookup.error };
      const values = "suggestions" in lookup ? lookup.suggestions.map(item => item.translation) : lookup.translations;
      return { source: provider() === "mock" ? "mock-alice" : "alice", meanings: dictionaryOptions(values) };
    }
    const result = await translateLessonText(text, { userId, teacherId, names });
    if (!word || translationUnit(word) !== "word" || access.role !== "student" || !access.own.studentId) return result;
    const own = await db.word.findFirst({
      where: { studentId: access.own.studentId, word: { equals: word, mode: "insensitive" } },
      select: { translation: true },
    });
    return { ...result, personal: wordTranslations(own?.translation ?? null) };
  } catch (error) {
    return { error: error instanceof AiError && error.code === "limit" ? "limit" :
      error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name) ? "timeout" : "unavailable" };
  }
}
