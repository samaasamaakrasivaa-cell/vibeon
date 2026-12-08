import { shuffle } from "../tasks/parse";

export function sentenceBank(words: string[], seed: string) {
  const tokens = shuffle(words, seed);
  if (tokens.every((token, index) => token === words[index])) {
    const swap = tokens.findIndex(token => token !== tokens[0]);
    if (swap > 0) [tokens[0], tokens[swap]] = [tokens[swap], tokens[0]];
  }
  return tokens;
}

export function sentenceOrder(value: string, count: number): number[] | null {
  if (!value) return [];
  let order: unknown;
  try { order = JSON.parse(value); } catch { return null; }
  if (!Array.isArray(order) || order.length > count || new Set(order).size !== order.length ||
    order.some(index => !Number.isInteger(index) || index < 0 || index >= count)) return null;
  return order;
}

export function sentenceText(tokens: string[], order: number[]) {
  return order.map(index => tokens[index]).join(" ");
}
