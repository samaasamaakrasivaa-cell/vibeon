import type { Ege38Draft, Ege38Report } from "./ege-writing-38";
import type { ArrowAcceptances } from "./homework-arrow";
import type { HomeworkDiscussions } from "./homework-discussion";
import { z } from "zod";
import { hasHighlight, requiredHighlight } from "./tasks/homework-shape";
import { parse } from "./tasks/parse";
import { imageAnswerOn, imageAnswerPrompts, materialWriting } from "./tasks/image-answer";

export const writingCategories = ["grammar", "vocabulary", "collocation", "punctuation", "spelling", "typo", "register", "cohesion"] as const;
export const writingColors = ["green", "orange", "red"] as const;
const spanKinds = [...writingCategories, "comment", "bold", "italic", "highlight", ...writingColors] as const;
export const maxWritingText = 20_000;

export const writingSpan = z.object({
  start: z.number().int().min(0), end: z.number().int().positive(),
  kind: z.enum(spanKinds), note: z.string().max(800).optional(),
  replacement: z.string().max(500).optional(), ai: z.boolean().optional(), local: z.literal(true).optional(), countsAsError: z.boolean().optional(),
});
export const writingField = z.object({ text: z.string().max(maxWritingText), spans: z.array(writingSpan).max(400) })
  .refine(({ text, spans }) => spans.every(({ start, end }) => start < end && end <= text.length));
export const writingFeedback = z.object({
  correct: z.boolean(),
  note: z.string().max(1200).optional(),
  fields: z.record(writingField),
});
export type WritingKind = typeof spanKinds[number];
export type WritingColor = typeof writingColors[number];
export type WritingSpan = z.infer<typeof writingSpan>;
export type WritingField = z.infer<typeof writingField>;
export type WritingFeedback = z.infer<typeof writingFeedback>;

export type WritingValues = Record<string, string>;
type PublishedCheck = {
  ai?: import("../components/ai/AiCheckView").AiCheck;
  ai2?: import("../components/ai/AiReviewPanel").StudentCheckData;
};
export type WritingAttempt = PublishedCheck & { partial?: boolean; values: WritingValues; feedback: WritingFeedback; returnedAt: string; legacyComment?: string; comment?: string; ege38?: Ege38Report; ege38Slots?: Record<string, Ege38Report>; speaking4?: import("./speaking4-review").Speaking4Report; speaking4Slots?: Record<string, import("./speaking4-review").Speaking4Report> };
export type WritingExercise = {
  comment?: string;
  draft?: WritingFeedback;
  draftSource?: string;
  published?: WritingFeedback;
  attempts?: WritingAttempt[];
  revision?: WritingValues;
  state?: "accepted" | "returned" | "submitted";
  returnedAt?: string;
};
export type Ege38Workflow = {
  partialSnapshot?: string;
  source: string;
  language: WritingFeedback;
  draft?: Ege38Draft;
  published?: Ege38Report;
  publishedDraftId?: string;
  pending?: { id: string; startedAt: number };
};
export type WritingWork = {
  bookmarks?: string[];
  previousRecordings?: Record<string, Array<{ at: string; recording: string; comment?: string; review: unknown }>>;
  history?: Record<string, Array<{
    at: string; answer: import("@prisma/client").Answer; exercise?: WritingExercise;
    acceptedRows?: ArrowAcceptances; exam?: Ege38Workflow | Record<string, Ege38Workflow>; speech?: unknown;
    publication?: ReturnType<typeof import("./homework-writing-server").currentWritingPublication>;
    speaking4?: ReturnType<typeof import("./speaking4-review-server").currentSpeaking4Publication> | Record<string, import("./speaking4-review").Speaking4Report>;
  }>>;
  speaking4ByTask?: Record<string, import("./speaking4-review-server").Speaking4Workflow>;
  version: number;
  exercises: Record<string, WritingExercise>;
  discussions?: HomeworkDiscussions;
  acceptedRows?: Record<string, ArrowAcceptances>;
  ege38ByTask?: Record<string, Ege38Workflow>;
  ege38Approvals?: Record<string, { source: string; author: string; rules: string; draft?: Ege38Draft; final: Ege38Report }>;

};
export const writingLiveKey = "homeworkWritingV1";

