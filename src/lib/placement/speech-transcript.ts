import "server-only";
import { createHash } from "node:crypto";
import { locateSpeechQuote, readableSpeechText } from "../ai/speech-review";
import type { WordTiming } from "../ai/speechkit-transcript";
import type { PState, SpeakItem } from "./engine";
import { teacherReview } from "./teacher-review";

export function speechSource(st: PState) {
  if (!st.speaking) return "";
  const refs = Object.entries(st.speaking.rec ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return createHash("sha256").update(JSON.stringify([st.speaking.id, refs])).digest("hex");
}

export function speechTranscript(st: PState, review: ReturnType<typeof teacherReview>) {
  const source = speechSource(st);
  const cached = review.stored.speechTranscript as { source?: string; texts?: string[]; english?: number[]; timings?: WordTiming[][] } | undefined;
  if (source && cached?.source === source && Array.isArray(cached.texts)) return { source, texts: cached.texts, matched: true, english: Array.isArray(cached.english) ? cached.english : [], timings: cached.timings ?? [] };
  const item = st.speaking && st.items[st.speaking.id] as SpeakItem | undefined;
  const old = review.active.ai?.speaking ?? review.stored.ai?.speaking ?? review.active.legacyReview?.ai?.speaking;
  if (source && old?.source === source && Array.isArray(old.transcripts)) return { source, texts: old.transcripts, matched: true, english: [] as number[], timings: [] as WordTiming[][] };
  // Historical scores may lack recording identity. Keep the original transcript available as an archive.
  const texts = item && !cached && !st.wsExtra?.speaking && old?.level === item.level && Array.isArray(old.transcripts) &&
    old.transcripts.length === item.questions.length ? old.transcripts : [];
  return { source, texts, matched: false, english: [] as number[], timings: [] as WordTiming[][] };
}

/** v4 displays are snapshots with their own annotation offsets. Keep existing ones readable. */
export const TRANSCRIPT_DISPLAY_VERSION = 4;
export type TranscriptDisplay = { text?: string; suggestions?: { original: string; possible: string }[]; phonetics?: string; version?: number };

export function transcriptDisplays(review: unknown, source: string) {
  const saved = (review as { speechDisplay?: { source: string; questions: Record<string, TranscriptDisplay> } } | null)?.speechDisplay;
  if (saved?.source !== source) return {};
  return Object.fromEntries(Object.entries(saved.questions).map(([key, display]) => [
    key, display?.version === TRANSCRIPT_DISPLAY_VERSION && display.text ? display : { phonetics: display?.phonetics },
  ]));
}

const contractionStem = "i|you|he|she|it|we|they|there|that|what|who|let|can|won|don|didn|isn|wasn|weren|couldn|wouldn|shouldn|hasn|haven|hadn|aren";
const contractionTail = "m|re|s|ve|d|ll|t";

function joinClitics(text: string) {
  return text
    .replace(new RegExp(String.raw`\b(${contractionStem})[\t ]+(${contractionTail})\b`, "gi"),
      (original, stem: string, tail: string) => tail !== tail.toLowerCase() ? original : `${stem}'${tail}`)
    .replace(/\b(today|yesterday|tomorrow)[\t ]+s\b/gu, "$1's");
}

/**
 * SpeechKit stores each recognized chunk on its own line and adds a period.
 * A messenger transcript keeps those chunks in one breath: a comma, or an ellipsis after a long pause.
 */
export function flowTranscript(text: string, words: WordTiming[] = []) {
  const lines: { start: number; end: number; core: string }[] = [];
  for (const match of text.matchAll(/[^\n]+/g)) {
    const leading = match[0].length - match[0].trimStart().length;
    const trailing = match[0].length - match[0].trimEnd().length;
    const start = match.index + leading;
    const end = match.index + match[0].length - trailing;
    const raw = text.slice(start, end);
    const abbreviation = /(?:\b(?:Dr|Mr|Mrs|Ms|St|Jr|Sr|Prof|e\.g|i\.e)\.|(?:\b[A-Z]\.){2,})$/u.test(raw);
    const core = abbreviation ? raw : raw.replace(/(?<!\.)\.$/u, "");
    if (core.trim()) lines.push({ start, end, core });
  }
  if (lines.length < 2) return markLongPauses(text, words).trim();
  const bodies = lines.map((line) => {
    const local = words.flatMap((word) => {
      if (word.start < line.start || word.end > line.end) return [];
      const start = word.start - line.start;
      const end = word.end - line.start;
      return end <= line.core.length ? [{ ...word, start, end }] : [];
    });
    return markLongPauses(line.core, local);
  });
  return bodies.map((body, index) => {
    if (index === 0) return body;
    const previousBody = bodies[index - 1];
    const previous = words.filter((word) => word.end <= lines[index - 1].end).at(-1);
    const next = words.find((word) => word.start >= lines[index].start);
    const pause = !!previous && !!next && next.fromMs - previous.toMs >= 1500;
    const separator = /(?:…|\.{3})$/u.test(previousBody) ? " " : pause ? " … " : /[.!?]$/u.test(previousBody) ? " " : ", ";
    return `${separator}${body}`;
  }).join("");
}

export function polishTranscript(raw: string, words: WordTiming[] = []) {
  return readableSpeechText(joinClitics(flowTranscript(raw, words)));
}

/** Keep pauses and privacy masks tied to the same words after formatting. */
function markedPositions(text: string) {
  let words = 0;
  const positions: string[] = [];
  for (const [part] of text.normalize("NFC").matchAll(/\[(?:имя|email|телефон)\]|\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{M}]+|…|\.{3}/gu)) {
    if (part === "…" || part === "...") positions.push(`…${words}`);
    else {
      if (part.startsWith("[")) positions.push(`${part}${words}`);
      words++;
    }
  }
  return positions.join(",");
}

