import "server-only";
import { db } from "../db";
import { Prisma } from "@prisma/client";
import { appendWordTranslation, wordTranslations } from "./word-translations";

const selection = { id: true, word: true, translation: true, definition: true, example: true, level: true } as const;
type SavedWord = { definition: string | null; hasOwnExample?: boolean; id: string; word: string; translation: string | null; example: string | null; level: number };
export type WordConfirmation = Pick<SavedWord, "id" | "translation">;
type SaveResult =
  | { status: "added" | "updated"; saved: SavedWord; savedTranslation: string | null }
  | { status: "existing"; saved: SavedWord }
  | { status: "confirm"; existing: Pick<SavedWord, "id" | "word" | "translation">; value: string }
  | { status: "changed" | "empty" };

const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const collapse = (value: string) => value.replace(/\s+/g, " ").trim();

export function withPersonalWordTransaction<T>(studentId: string, save: (tx: Prisma.TransactionClient) => Promise<T>) {
  return db.$transaction(async (tx) => {
    // Shared by all app replicas. Take the lock before reading the learner's words.
    const lockKey = `personal-words:${studentId}`;
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    return save(tx);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function savePersonalWord(studentId: string, input: {
  word: string;
  translation: string;
  example: string;
  definition?: string;
  structured?: { definition:string; example:string };
  fromWordSet?: boolean;
  sourceLessonId?: string;
  confirmation?: WordConfirmation;
  readOwnExample?: (tx: Prisma.TransactionClient) => Promise<string | undefined>;
}): Promise<SaveResult> {
  const word = collapse(text(input.word, 120));
  const translation = collapse(text(input.translation, 200));
  if (!word) return { status: "empty" };

  return withPersonalWordTransaction(studentId, async (tx) => {
    const matches = await tx.$queryRaw<SavedWord[]>`
      SELECT "id", "word", "translation", "definition", "example", "level", COALESCE("ownExample", '') <> '' AS "hasOwnExample" FROM "Word"
      WHERE "studentId" = ${studentId}
        AND lower(btrim(regexp_replace("word", '[[:space:]]+', ' ', 'g'))) = lower(${word})
      ORDER BY "createdAt", "id"
    `;
    const existing = matches[0];
    if (input.confirmation && input.confirmation.id !== existing?.id) return { status: "changed" };
    const ownExample = text(await input.readOwnExample?.(tx), 400);
    if (!existing) {
      const saved = await tx.word.create({
        data: {
          studentId, word, ownExample: ownExample || null, translation: translation || null,
          // null = no example supplied by this source (dictionary pop-up).
          // A wordset explicitly supplies its examples, including an empty list.
          example: input.structured?.example ?? (text(input.example, 400) || (input.fromWordSet ? "" : null)),
          definition: (input.structured?.definition ?? text(input.definition, 400)) || null, sourceLessonId: input.sourceLessonId,
        },
        select: selection,
      });
      return { status: "added", saved: { ...saved, hasOwnExample: !!ownExample }, savedTranslation: saved.translation };
    }

    const normalized = translation.toLowerCase();
    const seen = matches.find((match) => wordTranslations(match.translation).some((value) => collapse(value).toLowerCase() === normalized));
    // A personal sentence edited in the dictionary takes precedence over a lesson answer.
    async function fillExample(target: SavedWord) {
      if (input.structured) {
        // Append only missing lines under the same personal dictionary lock.
        const append = (before:string|null, incoming:string) => {
          const lines = before?.split("\n") ?? [];
          const more = incoming.split("\n").filter(x=>x && !lines.includes(x));
          return more.length ? [...lines,...more].join("\n") : before;
        };
        const definition=append(target.definition,input.structured.definition);
        const example=append(target.example,input.structured.example) ?? "";
        if (definition!==target.definition || example!==target.example) {
          const result=await tx.word.updateMany({where:{id:target.id,studentId,definition:target.definition,example:target.example},
            data:{definition,example}});
          if (!result.count) throw new Error("Word changed");
          Object.assign(target,{definition,example});
        }
      }
      if (!ownExample || target.hasOwnExample) return;
      await tx.word.updateMany({
        where: { id: target.id, studentId, OR: [{ ownExample: null }, { ownExample: "" }] }, data: { ownExample },
      });
      target.hasOwnExample = true;
    }
    if (!translation || seen) {
      await fillExample(seen ?? existing);
      return { status: "existing", saved: seen ?? existing };
    }
    if (!input.confirmation || input.confirmation.translation !== existing.translation) {
      return { status: "confirm", existing: { id: existing.id, word: existing.word, translation: existing.translation }, value: translation };
    }

    const next = appendWordTranslation(existing.translation, translation);
    const { count } = await tx.word.updateMany({
      where: { id: existing.id, studentId, translation: existing.translation },
      data: { translation: next },
    });
    if (count) await fillExample(existing);
    return count ? { status: "updated", saved: { ...existing, translation: next }, savedTranslation: translation } : { status: "changed" };
  });
}
