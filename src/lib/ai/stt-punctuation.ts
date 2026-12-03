import { countKnownTeacherTerms } from "./teacher-dictation";

const word = /[\p{L}\p{M}\p{N}]+(?:[-‐‑'’][\p{L}\p{M}\p{N}]+)*/gu;
const separator = /^[,.!?;:…]?\s+$/u;
const finalMark = /^[.!?…]$/u;
const space = (text: string) => text.replace(/\s+/gu, " ");

/** Accept capitalization and punctuation additions only. Keep the recognizer's words and symbols. */
export function preservesSpeech(source: string, result: string) {
  const before = [...source.matchAll(word)];
  const after = [...result.matchAll(word)];
  if (!before.length || before.length !== after.length) return false;
  if (countKnownTeacherTerms(source) !== countKnownTeacherTerms(result)) return false;
  let beforeEnd = 0;
  let afterEnd = 0;
  for (let i = 0; i < before.length; i++) {
    const original = before[i];
    const proposed = after[i];
    const followsNumber = i > 0 && /\p{N}$/u.test(before[i - 1][0]);
    if (original[0] !== proposed[0] && (
      followsNumber || !/^[а-яё]+$/u.test(original[0]) || proposed[0] !== original[0][0].toUpperCase() + original[0].slice(1)
    )) return false;
    const oldSeparator = source.slice(beforeEnd, original.index);
    const newSeparator = result.slice(afterEnd, proposed.index);
    if (followsNumber && oldSeparator !== newSeparator) return false;
    const oldGap = space(oldSeparator);
    const newGap = space(newSeparator);
    if (oldGap !== newGap && (
      i === 0 || oldGap !== " " || !separator.test(newGap)
    )) return false;
    beforeEnd = original.index + original[0].length;
    afterEnd = proposed.index + proposed[0].length;
  }
  const oldTail = source.slice(beforeEnd);
  const newTail = result.slice(afterEnd);
  return oldTail === newTail || (!oldTail && finalMark.test(newTail));
}
