import "server-only";
import { createHash } from "node:crypto";
import { locateSpeechQuote, possibleSpeechRecognition, speechSurfaceOnly } from "../ai/speech-review";
import { annotationRevision, EDIT_CATEGORIES, EDIT_KINDS, parsePlacementEdits, type AnnotationDecision, type ResponseEdit } from "./ai-feedback";
import { RUB_V2 } from "./rubric";
import type { PState, SpeakItem } from "./engine";
import { speechSource, speechTranscript, transcriptDisplays } from "./speech-transcript";
import { teacherReview } from "./teacher-review";
import { wsReviewVersion } from "./ws-review-confirmation";

type Category = "grammar" | "vocabulary" | "collocation" | "register" | "phrasing" | "cohesion" | "transcription";
const categories: readonly Category[] = ["grammar", "vocabulary", "collocation", "register", "phrasing", "cohesion", "transcription"];
const privateQuote = /\[(?:имя|email|телефон|unclear)\]/iu;
const object = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const short = (value: unknown, limit: number) => typeof value === "string" && value.trim().length <= limit ? value.trim() : "";
const overlaps = (a: ResponseEdit, b: ResponseEdit) => a.part === b.part && a.start < b.end && b.start < a.end;

export type SpeakingLanguageInput = {
  questions: string[];
  instructions: string;
  answers: string[];
  recognition?: { quote: string; confidence: number }[][];
  lang?: "ru" | "en";
};
export type SpeakingLanguageAnalysis = {
  source: string;
  revision: string;
  at: string;
  edits: ResponseEdit[];
  unplaced: number;
};

export class SpeakingLanguageReplyError extends Error {
  constructor(public reason: "format" | "coverage") { super(reason); }
}

const questionNumber = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) ? value :
    typeof value === "string" && /^[1-9]\d{0,2}$/u.test(value.trim()) ? Number(value) : null;

/** Allow a JSON object in a Markdown fence or with surrounding provider text. */
export function parseSpeakingLanguageReply(text: string, input: SpeakingLanguageInput) {
  let reply: unknown;
  try {
    const start = text.indexOf("{"), end = text.lastIndexOf("}");
    if (start < 0 || end <= start) throw new SpeakingLanguageReplyError("format");
    reply = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new SpeakingLanguageReplyError("format");
  }
  return parseSpeakingLanguage(reply, input);
}

/** Repeated quotes require the model to identify their occurrence in the same question. */
export function parseSpeakingLanguage(raw: unknown, input: SpeakingLanguageInput) {
  const { reviewed, edits: rows } = object(raw);
  if (!Array.isArray(reviewed) || !Array.isArray(rows) || rows.length > 200) throw new SpeakingLanguageReplyError("format");
  const expected = input.answers.flatMap((answer, i) => answer.trim() ? [i + 1] : []);
  const numbers = reviewed.map(questionNumber);
  if (new Set(numbers).size !== expected.length || numbers.length !== expected.length ||
      expected.some((part) => !numbers.includes(part))) throw new SpeakingLanguageReplyError("coverage");
  let unplaced = 0;
  const edits: ResponseEdit[] = [];
  for (const value of rows) {
    const row = object(value), category = categories.find((key) => key === row.category);
    const part = (questionNumber(row.part) ?? 0) - 1;
    const text = input.answers[part] ?? "";
    const original = short(row.original, 300), corrected = short(row.corrected, 500), explanation = short(row.explanation, 700);
    const start = locateSpeechQuote(text, original, typeof row.occurrence === "number" ? row.occurrence : undefined);
    if (!category || !text || !original || !explanation || start < 0 || typeof row.corrected !== "string" ||
        row.corrected.trim().length > 500 || privateQuote.test(original + corrected) ||
        (category !== "transcription" && speechSurfaceOnly(original, corrected))) {
      unplaced++;
      continue;
    }
    const observed = category === "transcription" || row.kind === "uncertain" || possibleSpeechRecognition(original, corrected, category);
    if (observed && corrected && speechSurfaceOnly(original, corrected)) continue;
    const criterion = category === "grammar" || category === "phrasing" ? "grammar" : category === "cohesion" ? "discourse" : "vocabulary";
    const kind = observed ? "uncertain" : row.kind === "context" || row.kind === "suggestion" ? row.kind : "error";
    const edit: ResponseEdit = { part, start, end: start + original.length, original, corrected, explanation, criterion,
      category: observed ? "transcription" : category, kind, topic: short(row.topic, 160) || undefined };
    if (!edits.some((previous) => overlaps(edit, previous) && previous.start === edit.start && previous.end === edit.end &&
        previous.category === edit.category && previous.corrected === edit.corrected)) edits.push(edit);
  }
  const uncertain = edits.filter((edit) => edit.kind === "uncertain");
  return { edits: edits.filter((edit) => edit.kind === "uncertain" || !uncertain.some((note) => overlaps(edit, note)))
    .sort((a, b) => a.part - b.part || a.start - b.start), unplaced };
}

