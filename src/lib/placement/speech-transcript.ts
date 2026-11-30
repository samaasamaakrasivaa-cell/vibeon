import "server-only";
import { createHash } from "node:crypto";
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

/** Bump when the readable transcript rules change, so an old cached display is rebuilt. */
export const TRANSCRIPT_DISPLAY_VERSION = 2;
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

/** Same spoken words, ignoring punctuation, contraction splits, stutters and ellipses. */
function spokenWords(text: string) {
  const joined = text.toLowerCase().replace(/[’‘`]/g, "'")
    .replace(new RegExp(String.raw`\b(${contractionStem})\s+(${contractionTail})\b`, "g"), "$1'$2");
  const words = joined.replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter(Boolean).map((word) => word.replace(/'/g, ""));
  return words.filter((word, i) => word !== words[i - 1]).join(" ");
}

/** Readable fallback when the model changes a word: contractions, stutters, a capital and a final stop. Grammar stays. */
export function polishTranscript(raw: string) {
  let text = raw.replace(/[’‘`]/g, "'").replace(
    new RegExp(String.raw`\b(${contractionStem})\s+(${contractionTail})\b`, "gi"),
    (_full, stem: string, tail: string) => `${stem}'${tail.toLowerCase()}`,
  );
  text = text.replace(/\b(\p{L}+)(?:\s+\1\b)+/giu, "$1").replace(/^\s*\p{Ll}/u, (letter) => letter.toUpperCase()).trim();
  return /[.!?…]["'”’)]?$/.test(text) ? text : `${text}.`;
}

/** A long silence between recognized words becomes an ellipsis the readable copy must keep. */
export function markLongPauses(text: string, words: WordTiming[], gapMs = 1500) {
  if (!text || !words?.length) return text;
  let out = "";
  let cursor = 0;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const next = words[i + 1];
    if (word.start < cursor || word.end > text.length || (next && (next.start < word.end || next.start > text.length))) return text;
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
  const candidate = typeof response.text === "string" ? response.text.trim() : "";
  const text = candidate.length > 0 && candidate.length <= 22000 && spokenWords(raw) === spokenWords(candidate)
    ? candidate : polishTranscript(raw);
  const suggestions = (Array.isArray(response.suggestions) ? response.suggestions : []).flatMap((value) => {
    const { original, possible } = value ?? {};
    return typeof original === "string" && !!original.trim() && original.length <= 120 && raw.includes(original) &&
      typeof possible === "string" && !!possible.trim() && possible.length <= 120 && original !== possible ? [{ original, possible }] : [];
  }).slice(0, 12);
  return { text, suggestions };
}
