import { writingGenreGuidance, type WritingPilot } from "./writing-pilot";
import { annotationRevision, answerPassages, originalQuote, parsePlacementEdits, type PlacementScore, type ResponseEdit, type ScoreInput } from "./ai-feedback";
import { standardizeWritingDraft } from "./writing-standard";
import { writingCriterionText, writingSummary } from "./writing-comment";
import { speakingCriterionText, speakingSummary } from "./speaking-comment";

export type WritingFeedbackInput = ScoreInput & { kind: "writing"; points: string[]; genre?: string; diagnosisVersion?: 2; pilot?: WritingPilot };
export type SpeakingFeedbackInput = ScoreInput & { kind: "speaking"; points: string[];
  recognition?: { quote: string; confidence: number }[][];
  excludedEvidence?: { question: number; original: string }[];
  languageEvidence?: { question: number; category?: string; original: string; corrected: string }[];
};
type FeedbackInput = WritingFeedbackInput | SpeakingFeedbackInput;
type Example = { source: string; quote: string; comment: string };
type Recommendation = { problem: string; action: string; example: string };
type CriterionAssessment = {
  recommendations: Recommendation[];
  needsExample: boolean;
  mark: number; teacher: string; student: string; strengths: Example[]; growth: Example[];
  limitNote?: string; limitQuote?: string;
};
export type Coverage = { status: "full" | "partial" | "missing" | "unavailable"; reason: string; quote?: string };
type LanguageProfile = { accuracy: string; range: string; examples: Example[] };
export type WritingProof = { sources: string[]; quotes: string[]; point?: number; reason: string };
export type ProductionDraft = {
  writingEvidence?: { reviewed: string[]; coverage: string[][]; criteria: Record<string, WritingProof>; resolution?: string[] };
  reviewIncomplete?: boolean;
  language?: { vocabulary: LanguageProfile; grammar: LanguageProfile };
  coverage: Coverage[]; criteria: Record<string, CriterionAssessment>; studentSummary: string; edits: unknown[];
};

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

function inputCriteria(input: FeedbackInput) {
  return assessedCriteria(input).map(({ id, name, en, bands }) => ({
    id, name: en ?? name,
    // The generic rubric includes audible pauses. The Speaking prompt supplies text-only discourse anchors.
    bands: input.kind === "speaking" && id === "discourse" ? undefined : bands,
  }));
}

export function writingInput(input: WritingFeedbackInput) {
  const pilot = input.pilot && {
    taskId: input.pilot.taskId, stage: input.pilot.stage, guidance: writingGenreGuidance(input.pilot.taskId),
    ...(input.pilot.stage === "resolve" ? {
      disputes: input.pilot.disputes?.map((reason, index) => ({ id: `D${index + 1}`, reason })),
      candidates: input.pilot.candidates?.map((draft) => ({
        coverage: draft.coverage,
        criteria: Object.fromEntries(Object.entries(draft.criteria).map(([id, criterion]) => [id, {
          mark: criterion.mark, reason: draft.writingEvidence?.criteria[id]?.reason, sources: draft.writingEvidence?.criteria[id]?.sources ?? [],
          recommendations: criterion.recommendations,
        }])),
        edits: draft.edits,
      })),
    } : {}),
  };
  return {
    scope: "this-response-only",
    level: input.level, language: input.lang === "en" ? "English" : "Russian", task: input.task,
    genre: input.genre, ...(pilot ? { pilot } : {}), points: input.points, criteria: inputCriteria(input),
    passages: answerPassages(input.answers).flat(), response: input.answers[0] ?? "",
  };
}

export function speakingInput(input: SpeakingFeedbackInput) {
  const passages = answerPassages(input.answers);
  return {
    level: input.level, language: input.lang === "en" ? "English" : "Russian", instructions: input.task,
    criteria: inputCriteria(input),
    ...(input.excludedEvidence?.length ? { excludedEvidence: input.excludedEvidence } : {}),
    ...(input.languageEvidence ? { languageEvidence: input.languageEvidence } : {}),
    questions: input.points.map((question, i) => ({
      number: i + 1, question, transcript: input.answers[i] ?? "", passages: passages[i] ?? [],
      ...(input.recognition?.[i]?.length ? { recognition: input.recognition[i] } : {}),
    })),
  };
}

function assessedCriteria(input: FeedbackInput) {
  return input.kind === "speaking" ? input.criteria.filter(({ id }) => id !== "pronunciation") : input.criteria;
}

