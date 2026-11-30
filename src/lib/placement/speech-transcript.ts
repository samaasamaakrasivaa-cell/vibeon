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
export const TRANSCRIPT_DISPLAY_VERSION = 3;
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
const sentenceBreakAt: Record<string, number> = { but: 7, so: 7, because: 7, and: 14 };

function joinClitics(text: string) {
  return text
    .replace(new RegExp(String.raw`\b(${contractionStem})\s+(${contractionTail})\b`, "gi"), (_full, stem: string, tail: string) => `${stem}'${tail.toLowerCase()}`)
    .replace(/\b(\p{L}{2,})\s+s\b/giu, (_full, word: string) => `${word}'s`);
}

function tokenCore(token: string) {
  return token.toLowerCase().replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "");
}

function isPronounI(word: string) {
  return /^i(?:['’](?:d|m|re|ve|ll|s))?$/.test(word);
}

function withEnding(token: string, ending: string) {
  if (!ending || /[.!?…]/.test(token)) return token;
  return `${token.replace(/[,:;]+$/u, "")}${ending}`;
}

/** Immediate repeated words and short phrases are one stutter, not a new thought. */
function collapseRepeats(tokens: string[]) {
  let next = tokens.slice();
  for (let guard = 0; guard < 8; guard++) {
    const folded: string[] = [];
    let removed = false;
    for (const token of next) {
      const prev = folded[folded.length - 1];
      const prevCore = prev ? tokenCore(prev) : "";
      const core = tokenCore(token);
      if (prev && prevCore && prevCore === core) {
        folded[folded.length - 1] = withEnding(prev, token.match(/[.!?…,;:]+['"”’)]*$/u)?.[0] ?? "");
        removed = true;
      } else folded.push(token);
    }
    next = folded;
    let phrase = false;
    for (let size = 4; size >= 2 && !phrase; size--) {
      for (let i = 0; i + size * 2 <= next.length; i++) {
        const same = Array.from({ length: size }, (_, k) => tokenCore(next[i + k]) && tokenCore(next[i + k]) === tokenCore(next[i + size + k])).every(Boolean);
        if (!same) continue;
        const ending = next[i + size * 2 - 1].match(/[.!?…,;:]+['"”’)]*$/u)?.[0] ?? "";
        next[i + size - 1] = withEnding(next[i + size - 1], ending);
        next.splice(i + size, size);
        phrase = true;
        break;
      }
    }
    if (!removed && !phrase) break;
  }
  return next;
}

function breakLongSentences(tokens: string[]) {
  const out: string[] = [];
  let count = 0;
  const rest = (from: number) => tokens.slice(from).filter((token) => tokenCore(token)).length;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const word = tokenCore(token);
    const prev = out[out.length - 1];
    const closed = !prev || /[.!?…]['"”’)]*$/u.test(prev);
    const threshold = sentenceBreakAt[word] ?? (isPronounI(word) ? 8 : 0);
    if (!closed && threshold && count >= threshold && rest(i) >= 3) {
      out[out.length - 1] = withEnding(prev, ".");
      count = 0;
    }
    out.push(token);
    if (/[.!?…]['"”’)]*$/u.test(token)) count = 0;
    else if (word) count++;
  }
  return out;
}

function capitalizeTokens(tokens: string[]) {
  let sentenceStart = true;
  return tokens.map((token) => {
    if (!tokenCore(token)) {
      if (/[.!?]/.test(token)) sentenceStart = true;
      return token;
    }
    let next = token;
    const word = tokenCore(next);
    if (isPronounI(word)) next = next.replace(/^i/i, "I");
    else if (word === "ai") next = next.replace(/^ai/i, "AI");
    if (sentenceStart) next = next.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
    sentenceStart = /[.!?]['"”’)]*$/u.test(next);
    return next;
  });
}

/** Sentences, capitals, contractions and stutters. Spoken words and grammar stay. */
export function polishTranscript(raw: string) {
  const paragraphs = joinClitics(raw).split(/\n+/).map((paragraph) => {
    const tokens = capitalizeTokens(breakLongSentences(collapseRepeats(paragraph.trim().split(/\s+/).filter(Boolean))));
    const text = tokens.join(" ").trim();
    if (!text) return "";
    return /[.!?…]['"”’)]*$/u.test(text) ? text : `${text}.`;
  }).filter(Boolean);
  return paragraphs.join("\n");
}

/** Same spoken words, ignoring punctuation, contraction splits, stutters and ellipses. */
function spokenWords(text: string) {
  const joined = joinClitics(text.toLowerCase().replace(/[’‘`]/g, "'"));
  const words = joined.replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter(Boolean).map((word) => word.replace(/'/g, ""));
  return collapseRepeats(words).join(" ");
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
  const accepted = candidate.length > 0 && candidate.length <= 22000 && spokenWords(raw) === spokenWords(candidate);
  const text = polishTranscript(accepted ? candidate : raw);
  const suggestions = (Array.isArray(response.suggestions) ? response.suggestions : []).flatMap((value) => {
    const { original, possible } = value ?? {};
    return typeof original === "string" && !!original.trim() && original.length <= 120 && raw.includes(original) &&
      typeof possible === "string" && !!possible.trim() && possible.length <= 120 && original !== possible ? [{ original, possible }] : [];
  }).slice(0, 12);
  return { text, suggestions };
}
