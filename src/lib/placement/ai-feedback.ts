import { plainReviewNote } from "./review-format";
import { liteCorrect } from "../ai/lite";
import { describe5, RUB_V2 } from "./rubric";

export const EDIT_CATEGORIES = ["grammar", "vocabulary", "collocation", "phrasing", "punctuation", "spelling", "register", "cohesion", "range", "transcription", "pronunciation"] as const;
export type EditCategory = typeof EDIT_CATEGORIES[number];

export const EDIT_KINDS = ["error", "context", "suggestion", "uncertain"] as const;
export type EditKind = typeof EDIT_KINDS[number];

export type ResponseEdit = {
  category?: EditCategory; kind?: EditKind; decision?: "accepted" | "dismissed";
  topic?: string; severity?: "minor" | "material"; confidence?: "low" | "medium" | "high";
  part: number; start: number; end: number; original: string; corrected: string; criterion: string; explanation: string;
};
type FeedbackSection = { overview: string; examples: { quote: string; comment: string }[] };
type BalancedFeedback = { lang: "ru" | "en"; strengths: FeedbackSection; growth: FeedbackSection };

export type PlacementScore = {
  scores: Record<string, number | null>; why: Record<string, string>; summary: string;
  needsExamples?: string[]; reviewIncomplete?: boolean;
  verification?: ReturnType<typeof import("./production-feedback").compareProductionReview>;
  feedback?: BalancedFeedback; edits?: ResponseEdit[]; unplaced?: number; languageRevision?: string;
};
export type AnnotationDecision = {
  index: number; decision: "accepted" | "dismissed" | "restored"; corrected?: string; category?: EditCategory; kind?: EditKind; explanation?: string;
  current?: string;
  add?: { part: number; occurrence: number; original: string; criterion: string };
};
export const annotationRevision = (edit: ResponseEdit) =>
  JSON.stringify([edit.part, edit.start, edit.end, edit.original, edit.corrected, edit.category, edit.kind, edit.decision, edit.explanation, edit.criterion]);
export type ScoreInput = {
  kind: "writing" | "speaking"; lang?: "ru" | "en"; level: string; below: string; teen?: boolean; task: string;
  answers: string[]; criteria: { id: string; name: string; en?: string; level: string; below: string; bands?: string[] }[]; max?: number;
};
const lettersOf = (value: string) => value.replace(/[^\p{L}\p{N}]+/gu, "");

/** Запятая, точка или апостроф — не грамматика. Смена только регистра букв — орфография. */
export function surfaceEditCategory(original: string, corrected: string): EditCategory | undefined {
  if (!corrected.trim() || original === corrected) return;
  const before = lettersOf(original), after = lettersOf(corrected);
  if (!before || before.toLowerCase() !== after.toLowerCase()) return;
  return before === after ? "punctuation" : "spelling";
}

/** Если модель не подписала тип, берём его из критерия и из формулировки замечания. */
export function inferEditCategory(kind: "writing" | "speaking", criterion: string, explanation: string, original: string, corrected: string): EditCategory | undefined {
  const surface = kind === "writing" ? surfaceEditCategory(original, corrected) : undefined;
  if (surface) return surface;
  if (criterion === "achievement") return "register";
  if (criterion === "organisation" || criterion === "discourse") return "cohesion";
  if (criterion === "vocabulary") return "vocabulary";
  const text = explanation.toLowerCase();
  if (kind === "writing" && /пунктуац|запят|апостроф|punctuation|comma|full stop|apostrophe/.test(text)) return "punctuation";
  if (kind === "writing" && /орфограф|spell|заглавн|прописн/.test(text)) return "spelling";
  if (/регистр|стил|вежлив|формальн|неформальн|register|formal|informal/.test(text)) return "register";
  if (/сочета|collocat|лексик|word choice|vocabulary|выбор слов|не то слово/.test(text)) return "vocabulary";
  if (/связк|связн|линкер|cohesion|linker|переход/.test(text)) return "cohesion";
  if (criterion === "language" || criterion === "grammar") return "grammar";
  return;
}
const object = (x: unknown): Record<string, unknown> => x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : {};
const short = (x: unknown, max: number) => typeof x === "string" ? x.trim().slice(0, max) : "";