export function parseProductionDraft(raw: unknown, input: FeedbackInput, final = false): ProductionDraft {
  const data = obj(raw), rawCoverage = data.coverage;
  if (!Array.isArray(rawCoverage) || rawCoverage.length !== input.points.length || !Array.isArray(data.edits)) {
    throw new Error("Incomplete placement assessment");
  }
  const references = new Map(answerPassages(input.answers).flat().map(({ id, text }) => [id, text]));
  const pilot = input.kind === "writing" ? input.pilot : undefined;
  // Bind each diagnosis to the matching point supplied by the task. The model does not supply the requirement text.
  const coverage = input.points.map((_, index): Coverage => {
    if (input.kind === "speaking" && !input.answers[index]?.trim()) return { status: "unavailable", reason: "" };
    const row = obj(rawCoverage[index]);
    const { status, reason } = row;
    const detail = clean(reason, 1200);
    if ((status !== "full" && status !== "partial" && status !== "missing") || !detail) throw new Error("Invalid placement task coverage");
    const source = clean(row.source, 32).toUpperCase();
    const passage = references.get(source);
    const candidate = clean(row.quote, 220);
    const quote = passage && candidate && (input.kind !== "speaking" || source.startsWith(`A${index + 1}S`))
      && !/\[(?:unclear|email|имя|телефон)\]/iu.test(candidate) ? originalQuote(passage, candidate) : undefined;
    return { status, reason: detail, ...(quote ? { quote } : {}) };
  });
  const examples = (value: unknown) => {
    const rows: Example[] = [];
    for (const item of Array.isArray(value) ? value : []) {
      const row = obj(item), source = clean(row.source, 32).toUpperCase();
      const passage = references.get(source), candidate = clean(row.quote, 220), comment = clean(row.comment, 400);
      const quote = pilot ? passage : passage && candidate ? originalQuote(passage, candidate) : undefined;
      if (quote && comment && !/\[(?:unclear|email|имя|телефон)\]/i.test(quote) && !rows.some((entry) => entry.quote === quote)) rows.push({ source, quote, comment });
      if (rows.length === 6) break;
    }
    return rows;
  };
  const criteria: ProductionDraft["criteria"] = {};
  for (const criterion of assessedCriteria(input)) {
    const row = obj(obj(data.criteria)[criterion.id]);
    const mark = row.mark, teacher = clean(row.teacher, 2400), student = clean(row.student, 2400);
    if (typeof mark !== "number" || !Number.isInteger(mark) || mark < 0 || mark > 5 || !teacher || !student) {
      throw new Error(`Incomplete placement criterion: ${criterion.id}`);
    }
    const rawRecommendations = Array.isArray(row.recommendations) ? row.recommendations : [];
    const recommendations = rawRecommendations.map((item) => {
      const step = obj(item);
      return { problem: clean(step.problem, 400), action: clean(step.action, 400), example: clean(step.example, 400) };
    }).filter(({ problem, action, example }) => problem && action && /[a-z]{2,}/i.test(example));
    const needsExample = mark < 5 && (recommendations.length === 0 || recommendations.length !== rawRecommendations.length);
    if (final && needsExample) throw new Error(`Missing concrete next step for ${criterion.id}`);
    criteria[criterion.id] = { mark, teacher, student, strengths: examples(row.strengths), growth: examples(row.growth), recommendations, needsExample };
  }
  const studentSummary = clean(data.studentSummary, 2400);
  const profiles = obj(data.language);
  const profile = (key: "vocabulary" | "grammar") => {
    const row = obj(profiles[key]);
    const accuracy = clean(row.accuracy, 1600), range = clean(row.range, 1600);
    return accuracy && range ? { accuracy, range, examples: examples(row.examples) } : undefined;
  };
  const vocabulary = profile("vocabulary"), grammar = profile("grammar");
  const language = input.kind === "writing" && vocabulary && grammar ? { vocabulary, grammar } : undefined;
  if (final && input.kind === "writing" && input.diagnosisVersion === 2 && !language) throw new Error("Missing Writing language profile");
  if (!studentSummary) throw new Error("Missing placement summary");
  const rawEvidence = obj(data.writingEvidence);
  const ids = (value: unknown) => Array.isArray(value)
    ? value.map((id) => clean(id, 32).toUpperCase()).filter((id) => references.has(id)) : [];
  const writingEvidence = input.kind === "writing" && input.pilot ? {
    reviewed: ids(rawEvidence.reviewed),
    coverage: Array.isArray(rawEvidence.coverage) ? rawEvidence.coverage.map(ids) : [],
    criteria: Object.fromEntries(input.criteria.map(({ id }) => {
      const proof = obj(obj(rawEvidence.criteria)[id]);
      const sources = ids(proof.sources);
      return [id, { sources, quotes: sources.map((source) => references.get(source)!),
        point: Number.isInteger(proof.point) ? Number(proof.point) : undefined, reason: clean(proof.reason, 1400) }];
    })),
    resolution: pilot?.stage === "resolve" ? pilot.disputes?.map((_, index) => clean(obj(rawEvidence.resolution)[`D${index + 1}`], 1400)) : undefined,
  } : undefined;
  if (writingEvidence) {
    writingEvidence.coverage.forEach((ids, index) => {
      const row = coverage[index];
      if (!row || row.quote || row.status === "missing" || row.status === "unavailable") return;
      const text = ids.map((id) => references.get(id)).find((value) => value && value.length <= 220);
      if (text) row.quote = text;
    });
  }
  return { coverage, criteria, studentSummary, edits: data.edits, language, writingEvidence };
}

