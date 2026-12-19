import { readableSpeechText, sameSpeechWords } from "./speech-review";
import type { WordTiming } from "./speechkit-transcript";

const tokens = (s: string) => [...s.matchAll(/\[(?:имя|email|телефон)\]|\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{M}]+/gu)];
const key = (word: string) => word.toLowerCase();
const sentence = /[.!?…]/u;

// Transfer punctuation only at matching words. A changed ASR guess must not
// erase the punctuation elsewhere or silently change the learner's answer.
export function homeworkDisplay(raw: string, proposal: unknown, task: string) {
  const base = readableSpeechText(raw, proposal);
  // A formatted transcript that is already safe may supply paragraph breaks.
  // Never transplant punctuation across numeric separators or privacy tokens.
  const words = tokens(base);
  if (!words.length) return base;
  const candidate = typeof proposal === "string" ? tokens(proposal) : [];
  const questions = task.match(/[^?\n]+\?/gu) ?? [];
  const ends = new Set<number>();
  const starts = new Set<number>();
  const values = words.map(w => key(w[0]));
  for (const q of questions) {
    const parts = tokens(q.replace(/^\s*\d+[.)]\s*/, "")).map(w => key(w[0]));
    if (parts.length < 3) continue;
    for (let i = 0; i <= values.length - parts.length; i++) {
      if (parts.every((v, j) => values[i + j] === v)) {
        starts.add(i);
        ends.add(i + parts.length - 1);
      }
    }
  }
  let out = base.slice(0, words[0].index), offset = 0, run = 0, paragraph = 0;
  let capital = true;
  words.forEach((word, i) => {
    const next = words[i + 1];
    let gap = base.slice(word.index + word[0].length, next?.index ?? base.length);
    const value = capital ? word[0].replace(/^\p{Ll}/u, c => c.toUpperCase()) : word[0];
    out += value;
    run++; paragraph++;
    const matches = (j: number) => candidate[j] && key(candidate[j][0]) === values[i] &&
      (!next || key(candidate[j + 1]?.[0] ?? "") === values[i + 1]);
    let j = i + offset;
    if (!matches(j)) {
      for (let d = 1; d <= 6; d++) {
        if (matches(j - d)) { j -= d; break; }
        if (matches(j + d)) { j += d; break; }
      }
    }
    if (matches(j)) {
      offset = j - i;
      const after = candidate[j + 1]?.index ?? candidate[j].input!.length;
      const punctuation = candidate[j].input!.slice(candidate[j].index + candidate[j][0].length, after);
      if (!/\d/u.test(word[0]) && /^[.,!?;:…]?\s+$/u.test(punctuation) && /^[.,!?;:…]?\s+$/u.test(gap) &&
          (sentence.test(punctuation) || !sentence.test(gap))) {
        gap = punctuation.replace(/\s+$/, punctuation.includes("\n") ? "\n\n" : " ");
      }
    }
    if (ends.has(i) && /^[.,?!]?\s*$/u.test(gap)) gap = next ? "?\n\n" : "?";
    if (next && starts.has(i + 1) && /^[.,?!]?\s+$/u.test(gap)) gap = (sentence.test(gap) ? gap.trim() : ".") + "\n\n";
    if (next && /^\s+$/u.test(gap) && run >= 12 &&
        /^(however|anyway|well|actually|personally|finally|moreover|so)$/u.test(values[i + 1])) gap = ". ";
    if (sentence.test(gap) && paragraph >= 60 && next && /\s$/u.test(gap)) gap = gap.trimEnd() + "\n\n";
    if (gap.includes("\n")) paragraph = 0;
    capital = sentence.test(gap) || gap.includes("\n");
    if (capital) run = 0;
    out += gap;
  });
  return sameSpeechWords(raw, out) ? out : base;
}

export function needsSpeechFormatting(text: string) {
  return text.split(/[.!?…\n]/u).some(part => tokens(part).length > 65);
}

// A changed word gets no timing. Resume only on a matching sequence.
export function alignSpeechTimes(raw: string, display: string, times: WordTiming[]) {
  if (!Array.isArray(times) || !times.length || times.length > 5000 ||
    times.some(t => !t || ![t.start,t.end,t.fromMs,t.toMs].every(Number.isSafeInteger) ||
      t.start<0 || t.end>raw.length || t.start>=t.end || t.fromMs<0 || t.fromMs>=t.toMs || t.toMs>603000)) return [];
  const original = tokens(raw), target = tokens(display);
  const result: WordTiming[] = [];
  let pos = 0, timeIndex = 0;
  for (const [i, word] of target.entries()) {
    const match = (j: number) => original[j] && key(original[j][0]) === key(word[0]);
    if (!match(pos)) {
      const advance = original.slice(pos, pos + 12).findIndex((_, k) => match(pos + k) &&
        key(original[pos + k + 1]?.[0] ?? "") === key(target[i + 1]?.[0] ?? ""));
      if (advance < 0) continue;
      pos += advance;
    }
    const token = original[pos++];
    while (times[timeIndex]?.end <= token.index) timeIndex++;
    const time = times[timeIndex];
    if (time && time.start <= token.index && time.end >= token.index + token[0].length) {
      result.push({ start: word.index, end: word.index + word[0].length, fromMs: time.fromMs, toMs: time.toMs });
    }
  }
  return result;
}