/** Стабильная ссылка на дословную фразу. Работает и для расшифровки без пунктуации. */
export function answerPassages(answers: string[]) {
  return answers.map((text, i) => {
    const chunks = (text.match(/[^.!?\n]+[.!?]*|[.!?]+/g) ?? []).flatMap((s) => s.match(/\S+(?:[^\S\n]+\S+){0,23}/g) ?? []);
    return chunks.map((text, j) => ({ id: `A${i + 1}S${j + 1}`, text }));
  });
}

export function originalQuote(passage: string, quote: string) {
  if (passage.includes(quote)) return quote;
  // Match punctuation variants and spacing without showing any text that the student did not write.
  const pattern = quote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/['’‘]/g, "['’‘]").replace(/["“”]/g, '["“”]').replace(/\s+/g, "\\s+");
  return passage.match(new RegExp(pattern))?.[0];
}

// The model quotes a numbered answer. Resolve its position against the original, including whitespace and punctuation.
export function parseScore(raw: unknown, input: ScoreInput): PlacementScore {
  const result = object(raw), scores: PlacementScore["scores"] = {}, why: PlacementScore["why"] = {};
  const references = new Map(answerPassages(input.answers).flat().map((p) => [p.id, p.text]));
  const answered = input.answers.some((a) => a.trim());
  for (const c of input.criteria) {
    if (input.kind === "speaking" && c.id === "pronunciation") {
      scores[c.id] = null;
      continue;
    }
    const v = object(result.scores)[c.id];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > (input.max ?? 5)) throw new Error("Invalid placement score");
    scores[c.id] = answered ? v : 0;
    if (!answered) { why[c.id] = "Ответ отсутствует."; continue; }
    const evidence = object(object(result.evidence)[c.id]);
    const comments: string[] = [];
    for (const side of ["strengths", "growth"] as const) {
      const rows = evidence[side];
      const required = side === "strengths" ? v > 0 : v < (input.max ?? 5);
      const examples: string[] = [];
      for (const entry of Array.isArray(rows) ? rows : [rows]) {
        const row = object(entry);
        const passage = references.get(short(row.source, 32).toUpperCase());
        const candidate = short(row.quote, 180), comment = short(row.comment, 175);
        if (!passage || !candidate || !comment) continue;
        const quote = originalQuote(passage, candidate);
        if (!quote) continue;
        examples.push(`«${quote}» — ${comment}`);
        if (examples.length === 2) break;
      }
      if (!examples.length) {
        if (required) throw new Error(`Missing verified ${side} evidence for ${c.id}`);
        continue;
      }
      const heading = side === "strengths"
        ? (input.lang === "en" ? "What earned the mark" : "За что начислены баллы")
        : (input.lang === "en" ? "What to improve" : "Что улучшить");
      comments.push([heading, ...examples].join("\n"));
    }
    why[c.id] = comments.join("\n\n");
  }
  return { scores, why, summary: short(result.summary, 1200), ...parsePlacementEdits(result.edits, input) };
}