export const writtenTask = (type: string) => ["essay", "open", "translate", "transform"].includes(type);

export function writtenExercise(task: { type: string; options?: unknown }) {
  return writtenTask(task.type) || materialWriting(task) || imageAnswerOn(task);
}

/** Essay and image-answer cards can use the same exam criteria after language marks. */
export function criteriaWriting(task: { type: string; options?: unknown }) {
  return task.type === "essay" || imageAnswerOn(task);
}

export function criteriaSlots(task: { type: string; content: string; options?: unknown }) {
  if (task.type === "essay") return ["text"];
  return imageAnswerOn(task) ? writingPrompts(task).map(({ key }) => key) : [];
}

export function criteriaSlot(task: { type: string; content: string; options?: unknown }, slot?: string) {
  const slots = criteriaSlots(task);
  if (task.type === "essay") return !slot || slot === "text" ? "text" : undefined;
  return slot && slots.includes(slot) ? slot : undefined;
}

export function writingPrompts(task: { type: string; content: string; options?: unknown }) {
  if (task.type === "essay") return [{ key: "text", prompt: task.content }];
  if (materialWriting(task)) return [{ key: "0", prompt: task.content }];
  if (imageAnswerOn(task)) return imageAnswerPrompts(task);
  if (task.type !== "open" && task.type !== "translate" && task.type !== "transform") return [];
  const parsed = parse(task.type, task.content);
  if (parsed.kind === "lines") return parsed.items.map((prompt, index) => ({ key: String(index), prompt }));
  if (parsed.kind === "pairsArrow") return parsed.items.map(({ q, key }, index) => ({ key: String(index), prompt: key ? `${q} · ${key}` : q }));
  return [];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function writingValues(task: { type: string; content: string; options?: unknown }, payload: unknown): WritingValues {
  const values = task.type === "essay" ? record(payload) : record(record(payload).val);
  return Object.fromEntries(writingPrompts(task).map(({ key }) => [key, typeof values[key] === "string" ? values[key] : ""]));
}

export function writingComplete(values: WritingValues) {
  const items = Object.values(values);
  return items.length > 0 && items.every((value) => value.trim().length > 0);
}

/** A filled essay, open answer, translation or transformation can be graded before submit. */
export function teacherCanGradeWriting(task: { type: string; content: string; options?: unknown }, payload: unknown) {
  if (materialWriting(task) && requiredHighlight(task) &&
      !hasHighlight(record(payload).sel)) return false;
  return writtenExercise(task) && writingComplete(writingValues(task, payload));
}

/** Drop the student draft flag when the teacher grades that saved answer. */
export function withoutHomeworkDraft(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
  if ((payload as { hwDraft?: unknown }).hwDraft !== true) return;
  const { hwDraft: _draft, ...rest } = payload as Record<string, unknown>;
  return rest;
}

// Older group decisions also graded untouched or partly filled exercises.
// Reopen only an original, visibly incomplete answer with the same prompt set.
// Real resubmissions, saved revision drafts and reviews of complete work stay locked.
export function unfinishedReview(task: { type: string; content: string; options?: unknown }, saved: WritingExercise | undefined,
  answer: { payload: unknown; status: string; teacherReview: unknown; shownToStudent?: boolean } | undefined): WritingExercise | undefined {
  if (!saved?.published || (saved.state !== "accepted" && saved.state !== "returned") ||
      saved.revision || saved.attempts?.length || answer?.status !== "REVIEWED") return;
  const review = record(answer.teacherReview);
  if (review.ok !== (saved.state === "accepted") || typeof review.at !== "string") return;
  const values = writingValues(task, answer.payload);
  const keys = Object.keys(values);
  const fields = saved.published.fields;
  if (!keys.length || writingComplete(values) || keys.length !== Object.keys(fields).length ||
      !keys.every((key) => Object.hasOwn(fields, key))) return;
  // Only archive checks already published to the learner. Never copy an AI draft.
  if ((review.ai || review.ai2) && !answer.shownToStudent) return;
  const { ai, ai2 } = review as PublishedCheck;
  const previous: WritingAttempt = {
    ai, ai2, comment: saved.comment,
    partial: true, values, feedback: saved.published, returnedAt: saved.returnedAt ?? review.at,
    legacyComment: answer.shownToStudent && typeof review.comment === "string" ? review.comment : undefined,
  };
  return { comment: saved.comment, attempts: [previous] };
}

/** Old single-answer reviews predate the writing editor. Project them into its
 * return flow without modifying the answer or publishing a private AI draft. */
export function legacyWritingReturn(task: { type: string; content: string; options?: unknown }, saved: WritingExercise | undefined,
  answer?: { payload: unknown; status: string; teacherReview: unknown }): WritingExercise | undefined {
  const review = record(answer?.teacherReview);
  if (saved?.state || answer?.status !== "REVIEWED" || review.ok !== false || !writtenExercise(task)) return;
  const values = writingValues(task, answer.payload);
  if (!writingComplete(values)) return;
  return { ...saved, state: "returned", returnedAt: typeof review.at === "string" ? review.at : undefined,
    published: { correct: false, fields: Object.fromEntries(Object.entries(values).map(([key, text]) => [key, { text, spans: [] }])) } };
}

export function readWritingWork(live: unknown): WritingWork {
  const work = record(live)[writingLiveKey] as WritingWork | undefined;
  return work && Number.isSafeInteger(work.version) && work.exercises ? work : { version: 0, exercises: {} };
}

export function writingHasFeedback(feedback: WritingFeedback | undefined, values?: WritingValues) {
  return !!feedback?.note?.trim() || Object.entries(feedback?.fields ?? {}).some(([key, { spans, text }]) =>
    (values && text !== values[key]) || spans.some((span) =>
      span.note?.trim() || (span.replacement !== undefined && span.replacement !== text.slice(span.start, span.end)) ||
      writingColors.some((color) => color === span.kind)));
}

/** Keep unpublished picture texts editable when only some slots have saved language marks. */
export function writingReviewDraft(task: { values: WritingValues; draft?: WritingFeedback; published?: WritingFeedback; state?: string },
  local?: WritingFeedback): WritingFeedback {
  if (local) return local;
  if (task.draft) return task.draft;
  const original: WritingFeedback = {
    correct: task.state === "accepted",
    fields: Object.fromEntries(Object.entries(task.values).map(([key, text]) => [key, { text, spans: [] }])),
  };
  if (!task.published) return original;
  const fields = { ...original.fields };
  for (const [key, field] of Object.entries(task.published.fields)) {
    if (Object.hasOwn(task.values, key)) fields[key] = field;
  }
  return { ...original, ...task.published, fields };
}

/** A grammar mark that changes the EGE language score. Recommendations do not. */
export function writingHasCountedGrammar(field: { spans: WritingSpan[] } | undefined) {
  return !!field?.spans.some((span) => span.kind === "grammar" && span.countsAsError !== false &&
    (!!span.note?.trim() || span.replacement !== undefined));
}

export function replaceWriting(field: WritingField, text: string, color: WritingColor): WritingField {
  const previous = field.text;
  let start = 0;
  let end = previous.length;
  let insertEnd = text.length;
  while (start < end && start < insertEnd && previous[start] === text[start]) start++;
  while (start < end && start < insertEnd && previous[end - 1] === text[insertEnd - 1]) {
    end--;
    insertEnd--;
  }
  if (start === end && start === insertEnd) return field;
  const delta = insertEnd - end;
  const spans = field.spans.flatMap((span) => {
    if (span.end <= start) return [{ ...span }];
    if (span.start >= end) return [{ ...span, start: span.start + delta, end: span.end + delta }];
    if (span.note || span.replacement !== undefined || writingCategories.some((category) => category === span.kind)) return [];
    return [
      ...(span.start < start ? [{ ...span, end: start }] : []),
      ...(span.end > end ? [{ ...span, start: insertEnd, end: span.end + delta }] : []),
    ];
  });
  const last = spans.find((span) => span.kind === color && span.end === start);
  if (last && insertEnd > start) last.end = insertEnd;
  else if (insertEnd > start) spans.push({ start, end: insertEnd, kind: color });
  return { text, spans };
}
