export type LessonEntry = { word: string; tr: string; ex: string; definition?: string };
export type WordExample = { word: string; tr: string; text: string };

export const wordExampleKey = (index: number) => `wordExample:${index}`;

// A changed or reordered set must never attach another term's answer to this card.
export function readWordExample(value: unknown, entry: LessonEntry): string | undefined {
  if (!value || typeof value !== "object") return;
  const answer = value as Partial<WordExample>;
  if (answer.word === entry.word && answer.tr === entry.tr &&
      typeof answer.text === "string" && answer.text.length <= 400) return answer.text;
}
