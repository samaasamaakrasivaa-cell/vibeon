import { z } from "zod";
import type { LessonEntry } from "./word-example";

// Task.content is the revisioned, copied, printed and exported source of truth.
// Keep legacy lines byte-for-byte until the teacher explicitly converts them.
export const prefix = "@wordset/v1 ";
const single = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => !/[\r\n]/.test(v));
const schema = z
  .object({
    translation: z.boolean(),
    definition: z.boolean(),
    examples: z.boolean(),
    entries: z.array(
      z
        .object({
          word: single(120),
          translation: single(200).default(""),
          definition: single(400).default(""),
          examples: z.array(single(400)).max(12).default([]),
        })
        .strict(),
    ),
  })
  .strict();
export type SetData = z.infer<typeof schema>;
export type Term = SetData["entries"][number];
export const blankTerm = (): Term => ({ word: "", translation: "", definition: "", examples: [] });
export const encodeSet = (data: SetData) => prefix + JSON.stringify(data);
export function decodeSet(content: string): SetData | undefined {
  if (!content.startsWith(prefix)) return;
  try {
    return schema.parse(JSON.parse(content.slice(prefix.length)));
  } catch {
    return;
  }
}
export function validSet(data?: SetData) {
  return (
    !!data &&
    (data.translation || data.definition) &&
    !!data.entries.length &&
    data.entries.every(
      (e) =>
        e.word.trim() &&
        ((data.translation && e.translation.trim()) || (data.definition && e.definition.trim())) &&
        e.examples.every((x) => x.trim()),
    )
  );
}
export function visibleTerms(data: SetData): LessonEntry[] {
  return data.entries.map((e) => ({
    word: e.word.trim(),
    tr: data.translation ? e.translation.trim() : "",
    definition: data.definition ? e.definition.trim() : "",
    ex: data.examples
      ? e.examples
          .map((x) => x.trim())
          .filter(Boolean)
          .join("\n")
      : "",
  }));
}
export function importSet(entries: unknown, settings: unknown) {
  if (!Array.isArray(entries) || !entries.length) return null;
  const flags = z
    .object({ translation: z.boolean(), definition: z.boolean(), examples: z.boolean() })
    .partial()
    .strict()
    .safeParse(settings);
  if (!flags.success) return null;
  const data = schema.safeParse({
    translation: entries.some((e) => e?.translation),
    definition: entries.some((e) => e?.definition),
    examples: true,
    ...flags.data,
    entries,
  });
  if (!data.success || !validSet(data.data)) return null;
  return encodeSet(data.data);
}

export function convert(entries: LessonEntry[], side: "translation" | "definition"): SetData {
  return {
    translation: side === "translation",
    definition: side === "definition",
    examples: true,
    entries: entries.map((e) => ({ ...blankTerm(), word: e.word, [side]: e.tr, examples: e.ex ? [e.ex] : [] })),
  };
}

// Stable first occurrence. Textual identity only, never fuzzy-match senses.
export function pairLists(english: LessonEntry[], russian: LessonEntry[]) {
  const rows = new Map<
    string,
    { word: string; translation: string[]; definition: string[]; examples: string[] }
  >();
  for (const [side, list] of [
    ["definition", english],
    ["translation", russian],
  ] as const) {
    for (const entry of list) {
      const key = entry.word.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
      const row = rows.get(key) ?? { word: entry.word, translation: [], definition: [], examples: [] };
      if (entry.tr && !row[side].includes(entry.tr)) row[side].push(entry.tr);
      if (entry.ex && !row.examples.includes(entry.ex)) row.examples.push(entry.ex);
      rows.set(key, row);
    }
  }
  const values = [...rows.values()];
  return {
    conflict: values.some((r) => r.translation.length > 1 || r.definition.length > 1),
    entries: values.map((r) => ({
      ...r,
      translation: r.translation.join("; "),
      definition: r.definition.join("; "),
    })),
  };
}