/** A long silence between recognized words becomes an ellipsis the readable copy must keep. */
export function markLongPauses(text: string, words: WordTiming[], gapMs = 1500) {
  if (!text || !words?.length) return text;
  let out = "";
  let cursor = 0;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const next = words[i + 1];
    if (![word.start, word.end, word.fromMs, word.toMs].every(Number.isSafeInteger) || word.start < cursor ||
        word.end <= word.start || word.end > text.length || word.fromMs < 0 || word.toMs <= word.fromMs ||
        (next && (next.start < word.end || next.start > text.length || next.fromMs < word.fromMs))) return text;
    out += text.slice(cursor, word.end);
    if (!next) { cursor = word.end; break; }
    const between = text.slice(word.end, next.start);
    if (next.fromMs - word.toMs >= gapMs && /^\s*$/.test(between) && !/[.!?…]/.test(between)) {
      out += " … ";
      cursor = next.start;
    } else cursor = word.end;
  }
  return out + text.slice(cursor);
}

export function formatTranscript(raw: string, response: { text?: unknown; suggestions?: unknown }): TranscriptDisplay {
  const source = flowTranscript(raw);
  const candidate = typeof response.text === "string" ? response.text.trim() : "";
  const preservesMarkers = candidate.length <= 22000 && !/[\r\n]/u.test(candidate) && markedPositions(source) === markedPositions(candidate);
  const text = readableSpeechText(joinClitics(source), preservesMarkers ? candidate : undefined);
  const suggestions = (Array.isArray(response.suggestions) ? response.suggestions : []).flatMap((value) => {
    const { original, possible, occurrence } = value ?? {};
    return typeof original === "string" && original.length <= 120 && locateSpeechQuote(source, original, occurrence) >= 0 &&
      typeof possible === "string" && !!possible.trim() && possible.length <= 120 && original !== possible &&
      !/\[(?:имя|email|телефон)\]/iu.test(original + possible) ? [{ original, possible }] : [];
  }).slice(0, 12);
  return { text, suggestions };
}
