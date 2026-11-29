type Alternative = {
  text?: string;
  confidence?: string | number;
  words?: { text?: string; startTimeMs?: string; endTimeMs?: string }[];
};
type SpeechEvent = { final?: { alternatives?: Alternative[] } };

export type WordTiming = { start: number; end: number; fromMs: number; toMs: number; confidence?: number };
export type RecognizedSpeech = { text: string; words: WordTiming[] };

export function speechKitRecognition(body: string): RecognizedSpeech {
  const input = body.trim();
  if (!input) return { text: "", words: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    // The REST response streams one JSON message per line.
    parsed = input.split(/\r?\n(?=\{)/).map((line) => JSON.parse(line));
  }
  const events = Array.isArray(parsed) ? parsed : [parsed];
  let text = "";
  const words: WordTiming[] = [];
  for (const event of events as { result?: SpeechEvent }[]) {
    const alternative = event?.result?.final?.alternatives?.[0];
    if (typeof alternative?.text !== "string" || !alternative.text.trim()) continue;
    const phrase = alternative.text.trim().replace(/\p{L}/u, (letter) => letter.toUpperCase());
    if (text) text += "\n";
    const offset = text.length;
    const wordTimings: WordTiming[] = [];
    const confidence = Number(alternative.confidence);
    let cursor = 0;
    let valid = true;
    for (const word of alternative.words ?? []) {
      const token = word.text;
      const start = token && phrase.toLowerCase().indexOf(token.toLowerCase(), cursor);
      const fromMs = Number(word.startTimeMs), toMs = Number(word.endTimeMs);
      if (!token || typeof start !== "number" || start < 0 || /[\p{L}\p{N}]/u.test(phrase.slice(cursor, start)) ||
          !Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs < 0 || toMs <= fromMs) {
        valid = false;
        break;
      }
      cursor = start + token.length;
      wordTimings.push({ start: offset + start, end: offset + cursor, fromMs, toMs, ...(confidence > 0 && confidence <= 1 ? { confidence } : {}) });
    }
    if (valid && !/[\p{L}\p{N}]/u.test(phrase.slice(cursor))) words.push(...wordTimings);
    text += /[.!?…]["'”’)]?$/.test(phrase) ? phrase : `${phrase}.`;
  }
  return { text, words };
}

export function timingForSpan(text: string, words: WordTiming[], start: number, end: number) {
  const covered = words.filter((word) => word.start < end && word.end > start);
  if (!covered.length) return;
  let cursor = start;
  for (const word of covered) {
    if (/[\p{L}\p{N}]/u.test(text.slice(cursor, Math.max(cursor, word.start)))) return;
    cursor = Math.max(cursor, word.end);
  }
  if (cursor < end && /[\p{L}\p{N}]/u.test(text.slice(cursor, end))) return;
  const confidence = covered.every((word) => word.confidence !== undefined)
    ? Math.min(...covered.map((word) => word.confidence!)) : undefined;
  return { fromMs: covered[0].fromMs, toMs: covered.at(-1)!.toMs, ...(confidence !== undefined ? { confidence } : {}) };
}

export function recognitionEvidence(text: string, words: WordTiming[]) {
  const groups: { start: number; end: number; confidence: number }[] = [];
  for (const { start, end, confidence } of words) {
    if (confidence === undefined) continue;
    const previous = groups.at(-1);
    if (previous?.confidence === confidence && !/[\p{L}\p{N}]/u.test(text.slice(previous.end, start))) previous.end = end;
    else groups.push({ start, end, confidence });
  }
  return groups.map(({ start, end, confidence }) => ({ quote: text.slice(start, end), confidence }));
}
