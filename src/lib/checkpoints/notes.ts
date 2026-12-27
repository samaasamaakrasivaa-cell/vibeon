import { z } from "zod";
import { annotationRevision, surfaceEditCategory } from "../placement/ai-feedback";
import type { CheckpointEdit, CheckpointLanguage, GrammarPolicy } from "./language";

export const noteCategories = ["grammar", "vocabulary", "collocation", "spelling", "punctuation",
  "register", "cohesion", "phrasing", "pronunciation", "transcription"] as const;
export type NoteCategory = typeof noteCategories[number];
export function availableCategory(category: NoteCategory, speech: boolean) {
  return speech ? category !== "spelling" && category !== "punctuation"
    : category !== "pronunciation" && category !== "transcription";
}

const note = z.object({
  index: z.number().int().nonnegative().optional(),
  start: z.number().int().nonnegative(), end: z.number().int().positive(),
  original: z.string().min(1).max(2000), category: z.enum(noteCategories),
  kind: z.enum(["error", "suggestion"]), corrected: z.string().trim().max(2000),
  checked: z.boolean().optional(), remove: z.boolean(), explanation: z.string().trim().max(2000),
  alternatives: z.array(z.string().trim().min(1).max(500)).max(5),
}).strict();
export type NoteInput = z.infer<typeof note>;

export function clearPolicy(policy: GrammarPolicy | undefined, index: number) {
  if (!policy) return;
  const decisions = { ...policy.decisions }, gross = { ...policy.gross };
  delete decisions[index];
  delete gross[index];
  const groups = Object.fromEntries(Object.entries(policy.groups ?? {}).filter(([key, root]) =>
    Number(key) !== index && root !== index));
  return { ...policy, decisions, gross, groups, quality: policy.quality && { ...policy.quality, opportunities: {} } };
}

export function amendNote(language: CheckpointLanguage, raw: unknown, source: string, speech: boolean): CheckpointLanguage | undefined {
  const parsed = note.safeParse(raw);
  if (!parsed.success) return;
  const { index, start, end, original, corrected, explanation, alternatives, remove, kind } = parsed.data;
  const surface = surfaceEditCategory(original, corrected);
  const category = !speech && parsed.data.category === "grammar" && (surface === "spelling" || surface === "punctuation")
    ? surface : parsed.data.category;
  const draft = [...language.draft ?? []];
  const previous = index === undefined ? undefined : draft[index];
  const sameSpan = (e: CheckpointEdit) => e.part === 0 && e.start === start && e.end === end && e.original === original;
  if ((category === "pronunciation" && !parsed.data.checked) || !availableCategory(category, speech) || !original.trim() || end > source.length ||
      source.slice(start, end) !== original || [original, corrected, explanation, ...alternatives].some(v => v.includes("\0")) ||
      (index !== undefined ? !previous || !sameSpan(previous) :
        draft.length >= 150 || draft.some(e => e.decision !== "dismissed" && sameSpan(e)))) return;
  const observation = category === "pronunciation" || category === "transcription";
  if (observation ? remove : (remove === Boolean(corrected) || corrected === original ||
      (speech && surface))) return;
  const nextKind = category === "transcription" ? "uncertain" : category === "pronunciation" ? "context" : kind;
  const sameRule = previous && previous.category === category && previous.kind === nextKind && previous.corrected === corrected;
  const edit: CheckpointEdit = {
    ...(sameRule ? previous : {}), part: 0, start, end, original, category, corrected, explanation,
    criterion: sameRule ? previous.criterion : category, decision: previous?.decision, kind: nextKind,
    teacher: previous && previous.teacher !== "added" ? "edited" : "added",
    alternatives: [...new Set(alternatives.filter(value => value !== corrected))],
  };
  draft[index ?? draft.length] = edit;
  return { ...language, confirmed: false, draft,
    grammar: index === undefined || sameRule ? language.grammar : clearPolicy(language.grammar, index) };
}

// Preserve the teacher's exact anchors, including dismissed corrections, when checking the same answer again.
export function mergeNoteReview(previous: CheckpointEdit[], fresh: CheckpointEdit[]) {
  const manual = previous.filter(e => e.teacher);
  const dismissed = new Set(previous.filter(e => e.decision === "dismissed")
    .map(e => annotationRevision({ ...e, decision: undefined })));
  const ai = fresh.filter(e => !manual.some(m => m.start < e.end && m.end > e.start))
    .map(e => dismissed.has(annotationRevision(e)) ? { ...e, decision: "dismissed" as const } : e);
  return [...manual, ...ai].sort((a, b) => a.start - b.start);
}

export function noteExplanation(edit: CheckpointEdit) {
  return [edit.explanation, ...(edit.alternatives ?? []).map(option => "• " + option)].filter(Boolean).join("\n");
}