export function compareProductionReview(input: FeedbackInput, initial: ProductionDraft, checked: ProductionDraft) {
  const prepared = (draft: ProductionDraft) => parsePlacementEdits(draft.edits, input).edits;
  const first = prepared(initial), second = prepared(checked);
  const key = (edit: (typeof first)[number]) => annotationRevision({ ...edit, explanation: "" });
  const before = new Set(first.map(key)), after = new Set(second.map(key));
  return {
    marks: assessedCriteria(input).flatMap(({ id, name }) => {
      const from = initial.criteria[id].mark, to = checked.criteria[id].mark;
      return from === to ? [] : [{ id, name, from, to }];
    }),
    coverage: initial.coverage.flatMap(({ status }, index) => status === checked.coverage[index].status ? []
      : [{ index, from: status, to: checked.coverage[index].status }]),
    removed: first.filter((edit) => !after.has(key(edit))),
    added: second.filter((edit) => !before.has(key(edit))),
  };
}

// Only source-bound examples survive a withdrawal. Unanchored model prose can
// repeat a verdict even when the visible correction has already been removed.
function respectWithdrawals(input: SpeakingFeedbackInput, draft: ProductionDraft, edits: ResponseEdit[]) {
  const removed = edits.filter(e => e.decision === "dismissed");
  if (!removed.length) return draft;
  const passages = new Map<string, { part: number; offset: number; text: string }>();
  answerPassages(input.answers).forEach((group, part) => {
    let cursor = 0;
    for (const { id, text } of group) {
      const offset = input.answers[part].indexOf(text, cursor);
      passages.set(id, { part, offset, text });
      cursor = offset + text.length;
    }
  });
  const safe = ({ source, quote }: Example) => {
    const p = passages.get(source);
    if (!p || p.offset < 0 || !quote || !p.text.includes(quote)) return false;
    return !removed.some(e => {
      if (p.part !== e.part) return false;
      // ASR masking may have shifted the original offsets. Do not guess.
      if (input.answers[p.part].slice(e.start, e.end) !== e.original) return true;
      for (let i = p.text.indexOf(quote); i >= 0; i = p.text.indexOf(quote, i + 1)) {
        const start = p.offset + i;
        if (start < e.end && start + quote.length > e.start) return true;
      }
      return false;
    });
  };
  const criteria = Object.fromEntries(Object.entries(draft.criteria).map(([id, row]) => {
    const growth = row.growth.filter(safe);
    const affected = growth.length !== row.growth.length || removed.some(e => e.criterion === id);
    const unsupported = affected && row.mark < 5 && !growth.length &&
      !edits.some(e => e.criterion === id && e.decision !== "dismissed" && e.kind === "error");
    return [id, { ...row, growth, strengths: row.strengths.filter(safe),
      teacher: "", recommendations: [], needsExample: row.needsExample || unsupported }];
  }));
  return { ...draft, criteria, coverage: draft.coverage.map((row, i) =>
    removed.some(e => e.part === i) ? { status: row.status, reason: "" } : row) };
}

