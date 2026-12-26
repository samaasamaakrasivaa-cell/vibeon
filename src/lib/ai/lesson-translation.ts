import { dictionaryQuery } from "./dictionary";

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
      !/^[a-z0-9 '"’‘“”.,:;!?()…–—-]+$/i.test(text) ||
      /(?:\d[ ().-]*){6}|[a-z0-9]\.[a-z]{2,}|\b(?:https?|www|password|api[ -]?key|token)\b|[a-z0-9-]{30,}/i.test(text)) return null;
  return text;
}

export function translationUnit(text: string) {
  const phrase = dictionaryQuery(text);
  return !phrase ? "text" : phrase.includes(" ") ? "phrase" : "word";
}
