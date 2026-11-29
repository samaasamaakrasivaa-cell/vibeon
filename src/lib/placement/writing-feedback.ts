import { answerPassages, originalQuote, parsePlacementEdits, type PlacementScore, type ScoreInput } from "./ai-feedback";

export type WritingFeedbackInput = ScoreInput & { kind: "writing"; points: string[] };
type Example = { source: string; quote: string; comment: string };
type CriterionAssessment = {
  mark: number; teacher: string; student: string; strengths: Example[]; growth: Example[];
};
type Coverage = { status: "full" | "partial" | "missing"; reason: string };
export type WritingDraft = {
  coverage: Coverage[]; criteria: Record<string, CriterionAssessment>; studentSummary: string; edits: unknown[];
};

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const clean = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

export function writingInput(input: WritingFeedbackInput) {
  return {
    level: input.level, language: input.lang === "en" ? "English" : "Russian", task: input.task,
    points: input.points, criteria: input.criteria.map(({ id, name, en, bands }) => ({ id, name: en ?? name, bands })),
    passages: answerPassages(input.answers).flat(), response: input.answers[0] ?? "",
  };
}

export function parseWritingDraft(raw: unknown, input: WritingFeedbackInput): WritingDraft {
  const data = obj(raw), rawCoverage = data.coverage;
  if (!Array.isArray(rawCoverage) || rawCoverage.length !== input.points.length || !Array.isArray(data.edits)) {
    throw new Error("Incomplete Writing assessment");
  }
  // Bind each diagnosis to the matching point supplied by the task. The model does not supply the requirement text.
  const coverage = input.points.map((_, index): Coverage => {
    const { status, reason } = obj(rawCoverage[index]);
    const detail = clean(reason, 170);
    if ((status !== "full" && status !== "partial" && status !== "missing") || !detail) throw new Error("Invalid Writing task coverage");
    return { status, reason: detail };
  });
  const references = new Map(answerPassages(input.answers).flat().map(({ id, text }) => [id, text]));
  const examples = (value: unknown) => {
    const rows: Example[] = [];
    for (const item of Array.isArray(value) ? value : []) {
      const row = obj(item), source = clean(row.source, 32).toUpperCase();
      const passage = references.get(source), candidate = clean(row.quote, 100), comment = clean(row.comment, 125);
      const quote = passage && candidate ? originalQuote(passage, candidate) : undefined;
      if (quote && comment && !/\[(?:email|имя|телефон)\]/i.test(quote) && !rows.some((entry) => entry.quote === quote)) rows.push({ source, quote, comment });
      if (rows.length === 2) break;
    }
    return rows;
  };
  const criteria: WritingDraft["criteria"] = {};
  for (const criterion of input.criteria) {
    const row = obj(obj(data.criteria)[criterion.id]);
    const mark = row.mark, teacher = clean(row.teacher, 660), student = clean(row.student, 460);
    if (typeof mark !== "number" || !Number.isInteger(mark) || mark < 0 || mark > 5 || !teacher || !student) {
      throw new Error(`Incomplete Writing criterion: ${criterion.id}`);
    }
    criteria[criterion.id] = { mark, teacher, student, strengths: examples(row.strengths), growth: examples(row.growth) };
  }
  const studentSummary = clean(data.studentSummary, 850);
  if (!studentSummary) throw new Error("Missing Writing summary");
  return { coverage, criteria, studentSummary, edits: data.edits };
}

export function formatWritingFeedback(input: WritingFeedbackInput, draft: WritingDraft) {
  const en = input.lang === "en";
  const status = { full: en ? "covered" : "раскрыто", partial: en ? "partly covered" : "частично раскрыто", missing: en ? "missing" : "пропущено" };
  const counts = { full: 0, partial: 0, missing: 0 };
  draft.coverage.forEach(({ status }) => { counts[status]++; });
  const coverage = draft.coverage.map(({ status: state, reason }, i) => `${i + 1}. ${input.points[i]} — ${status[state]}. ${reason}`);
  const coverageSummary = en
    ? `Task requirements: ${counts.full} covered, ${counts.partial} partly covered, ${counts.missing} missing.`
    : `По пунктам задания: выполнено полностью — ${counts.full}, частично — ${counts.partial}, пропущено — ${counts.missing}.`;
  const score: PlacementScore = { scores: {}, why: {}, summary: draft.studentSummary, ...parsePlacementEdits(draft.edits, input) };
  const teacher = input.criteria.map(({ id, en: nameEn, name }) => {
    const result = draft.criteria[id];
    score.scores[id] = result.mark;
    const support = (heading: string, examples: Example[]) => examples.length
      ? [heading, ...examples.map(({ quote, comment }) => `«${quote}» — ${comment}`)].join("\n")
      : "";
    score.why[id] = [
      id === "content" && coverage.length ? coverageSummary : "", result.student,
      support(en ? "What you did well" : "Что получилось", result.strengths),
      support(en ? "What to improve" : "Что улучшить", result.growth),
    ].filter(Boolean).join("\n\n");
    const title = `${en ? nameEn ?? name : name} · ${result.mark}/5`;
    return [
      title, ...(id === "content" && coverage.length ? [coverageSummary, ...coverage] : []), result.teacher,
      support(en ? "Evidence of strength" : "Подтверждение сильной стороны", result.strengths.slice(0, 1)),
      support(en ? "Evidence of a limitation" : "Пример ограничения", result.growth.slice(0, 1)),
    ].filter(Boolean).join("\n");
  });
  return { score, teacherNote: teacher.join("\n\n").slice(0, 6000) };
}

export type WritingTeacherNotes = Record<string, { text: string; generated?: string }>;

export function writingTeacherText(notes: WritingTeacherNotes | undefined, taskId: string | undefined) {
  return taskId ? notes?.[taskId]?.text ?? "" : "";
}