export function speakingLanguageSource(state: PState, review: unknown) {
  const item = state.speaking ? state.items[state.speaking.id] as SpeakItem | undefined : undefined;
  if (!item || item.type !== "speaking") return null;
  const version = wsReviewVersion(state, (review ?? {}) as Record<string, unknown>, "speaking");
  if (!version) return null;
  const source = speechSource(state), current = transcriptDisplays(review, source);
  const raw = speechTranscript(state, teacherReview({ review, level: null, reviewedAt: null }));
  const questions = item.questions.map(({ q }) => q);
  const instructions = item.intro_en ?? item.intro_ru;
  const recorded = questions.map((_, i) => !!state.speaking?.rec?.[String(i + 1)]);
  const answers = recorded.map((exists, i) => exists ? current[i]?.text ?? "" : "");
  if (!raw.matched || !recorded.some(Boolean) || recorded.some((exists, i) => exists && (!answers[i].trim() || !raw.texts[i]?.trim()))) return null;
  const revision = createHash("sha256").update(JSON.stringify([
    "speaking-language-v1", source, version.fingerprint, instructions, questions, raw.texts, raw.english, raw.timings, answers,
    recorded.map((exists, i) => exists ? current[i]?.version ?? null : null),
  ])).digest("hex");
  return { source, revision, version, instructions, questions, answers, raw };
}

export function currentSpeakingLanguage(state: PState, review: unknown): SpeakingLanguageAnalysis | null {
  const saved = (review as { speakingLanguage?: SpeakingLanguageAnalysis } | null)?.speakingLanguage;
  if (!saved) return null;
  const source = speakingLanguageSource(state, review);
  return source?.revision === saved.revision && source.source === saved.source && Array.isArray(saved.edits) ? saved : null;
}

/** Review the exact draft annotation, never the source transcript or a committed mark. */
export function changeSpeakingLanguageAnnotation(analysis: SpeakingLanguageAnalysis, answers: string[], change: AnnotationDecision) {
  if (!change || !Number.isInteger(change.index) || !["accepted", "dismissed", "restored"].includes(change.decision)) return null;
  const adding = change.index === -1 && change.decision === "accepted" && change.add;
  const previous = adding ? undefined : analysis.edits[change.index];
  const annotation = adding ? parsePlacementEdits([{ ...adding, part: adding.part + 1, corrected: change.corrected,
    explanation: change.explanation, category: change.category, kind: change.kind }], {
    kind: "speaking", answers, criteria: RUB_V2.speaking.map(({ id }) => ({ id, name: id, level: "", below: "" })),
  }).edits[0] : previous;
  if (!annotation || (!adding && annotationRevision(annotation) !== change.current) ||
      answers[annotation.part]?.slice(annotation.start, annotation.end) !== annotation.original ||
      annotation.start < 0 || annotation.end <= annotation.start) return null;
  let edited: ResponseEdit;
  if (change.decision === "dismissed" || change.decision === "restored") {
    if (adding || change.decision === "restored" && annotation.decision !== "dismissed") return null;
    edited = { ...annotation, decision: change.decision === "dismissed" ? "dismissed" : undefined };
  } else {
    const category = change.category ?? annotation.category;
    if (!category || !EDIT_CATEGORIES.includes(category) || ["transcription", "pronunciation", "spelling", "punctuation"].includes(category) ||
        annotation.kind === "uncertain" || change.kind === "uncertain" || (change.kind && !EDIT_KINDS.includes(change.kind))) return null;
    const corrected = change.corrected === undefined ? annotation.corrected : short(change.corrected, 700);
    const explanation = change.explanation === undefined ? annotation.explanation : short(change.explanation, 1600);
    if (!explanation || corrected === annotation.original || (change.corrected !== undefined && typeof change.corrected !== "string") ||
        (typeof change.corrected === "string" && change.corrected.trim().length > 700)) return null;
    // Locally edited category determines the relevant rubric criterion when the teacher changes it.
    const criterion = category === annotation.category ? annotation.criterion : category === "grammar" || category === "phrasing" ? "grammar" : category === "cohesion" ? "discourse" : "vocabulary";
    if (!RUB_V2.speaking.some(c => c.id === criterion && c.id !== "pronunciation")) return null;
    edited = { ...annotation, category, criterion, corrected, explanation, kind: category === "range" ? "suggestion" : change.kind ?? annotation.kind, decision: "accepted" };
  }
  if (adding && analysis.edits.some(edit => annotationRevision({ ...edit, decision: undefined }) === annotationRevision(annotation))) return null;
  const index = adding ? analysis.edits.length : change.index;
  const edits = adding ? [...analysis.edits, edited] : analysis.edits.map((edit, i) => i === index ? edited : edit);
  return { edits, index, previous: previous ?? null, next: edited };
}

export function rubricSpeakingEvidence(answers: string[], edits: ResponseEdit[]) {
  const current = edits.filter((edit) => edit.start >= 0 && edit.end > edit.start &&
    answers[edit.part]?.slice(edit.start, edit.end) === edit.original && edit.decision !== "dismissed");
  const uncertain = current.filter((edit) => edit.kind === "uncertain" || edit.category === "transcription");
  const readable = answers.map((text, part) => {
    let result = "", cursor = 0;
    for (const range of uncertain.filter((edit) => edit.part === part).sort((a, b) => a.start - b.start)) {
      if (range.start >= cursor) result += text.slice(cursor, range.start) + " [unclear] ";
      cursor = Math.max(cursor, range.end);
    }
    return (result + text.slice(cursor)).trim();
  });
  const verified = current.filter((edit) => edit.kind === "error" && !uncertain.some((note) => overlaps(edit, note)));
  return {
    readable,
    verified,
    excluded: edits.filter(e => e.decision === "dismissed" && e.start >= 0 && e.end > e.start &&
      readable[e.part]?.slice(e.start, e.end) === e.original)
      .map(e => ({ question: e.part + 1, original: e.original })),
    examples: verified.slice(0, 40).map(({ part, category, original, corrected }) => ({ question: part + 1, category, original, corrected })),
  };
}
