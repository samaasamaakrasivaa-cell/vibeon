"use server";

import { requireUser } from "../auth/session";
import { rateLimit } from "../rate-limit";
import { dictionaryQuery } from "../ai/dictionary";
import { lookupWordCard, scrub } from "../ai/gateway";
import { wordCardInput } from "../ai/word-card";

export async function suggestExample(term: string, translation: string, definition: string, level: string) {
  const user = await requireUser("TEACHER");
  const word = dictionaryQuery(term);
  if (
    !word ||
    ![translation, definition, level].every((x) => typeof x === "string") ||
    !/^[ABC][12]$/.test(level) ||
    (!translation && !definition) ||
    (translation && !wordCardInput(word, translation)) ||
    definition.length > 400 ||
    (definition && !/^[a-zA-Z '"’,.:;()!?-]+$/.test(definition))
  )
    return null;
  if ([word, translation, definition].some((v) => scrub(v, [user.name, user.lastName]) !== v)) return null;
  if (!(await rateLimit("wordset-example:" + user.id, 20))) return null;
  try {
    const { example } = await lookupWordCard(
      { word, translation, definition, level },
      { userId: user.id, teacherId: user.id },
    );
    return example.toLowerCase().includes(word.toLowerCase()) ? example : null;
  } catch {
    return null;
  }
}
