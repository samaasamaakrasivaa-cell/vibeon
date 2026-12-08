import { shuffle } from "../tasks/parse";

export function sentenceBank(words: string[], seed: string) {
  // The visible order must depend on the multiset, never on the answer's ordering.
  return shuffle([...words].sort(), seed);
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
