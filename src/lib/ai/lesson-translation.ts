import { dictionaryQuery, mockDictionary } from "./dictionary";

export const translationLimit = 500;
export const translationRubles = (characters: number) => characters * 500.4 / 1_000_000;
export type TranslationSource = "mock" | "yandex-translate";
export type TranslationResult = {
  translations: string[]; source: TranslationSource; characters: number; personal?: string[];
} | { error: "input" | "unavailable" | "limit" | "timeout" };

// Whitespace is normalized before validation and counting. Never return a prefix.
export function translationText(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 2000) return null;
  const text = raw.replace(/\s+/g, " ").trim();
  if (text.length > translationLimit || !/[a-z]/i.test(text) ||
      !/^[a-z0-9 '"’‘“”«».,:;!?()…–—-]+$/i.test(text) ||
      /(?:\d[ ().-]*){6}|[a-z0-9]\.[a-z]{2,}|\b(?:https?|www|password|api[ -]?key|token)\b|[a-z0-9-]{30,}/i.test(text)) return null;
  return text;
}

// Only the dictionary entry is cleaned. Keep the exact selection for source checks and Translate.
export function lessonHeadword(raw: string) {
  const text = translationText(raw);
  if (!text) return null;
  const unwrapped = text.replace(/^[("“«‘']+/, "").replace(/[)"”».,:;!?…]+$/, "");
  // Keep a plural possessive apostrophe, but unwrap paired quotation marks.
  const bare = /s[’']$/i.test(unwrapped) && !/^['‘]/.test(text) ? unwrapped
    : unwrapped.replace(/[’']$/, "").replace(/[.,:;!?…]+$/, "");
  const word = dictionaryQuery(bare);
  if (!word) return null;
  // A complete, capitalised sentence with final punctuation is for reading.
  if (word.includes(" ") && /^[A-Z]/.test(word) && /[.!?…][)"”»’']*$/.test(text)) return null;
  return word;
}

export function translationUnit(text: string) {
  const phrase = dictionaryQuery(text);
  return !phrase ? "text" : phrase.includes(" ") ? "phrase" : "word";
}

// Offline UI fixtures only. Translate v2 returns one string per input text.
export function mockLessonTranslation(text: string) {
  const examples = new Map([
    ["book", "учебник"],
    ["boss.", "босс."],
    ["We can book a table.", "Мы можем забронировать столик."],
    ["We'll put the meeting off until Friday.", "Перенесём встречу на пятницу."],
    ["I put the meeting off because two people could not attend today", "Я перенёс встречу, потому что двое не смогли сегодня прийти."],
    ["The smell put me off.", "Запах меня оттолкнул."],
  ]);
  const example = examples.get(text);
  return example ? [example] : mockDictionary(text).slice(0, 1);
}
