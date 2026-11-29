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

export type TranscriptDisplay = { text?: string; suggestions?: { original: string; possible: string }[]; phonetics?: string };

export function transcriptDisplays(review: unknown, source: string) {
  const saved = (review as { speechDisplay?: { source: string; questions: Record<string, TranscriptDisplay> } } | null)?.speechDisplay;
  return saved?.source === source ? saved.questions : {};
}

export function formatTranscript(raw: string, response: { text?: unknown; suggestions?: unknown }): TranscriptDisplay {
  const letters = (text: string) => text.toLowerCase()
    .replace(/\b(i|you|he|she|it|we|they|there|that|what|who)\s+(m|re|s|ve|d|ll)\b/g, "$1'$2")
    .replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
  const text = typeof response.text === "string" && response.text.length <= 22000 && letters(raw) === letters(response.text)
    ? response.text.trim() : raw;
  const suggestions = (Array.isArray(response.suggestions) ? response.suggestions : []).flatMap((value) => {
    const { original, possible } = value ?? {};
    return typeof original === "string" && !!original.trim() && original.length <= 120 && raw.includes(original) &&
      typeof possible === "string" && !!possible.trim() && possible.length <= 120 && original !== possible ? [{ original, possible }] : [];
  }).slice(0, 12);
  return { text, suggestions };
}
