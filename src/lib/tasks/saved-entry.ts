import { wordTranslations } from "../student/word-translations";
import type { LessonEntry } from "./word-example";
type PersonalEntry = {
  definition?: string | null;
  example?: string | null;
  word: string;
  translation: string | null;
  hasOwnExample?: boolean;
};

const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

export function savedEntry<T extends PersonalEntry>(words: T[], entry: LessonEntry) {
  const word = normalize(entry.word.slice(0, 120));
  const translation = normalize(entry.tr.slice(0, 200));
  return words.find(
    (item) =>
      normalize(item.word) === word &&
      (entry.definition === undefined ||
        ((!entry.definition || item.definition?.split("\n").includes(entry.definition)) &&
          (!entry.ex || entry.ex.split("\n").every((ex) => item.example?.split("\n").includes(ex))))) &&
      (!translation || wordTranslations(item.translation).some((value) => normalize(value) === translation)),
  );
}