export function parsePlacementEdits(raw: unknown, input: Pick<ScoreInput, "answers" | "criteria" | "kind">) {
  if (!Array.isArray(raw)) throw new Error("Missing placement corrections");
  const edits: ResponseEdit[] = [];
  let unplaced = 0;
  for (const value of raw) {
    const row = object(value), part = Number(row.part) - 1, source = input.answers[part];
    const original = short(row.original, 500), corrected = short(row.corrected, 700);
    const criterion = short(row.criterion, 40), explanation = short(row.explanation, 700);
    if (!source || !original || typeof row.corrected !== "string" || original === corrected || !explanation ||
        !input.criteria.some((c) => c.id === criterion) || (input.kind === "speaking" && criterion === "pronunciation")) { unplaced++; continue; }
    // Restore the original capitalization if the model quoted a sentence opener in lowercase.
    const fold = source.toLowerCase();
    const lower = original.toLowerCase();
    const useFold = !source.includes(original) && fold.length === source.length && lower.length === original.length;
    const haystack = useFold ? fold : source, needle = useFold ? lower : original;
    let start = haystack.indexOf(needle);
    const occurrence = Number(row.occurrence ?? 1);
    if (!Number.isInteger(occurrence) || occurrence < 1 || occurrence > source.length ||
        (row.occurrence == null && haystack.indexOf(needle, start + needle.length) >= 0)) { unplaced++; continue; }
    for (let n = 1; n < occurrence && start >= 0; n++) start = haystack.indexOf(needle, start + needle.length);
    const end = start + original.length;
    const named = EDIT_CATEGORIES.find((c) => c === row.category);
    const surface = input.kind === "writing" ? surfaceEditCategory(original, corrected) : undefined;
    const category = (surface && (named == null || named === "grammar") ? surface : named)
      ?? inferEditCategory(input.kind, criterion, explanation, original, corrected);
    const kind = EDIT_KINDS.find((k) => k === row.kind);
    if (start < 0 || category === "pronunciation" ||
        (input.kind === "speaking" && (category === "spelling" || category === "punctuation")) ||
        (category === "transcription" && input.kind !== "speaking") ||
        edits.some((e) => e.part === part && e.start === start && e.end === end &&
          e.criterion === criterion && e.category === category && e.corrected === corrected)) { unplaced++; continue; }
    edits.push({ part, start, end, original: source.slice(start, end), corrected, criterion, explanation, category,
      kind: category === "transcription" ? "uncertain" : category === "range" ? "suggestion" : kind,
      topic: short(row.topic, 160) || undefined,
      severity: row.severity === "minor" || row.severity === "material" ? row.severity : undefined,
      confidence: row.confidence === "low" || row.confidence === "medium" || row.confidence === "high" ? row.confidence : undefined });
  }
  return { edits: edits.sort((a, b) => a.part - b.part || a.start - b.start), unplaced };
}

export function publishedAnnotations(edits: ResponseEdit[] | undefined, text: string, part: number): ResponseEdit[] {
  return (edits ?? []).flatMap(({ decision, kind, category, topic, part: source, start, end, original, corrected, criterion, explanation }) =>
    decision === "accepted" && kind !== "uncertain" && category !== "transcription" && source === part &&
    start >= 0 && end > start && text.slice(start, end) === original
      ? [{ part: source, start, end, original, corrected, criterion, explanation, category, kind, topic }] : []);
}

/** Принимает ещё не решённые замечания. Отклонённые, неуверенные и уже принятые не трогает. */
export function acceptOpenAnnotations(edits: ResponseEdit[] | undefined, text: string, locked: readonly string[]): ResponseEdit[] {
  const blocked = new Set(locked);
  return (edits ?? []).map((edit) => {
    if (edit.decision === "accepted" || edit.decision === "dismissed") return edit;
    if (edit.kind === "uncertain" || edit.category === "transcription" || edit.category === "pronunciation") return edit;
    if (!edit.explanation || edit.corrected === edit.original || blocked.has(edit.criterion)) return edit;
    if (edit.start < 0 || edit.end <= edit.start || text.slice(edit.start, edit.end) !== edit.original) return edit;
    return { ...edit, decision: "accepted", kind: edit.category === "range" ? "suggestion" : edit.kind };
  });
}

export function repeatedAnnotationTopics(edits: ResponseEdit[]) {
  const byTopic = new Map<string, ResponseEdit[]>();
  for (const edit of edits) {
    if (!edit.topic || edit.decision === "dismissed" || (edit.kind ?? "error") !== "error") continue;
    const key = edit.topic.toLowerCase().trim();
    byTopic.set(key, [...(byTopic.get(key) ?? []), edit]);
  }
  return [...byTopic.values()].flatMap((mentions) => {
    const occurrences = [...new Set(mentions.map(({ part, start, end }) => `${part}:${start}:${end}`))].length;
    return occurrences > 1 ? [{ topic: mentions[0].topic!, occurrences }] : [];
  });
}

