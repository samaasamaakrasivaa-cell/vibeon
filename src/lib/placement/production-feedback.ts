import { writingGenreGuidance, writingRequirements, type WritingDisagreement, type WritingPilot, type WritingRepairInput, type WritingRequirementResult } from "./writing-pilot";
import { annotationRevision, answerPassages, originalQuote, parsePlacementEdits, type PlacementScore, type ScoreInput } from "./ai-feedback";

export type WritingFeedbackInput = ScoreInput & { kind: "writing"; points: string[]; genre?: string; diagnosisVersion?: 2; pilot?: WritingPilot };
export type SpeakingFeedbackInput = ScoreInput & { kind: "speaking"; points: string[]; recognition?: { quote: string; confidence: number }[][] };
type FeedbackInput = WritingFeedbackInput | SpeakingFeedbackInput;
type Example = { source: string; quote: string; comment: string };
type Recommendation = { problem: string; action: string; example: string };
type CriterionAssessment = {
  recommendations: Recommendation[];
  needsExample: boolean;
  mark: number; teacher: string; student: string; strengths: Example[]; growth: Example[];
};
export type Coverage = { status: "full" | "partial" | "missing" | "unavailable"; reason: string };
type LanguageProfile = { accuracy: string; range: string; examples: Example[] };
export type WritingProof = { sources: string[]; quotes: string[]; point?: number; reason: string };
export type ProductionDraft = {
  writingRequirements?: Record<string, WritingRequirementResult>;
  writingEvidence?: { reviewed: string[]; coverage: string[][]; criteria: Record<string, WritingProof>; editReview?: Record<string, { decision: "keep" | "drop"; reason: string }> };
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
    retry: input.pilot.retry,
  };
  return {
    level: input.level, language: input.lang === "en" ? "English" : "Russian", task: input.task,
    genre: input.genre, ...(pilot ? { pilot, requirements: writingRequirements(input.points) } : {}),
    points: input.points, criteria: inputCriteria(input),
    passages: answerPassages(input.answers).flat(), response: input.answers[0] ?? "",
  };
}

export function writingRepairInput(input: WritingRepairInput) {
  const { repair, draft, proofread } = input;
  return {
    ...writingInput(input),
    repair: {
      requirements: Object.fromEntries(repair.requirements.map((id) => [id, {
        assessment: draft.writingRequirements?.[id], independent: { status: proofread.coverage[id], ...proofread.basis[id] },
      }])),
      criteria: Object.fromEntries(repair.criteria.map((id) => [id, {
        assessment: { mark: draft.criteria[id].mark, ...draft.writingEvidence?.criteria[id] },
        independent: { mark: proofread.marks[id], ...proofread.basis[id] },
      }])),
      edits: repair.edits,
    },
  };
}