export function formatProductionFeedback(input: FeedbackInput, draft: ProductionDraft, earlier?: { edits: ResponseEdit[]; unplaced: number }) {
  if (input.kind === "writing") draft = standardizeWritingDraft(input, draft);
  const en = input.lang === "en";
  const speaking = input.kind === "speaking";
  const focus = speaking ? "discourse" : "content";
  const status = {
    full: en ? "covered" : "раскрыто", partial: en ? "partly covered" : "частично раскрыто",
    missing: en ? "missing" : "пропущено", unavailable: en ? "no transcribed answer" : "нет расшифрованного ответа",
  };
  const counts = { full: 0, partial: 0, missing: 0, unavailable: 0 };
  draft.coverage.forEach(({ status }) => { counts[status]++; });
  const coverage = draft.coverage.map(({ status: state, reason, quote }, i) => {
    const line = `${i + 1}. ${input.points[i]} — ${status[state]}.`;
    if (speaking || !quote) return `${line}${reason ? ` ${reason}` : ""}`;
    return [line, reason, `«${quote}»`].filter(Boolean).join("\n");
  });
  const coverageSummary = en
    ? `Task requirements: ${counts.full} covered, ${counts.partial} partly covered, ${counts.missing} missing.`
    : `По пунктам задания: выполнено полностью — ${counts.full}, частично — ${counts.partial}, пропущено — ${counts.missing}.`;
  const questionSummary = en
    ? `Questions: ${counts.full} covered, ${counts.partial} partly covered, ${counts.missing} off topic, ${counts.unavailable} without a transcript.`
    : `По вопросам: раскрыто — ${counts.full}, частично — ${counts.partial}, без ответа по теме — ${counts.missing}, без расшифровки — ${counts.unavailable}.`;
  const coverageHeading = speaking ? questionSummary : coverageSummary;
  const languageDetails = draft.language && (["vocabulary", "grammar"] as const).map((key) => {
    const label = key === "grammar" ? (en ? "Grammar" : "Грамматика") : (en ? "Vocabulary" : "Лексика");
    const { accuracy, range, examples } = draft.language![key];
    return [
      label,
      `${en ? "Accuracy" : "Точность"} · ${accuracy}`,
      `${en ? "Range" : "Диапазон"} · ${range}`,
      ...examples.map(({ quote, comment }) => `«${quote}»\n${comment}`),
    ].join("\n");
  });
  const score: PlacementScore = { scores: speaking ? { pronunciation: null } : {}, why: {}, summary: draft.studentSummary,
    ...(earlier ?? parsePlacementEdits(draft.edits, input)) };
  if (input.kind === "speaking") draft = respectWithdrawals(input, draft, score.edits ?? []);
  const teacher = assessedCriteria(input).map(({ id, en: nameEn, name }) => {
    const result = draft.criteria[id];
    score.scores[id] = result.mark;
    const lined = (heading: string, examples: Example[]) => examples.length
      ? [heading, ...examples.map(({ source, quote, comment }) => {
        const number = source.match(/^A(\d+)S/)?.[1];
        const label = speaking && number ? `${en ? "Question" : "Вопрос"} ${number}. ` : "";
        return speaking ? `${label}«${quote}» — ${comment}` : `${comment}\n«${quote}»`;
      })].join("\n")
      : "";
    const steps = result.recommendations.map(({ problem, action, example }) =>
      [problem, action, `${en ? "Example" : "Пример"} — «${example}»`].join("\n"));
    const advice = steps.length
      ? [result.mark < 5 ? (en ? "How to work towards 5/5" : "Как приблизиться к 5/5") : (en ? "Further practice" : "Дальнейшая практика"), ...steps].join("\n\n")
      : "";
    const limit = !speaking && result.limitNote
      ? [result.limitNote, result.limitQuote ? `«${result.limitQuote}»` : ""].filter(Boolean).join("\n")
      : "";
    score.why[id] = speaking
      ? speakingCriterionText(input as SpeakingFeedbackInput, draft, id, score.edits ?? [])
      : writingCriterionText(input as WritingFeedbackInput, draft, id, score.edits ?? []);
    const title = `${en ? nameEn ?? name : name} · ${result.mark}/5`;
    const strengthHeading = en ? (speaking ? "Evidence of strength" : "What you did well") : (speaking ? "Подтверждение сильной стороны" : "Что получилось");
    const limitHeading = en ? (speaking ? "Evidence of a limitation" : "What limited the mark") : (speaking ? "Пример ограничения" : "Что не дотянуло до 5");
    return [
      title,
      limit,
      ...(!speaking ? [lined(strengthHeading, result.strengths)] : []),
      ...(id === focus && coverage.length ? [coverageHeading, ...coverage] : []), result.teacher,
      ...(id === "language" ? languageDetails ?? [] : []),
      draft.writingEvidence?.criteria[id]?.reason ?? "",
      ...(draft.writingEvidence?.criteria[id]?.quotes.map((quote) => `«${quote}»`) ?? []),
      ...(speaking ? [
        lined(strengthHeading, result.strengths.slice(0, 1)),
        lined(limitHeading, result.growth.slice(0, 1)),
      ] : [lined(limitHeading, result.growth)]),
      advice,
    ].filter(Boolean).join("\n");
  });
  const needsExamples = assessedCriteria(input).filter(({ id }) => draft.criteria[id].needsExample).map(({ id }) => id);
  if (needsExamples.length) score.needsExamples = needsExamples;
  if (input.kind === "writing") score.summary = writingSummary(input, draft, score.edits ?? []);
  if (input.kind === "speaking") score.summary = speakingSummary(input, draft, score.edits ?? []);
  if (draft.reviewIncomplete) score.reviewIncomplete = true;
  return { score, teacherNote: teacher.join("\n\n").slice(0, 60000) };
}

export type SkillTeacherNotes = Record<string, { text: string; generated?: string }>;

export function skillTeacherText(notes: SkillTeacherNotes | undefined, taskId: string | undefined) {
  return taskId ? notes?.[taskId]?.text ?? "" : "";
}