export function mockScore(input: ScoreInput) {
  const first = input.answers.findIndex((x) => x.trim());
  const words = input.answers.join(" ").trim().split(/\s+/).filter(Boolean).length;
  const base = !words ? 0 : words < 25 ? 1 : words < 50 ? 3 : (input.max ?? 5);
  const edits = input.answers.flatMap((answer, i) => liteCorrect(answer).notes.filter((n) => input.kind === "writing" || !/орфограф|букв|точк|написани|пробел|знак/i.test(n.why)).map((n) => ({
    part: i + 1, original: n.from, corrected: n.to, criterion: input.kind === "writing" ? "language" : "grammar", explanation: n.why,
  })));
  const passage = answerPassages(input.answers)[first]?.[0];
  const example = passage ? [{ source: passage.id, quote: passage.text.split(/\s+/)[0], comment: "Пример для проверки интерфейса." }] : [];
  const evidence = Object.fromEntries(input.criteria.map((c) => [c.id, {
    strengths: base ? example : [], growth: base < (input.max ?? 5) ? example : [],
  }]));
  return parseScore({ scores: Object.fromEntries(input.criteria.map((c) => [c.id, base])), evidence, edits }, input);
}

/** Recognize the whole-block note generated by the previous reviewer. */
function legacyFeedbackNote(score?: PlacementScore) {
  const feedback = score?.feedback;
  if (!feedback) return "";
  const labels = feedback.lang === "en" ? ["What went well", "What to improve"] : ["Что получилось", "Что улучшить"];
  return ([feedback.strengths, feedback.growth] as const).map((section, i) =>
    [labels[i], section.overview, ...section.examples.map(({ quote, comment }) => `«${quote}» — ${comment}`)].join("\n")
  ).join("\n\n");
}

export function teacherPlacementNote(note: string | undefined, score?: PlacementScore) {
  return note?.trim() === legacyFeedbackNote(score) ? "" : note ?? "";
}

const MACHINE_REVIEW = /Подробный разбор|Detailed review|В этом аспекте проверя|В этом блоке проверя|This aspect checks|устойчивого контроля|Часть форм тебе удалась|Тебе удалось|You managed|За что начислены баллы|Что улучшить|Что получается|Что повторить|What to improve|Для содержания проверяется/;

function sameText(left: string, right: string) {
  return left.replace(/\s+/g, " ").trim() === right.replace(/\s+/g, " ").trim();
}

/** Заменяем прежнюю подсказку ИИ или шаблон шкалы; текст, написанный учителем своими словами, сохраняем. */
export function applyScore(kind: ScoreInput["kind"], level: string, result: PlacementScore,
  current: Record<string, number> = {}, notes: Record<string, string> = {}, previous?: PlacementScore) {
  const marks = { ...current }, comments = { ...notes };
  for (const c of RUB_V2[kind]) {
    const score = result.scores[c.id];
    if (typeof score !== "number") continue;
    const old = current[c.id], note = notes[c.id]?.trim() ?? "", earlier = previous?.why[c.id]?.trim() ?? "";
    const earlierLines = new Set(earlier.split("\n").map((line) => line.trim()).filter(Boolean));
    const unchangedLines = !!note && note.split("\n").map((line) => line.trim()).filter(Boolean).every((line) => earlierLines.has(line));
    marks[c.id] = score;
    if (kind === "speaking" && earlier && note && !sameText(note, earlier)) continue;
    if (kind === "speaking" && earlier && !result.why[c.id] && sameText(note, earlier)) delete comments[c.id];
    if (result.why[c.id] && (!note || sameText(note, earlier) || unchangedLines || MACHINE_REVIEW.test(note) || (typeof old === "number" && note === describe5(c, level, old)))) {
      comments[c.id] = result.why[c.id];
    }
  }
  return { marks, comments };
}

/** A recovered AI criterion with a missing example needs a teacher-supplied line before approval. */
export function missingTeacherExample(score: PlacementScore | undefined, criterion: string, mark: number | undefined, comment: string) {
  if (!score?.needsExamples?.includes(criterion) || mark === undefined || mark >= 5) return false;
  const generated = new Set(plainReviewNote(score.why[criterion] ?? "").split("\n").map((line) => line.trim()));
  return !plainReviewNote(comment).split("\n").some((line) => /[a-z]{2,}/i.test(line) && !generated.has(line.trim()));
}