export function speakingInput(input: SpeakingFeedbackInput) {
  const passages = answerPassages(input.answers);
  return {
    level: input.level, language: input.lang === "en" ? "English" : "Russian", instructions: input.task,
    criteria: inputCriteria(input),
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
  // Bind each diagnosis to the matching point supplied by the task. The model does not supply the requirement text.
  const coverage = input.points.map((_, index): Coverage => {
    if (input.kind === "speaking" && !input.answers[index]?.trim()) return { status: "unavailable", reason: "" };
    const { status, reason } = obj(rawCoverage[index]);
    const detail = clean(reason, 1200);
    if ((status !== "full" && status !== "partial" && status !== "missing") || !detail) throw new Error("Invalid placement task coverage");
    return { status, reason: detail };
  });
  const references = new Map(answerPassages(input.answers).flat().map(({ id, text }) => [id, text]));
  const pilot = input.kind === "writing" ? input.pilot : undefined;
  const examples = (value: unknown) => {
    const rows: Example[] = [];
    for (const item of Array.isArray(value) ? value : []) {
      const row = obj(item), source = clean(row.source, 32).toUpperCase();
      const passage = references.get(source), candidate = clean(row.quote, 100), comment = clean(row.comment, 125);
      const quote = pilot ? passage : passage && candidate ? originalQuote(passage, candidate) : undefined;
      if (quote && comment && !/\[(?:email|имя|телефон)\]/i.test(quote) && !rows.some((entry) => entry.quote === quote)) rows.push({ source, quote, comment });
      if (rows.length === 2) break;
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
  } : undefined;
  return { coverage, criteria, studentSummary, edits: data.edits, language, writingEvidence };
}

export function compareProductionReview(input: FeedbackInput, initial: ProductionDraft, checked: ProductionDraft,
  writingDisagreements?: WritingDisagreement[]) {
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
    ...(writingDisagreements?.length ? { writingDisagreements } : {}),
    removed: first.filter((edit) => !after.has(key(edit))),
    added: second.filter((edit) => !before.has(key(edit))),
  };
}

export function formatProductionFeedback(input: FeedbackInput, draft: ProductionDraft) {
  const en = input.lang === "en";
  const speaking = input.kind === "speaking";
  const focus = speaking ? "discourse" : "content";
  const status = {
    full: en ? "covered" : "раскрыто", partial: en ? "partly covered" : "частично раскрыто",
    missing: en ? "missing" : "пропущено", unavailable: en ? "no transcribed answer" : "нет расшифрованного ответа",
  };
  const counts = { full: 0, partial: 0, missing: 0, unavailable: 0 };
  draft.coverage.forEach(({ status }) => { counts[status]++; });
  const coverage = draft.coverage.map(({ status: state, reason }, i) => `${i + 1}. ${input.points[i]} — ${status[state]}.${reason ? ` ${reason}` : ""}`);
  const coverageSummary = en
    ? `Task requirements: ${counts.full} covered, ${counts.partial} partly covered, ${counts.missing} missing.`
    : `По пунктам задания: выполнено полностью — ${counts.full}, частично — ${counts.partial}, пропущено — ${counts.missing}.`;
  const speakingSummary = en
    ? `Questions: ${counts.full} covered, ${counts.partial} partly covered, ${counts.missing} off topic, ${counts.unavailable} without a transcript.`
    : `По вопросам: раскрыто — ${counts.full}, частично — ${counts.partial}, без ответа по теме — ${counts.missing}, без расшифровки — ${counts.unavailable}.`;
  const coverageHeading = speaking ? speakingSummary : coverageSummary;
  const languageDetails = draft.language && (["vocabulary", "grammar"] as const).map((key) => {
    const label = key === "grammar" ? (en ? "Grammar" : "Грамматика") : (en ? "Vocabulary" : "Лексика");
    const { accuracy, range, examples } = draft.language![key];
    return [
      label,
      `${en ? "Accuracy" : "Точность"} · ${accuracy}`,
      `${en ? "Range" : "Диапазон"} · ${range}`,
      ...examples.map(({ quote, comment }) => `«${quote}» — ${comment}`),
    ].join("\n");
  });
  const score: PlacementScore = { scores: speaking ? { pronunciation: null } : {}, why: {}, summary: draft.studentSummary, ...parsePlacementEdits(draft.edits, input) };
  const teacher = assessedCriteria(input).map(({ id, en: nameEn, name }) => {
    const result = draft.criteria[id];
    score.scores[id] = result.mark;
    const support = (heading: string, examples: Example[]) => examples.length
      ? [heading, ...examples.map(({ source, quote, comment }) => {
        const number = source.match(/^A(\d+)S/)?.[1];
        const label = speaking && number ? `${en ? "Question" : "Вопрос"} ${number}. ` : "";
        return `${label}«${quote}» — ${comment}`;
      })].join("\n")
      : "";
    const corrections = (score.edits ?? []).filter((edit) => edit.criterion === id && edit.kind !== "uncertain").map((edit) => {
      const location = speaking ? `${en ? "Question" : "Вопрос"} ${edit.part + 1}. ` : "";
      const replacement = edit.corrected ? `«${edit.corrected}»` : (en ? "remove this fragment" : "убрать фрагмент");
      const prefix = draft.writingRequirements && edit.kind === "suggestion" ? "Возможное улучшение. "
        : draft.writingRequirements && edit.kind === "context" ? "Замечание по контексту. " : "";
      return `${prefix}${location}«${edit.original}» → ${replacement}. ${edit.explanation}`;
    });
    const steps = result.recommendations.map(({ problem, action, example }) =>
      [problem, action, `${en ? "Example" : "Пример"} — «${example}»`].join("\n"));
    const advice = steps.length
      ? [result.mark < 5 ? (en ? "How to work towards 5/5" : "Как приблизиться к 5/5") : (en ? "Further practice" : "Дальнейшая практика"), ...steps].join("\n\n")
      : "";
    const coverageText = id === focus && coverage.length ? [coverageHeading, ...coverage].join("\n") : "";
    const strengths = support(en ? "What you did well" : "Что получилось", result.strengths);
    const pilot = Boolean(draft.writingRequirements);
    score.why[id] = [
      ...(pilot ? [result.student, strengths, coverageText] : [coverageText, result.student]),
      ...(id === "language" ? languageDetails ?? [] : []),
      pilot ? "" : strengths,
      corrections.length ? [en ? "Corrections in your response" : "Все отмеченные правки", ...corrections].join("\n") : "",
      advice || support(en ? "What to improve" : "Что улучшить", result.growth),
    ].filter(Boolean).join("\n\n");
    const title = `${en ? nameEn ?? name : name} · ${result.mark}/5`;
    return [
      title, ...(pilot ? [result.teacher, strengths, coverageText] : [coverageText, result.teacher]),
      ...(id === "language" ? languageDetails ?? [] : []),
      draft.writingEvidence?.criteria[id]?.reason ?? "",
      ...(draft.writingEvidence?.criteria[id]?.quotes.map((quote) => `«${quote}»`) ?? []),
      pilot ? "" : support(en ? "Evidence of strength" : "Подтверждение сильной стороны", result.strengths.slice(0, 1)),
      support(en ? "Evidence of a limitation" : "Пример ограничения", result.growth.slice(0, 1)),
      ...(pilot ? corrections : []),
      advice,
    ].filter(Boolean).join("\n");
  });
  const needsExamples = assessedCriteria(input).filter(({ id }) => draft.criteria[id].needsExample).map(({ id }) => id);
  if (needsExamples.length) score.needsExamples = needsExamples;
  if (draft.reviewIncomplete || score.unplaced || (input.kind === "writing" && input.diagnosisVersion === 2 && !draft.language)) score.reviewIncomplete = true;
  return { score, teacherNote: teacher.join("\n\n").slice(0, 60000) };
}

export type SkillTeacherNotes = Record<string, { text: string; generated?: string }>;

export function skillTeacherText(notes: SkillTeacherNotes | undefined, taskId: string | undefined) {
  return taskId ? notes?.[taskId]?.text ?? "" : "";
}
