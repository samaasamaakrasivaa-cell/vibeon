import { answerPassages, parsePlacementEdits } from "./ai-feedback";
import { parseProductionDraft, type Coverage, type ProductionDraft, type WritingFeedbackInput } from "./production-feedback";

export const WRITING_PILOT_VERSION = "writing-0.4/genre-1.0/evidence-4";
export const WRITING_COVERAGE = ["full", "partial", "missing"] as const;
export const WRITING_EDIT_CRITERIA = {
  grammar: "language", vocabulary: "language", collocation: "language", phrasing: "language",
  punctuation: "language", spelling: "language", register: "achievement", cohesion: "organisation", range: "language",
} as const;
export const WRITING_EDIT_KINDS = ["error", "context", "suggestion"] as const;
export const WRITING_EDIT_DECISIONS = ["keep", "drop"] as const;
type Status = typeof WRITING_COVERAGE[number];
export const WRITING_FORMAT_ERROR = "Pilot Writing response malformed";
export type WritingPilot = { taskId: string; stage: "assess" | "proofread" | "resolve"; retry?: string };
type WritingBasis = { reason: string; sources: string[] };
export type WritingRequirementResult = WritingBasis & { status: Status; example: string };
type WritingPosition = { value: number | Status; reason: string; quotes: string[] };
export type WritingDisagreement = {
  id: string; label: string; assessment: WritingPosition; proofread: WritingPosition; resolved: WritingPosition;
};
type WritingCategory = keyof typeof WRITING_EDIT_CRITERIA;
type WritingEditKind = typeof WRITING_EDIT_KINDS[number];
type WritingEdit = {
  part: number; original: string; occurrence: number; corrected: string; criterion: string;
  category: WritingCategory; kind: WritingEditKind; explanation: string;
};
export type WritingProofread = {
  coverage: Record<string, Status>; marks: Record<string, number>; basis: Record<string, WritingBasis>;
  reviewed: string[]; edits: WritingEdit[]; problems: string[];
};
export type WritingRepair = {
  requirements: string[]; criteria: string[]; edits: Record<string, WritingEdit>;
};
export type WritingRepairInput = WritingFeedbackInput & {
  repair: WritingRepair; draft: ProductionDraft; proofread: WritingProofread;
};

export function writingPilotMode(teacherId: string, teen: boolean, accounts = process.env.PLACEMENT_WRITING_PILOT_TEACHERS,
  mode = process.env.PLACEMENT_WRITING_PILOT_MODE) {
  if (teen || !accounts?.split(",").some((value) => value.trim() === teacherId)) return "legacy";
  return mode === "on" ? "pilot" : "manual";
}

const genres: [ids: string[], guidance: string][] = [
  [["A1-01","A1-02","A1-03","A1-04","A1-05","A1-06"], "Judge clear everyday actions and details; a brief note needs neither letter ceremony nor an essay structure."],
  [["A2-01","A2-02","A2-03","A2-04","A2-06","B1-01"], "Judge tone for the recipient, usable details and explicit counts. A closing matters only for its function."],
  [["A2-05"], "A lost-item notice should enable recognition and return. Assess the information requested; fictional contact details suffice."],
  [["B1-02"], "Check the required opening, subsequent events and meaningful ending where specified; an open ending can work."],
  [["B1-03","B1-05","B2-04","C1-05"], "Match register and desired reader action. Distinguish enquiry, complaint and recommendation. Check each requested detail, including a development area if asked."],
  [["B1-04","B1-06","B2-05"], "Assess reader relevance, development and transitions. Titles and rhetorical questions are optional."],
  [["B2-01","C1-04"], "Assess evaluation, evidence and audience or recommendation when asked. Identify specifically which positive/negative aspect or change in thinking is missing."],
  [["B2-02","B2-06"], "Assess a supported opinion. An opposing view is optional unless asked; use the task for any explicit example count and ending."],
  [["B2-03"], "Assess both sides and the writer’s own view according to the task. Equal space and a fixed position placement are optional."],
  [["C1-03","C1-06"], "Judge comparison, consequences, qualification and synthesis. A grounded conclusion can take a side. Follow the actual list of topics in the task."],
  [["C1-01"], "Report findings and practical recommendations. If the task asks for headings, reflect their absence in coverage and Organisation without an automatic Content deduction."],
  [["C1-02"], "Assess the link between present conditions, justified changes and benefits for distinguishable groups. Clear paragraphs are acceptable when headings are not requested. A concluding priority is useful when it helps the council decide."],
];

export function writingGenreGuidance(taskId: string) {
  return genres.find(([ids]) => ids.includes(taskId.replace(/^W-/, "")))?.[1] ??
    "Infer genre, recipient and purpose from the task snapshot; treat conventions according to their communicative impact.";
}

// Match the exact point text so saved or overridden tasks keep their own requirements.
const subrequirements = new Map<string, string[]>(Object.entries({
  "ask your flatmate to do two things for you": ["ask for a first favour", "ask for a second, distinct favour"],
  "suggest two places to visit": ["suggest a first place to visit", "suggest a second, distinct place to visit"],
  "give your friend two ideas": ["give a first idea for staying active", "give a second, distinct idea for staying active"],
  "say where and when the party is": ["say where the party is", "say when the party is"],
  "say when and where you lost it": ["say when you lost the bag", "say where you lost the bag"],
  "describe the bag and what is inside": ["describe the bag", "describe what is inside the bag"],
  "ask about the dates and the price": ["ask about the dates", "ask about the price"],
  "say what was good and not so good": ["explain what was good", "explain what was not so good"],
  "support it with reasons and examples": ["give reasons that support the opinion", "give examples that illustrate those reasons"],
  "discuss at least two points with examples": ["discuss a first point and give its example", "discuss a second, distinct point and give its example"],
  "use clear sections with headings": ["organise the report into clear sections", "use headings for those sections"],
  "explain what you would change and why": ["specify the proposed changes", "give a reason for each proposed change"],
  "show how the changes would benefit different groups": ["explain the benefit for one group", "explain the benefit for a different group and assess the benefit for every additional group mentioned"],
  "say whether you would recommend it and to whom": ["say whether you would recommend it", "identify who you would recommend it to, if anyone"],
  "consider productivity, relationships and cities": ["consider the effects on productivity", "consider the effects on relationships at work", "consider the effects on cities"],
}));

export function writingRequirements(points: string[]) {
  return points.flatMap((point, index) => (subrequirements.get(point) ?? [point]).map((text, part) => ({
    id: `P${index + 1}R${part + 1}`, point: index, text,
  })));
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const note = (value: unknown, max = 1400) => typeof value === "string" ? value.trim().slice(0, max) : "";
const statusOf = (value: unknown) => WRITING_COVERAGE.find((status) => value === status);
const validMark = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 5;
const malformed = (detail: string) => new Error(`${WRITING_FORMAT_ERROR}: ${detail}`);
const inRussian = (value: string) => /\p{Script=Cyrillic}/u.test(value);
const categoryOf = (value: unknown) => Object.keys(WRITING_EDIT_CRITERIA).find((key) => key === value) as WritingCategory | undefined;
const kindOf = (value: unknown) => WRITING_EDIT_KINDS.find((key) => key === value);
function editKind(category: WritingCategory, kind: WritingEditKind): WritingEditKind {
  if (category === "range" || kind === "suggestion") return "suggestion";
  return category === "register" || category === "cohesion" ? "context" : kind;
}

function usableExample(value: string) {
  const example = value.replace(/^(?:for example|e\.g\.)\s*[:,.]?\s*/i, "");
  return /[a-z]{2,}/i.test(example) && !inRussian(example) && !/^(?:add (?:more )?details|give an example|use examples?)\W*$/i.test(example);
}

function parseRequirements(raw: unknown, input: WritingFeedbackInput, selected: string[]) {
  const source = new Set(answerPassages(input.answers).flat().map(({ id }) => id));
  return Object.fromEntries(selected.map((id) => {
    const row = record(record(raw)[id]), status = statusOf(row.status), reason = note(row.reason);
    if (!status || !inRussian(reason) || !Array.isArray(row.sources)) throw malformed(`${id}: return a valid status, Russian reason and source IDs.`);
    const sources = [...new Set(row.sources.map((value) => note(value, 32)))];
    const example = note(row.example, 700);
    if (sources.some((item) => !source.has(item)) || (status === "missing" ? sources.length > 0 : !sources.length) ||
        (status !== "full" && !usableExample(example))) {
      throw malformed(`${id}: check exact evidence IDs, and give an English example for a partial or missing requirement.`);
    }
    return [id, { status, reason, sources, example } satisfies WritingRequirementResult];
  }));
}

function withRequirements(draft: ProductionDraft, input: WritingFeedbackInput, requirements: Record<string, WritingRequirementResult>) {
  const definitions = writingRequirements(input.points);
  const coverageEvidence: string[][] = [];
  const coverage = input.points.map((_, index): Coverage => {
    const rows = definitions.filter(({ point }) => point === index).map(({ id, text }) => ({ ...requirements[id], text }));
    coverageEvidence.push([...new Set(rows.flatMap(({ sources }) => sources))]);
    const status = rows.every((row) => row.status === "full") ? "full" : rows.every((row) => row.status === "missing") ? "missing" : "partial";
    const statusText = { full: "раскрыто", partial: "частично раскрыто", missing: "пропущено" };
    const reason = rows.map((row) => [
      rows.length > 1 ? `«${row.text}» — ${statusText[row.status]}. ` : "",
      row.reason, row.status === "full" ? "" : ` Предложенный текст — «${row.example}».`,
    ].join("")).join("\n");
    return { status, reason };
  });
  return { ...draft, coverage, writingRequirements: requirements,
    writingEvidence: { ...draft.writingEvidence!, coverage: coverageEvidence } };
}

function parseWritingDraft(raw: unknown, input: WritingFeedbackInput) {
  try {
    return parseProductionDraft(raw, input);
  } catch (error) {
    const problem = error instanceof Error ? error.message : "";
    const criterion = input.criteria.find(({ id }) => problem === `Incomplete placement criterion: ${id}`);
    if (criterion) throw malformed(`criteria.${criterion.id}: give a mark from 0 to 5 and both Russian explanations.`);
    if (problem === "Missing placement summary") throw malformed("Provide a studentSummary.");
    throw error;
  }
}

export function parseWritingAssessment(raw: unknown, input: WritingFeedbackInput) {
  const data = record(raw);
  const requirements = parseRequirements(data.requirements, input, writingRequirements(input.points).map(({ id }) => id));
  // The assessment parser supplies rubric fields and resolves quotations from passage IDs.
  const draft = parseWritingDraft({
    ...data, coverage: input.points.map(() => ({ status: "missing", reason: "—" })), edits: [],
  }, input);
  return withRequirements(draft, input, requirements);
}

export function parseWritingProofread(raw: unknown, input: WritingFeedbackInput): WritingProofread {
  const data = record(raw), requirements = writingRequirements(input.points);
  const coverage = Object.fromEntries(requirements.map(({ id }) => {
    const status = statusOf(record(data.coverage)[id]);
    if (!status) throw malformed(`coverage.${id}: provide a status.`);
    return [id, status];
  }));
  const marks = Object.fromEntries(input.criteria.map(({ id }) => {
    const mark = record(data.marks)[id];
    if (!validMark(mark)) throw malformed(`marks.${id}: give an integer from 0 to 5.`);
    return [id, mark];
  }));
  if (!Array.isArray(data.passages)) throw malformed("Return one proofreading row for every passage.");
  const references = new Set(answerPassages(input.answers).flat().map(({ id }) => id));
  const basis = Object.fromEntries([...Object.keys(coverage), ...Object.keys(marks)].map((id) => {
    const row = record(record(data.basis)[id]), reason = note(row.reason, 400);
    const sources = Array.isArray(row.sources) ? [...new Set(row.sources.map((value) => note(value, 32)))] : undefined;
    if (!inRussian(reason) || !sources || sources.length > 2 || sources.some((source) => !references.has(source)) ||
        (coverage[id] === "missing" && sources.length > 0) ||
        ((coverage[id] === "full" || coverage[id] === "partial") && !sources.length)) {
      throw malformed(`basis.${id}: give a short Russian reason and up to two exact passage IDs. Use [] for a missing requirement.`);
    }
    return [id, { reason, sources }];
  }));

  const answer = input.answers[0] ?? "";
  let previousEnd = 0;
  const passages = new Map(answerPassages([answer])[0].map(({ id, text }) => {
    const start = answer.indexOf(text, previousEnd);
    previousEnd = start + text.length;
    return [id, { start, end: previousEnd }];
  }));
  const edits: WritingEdit[] = [], reviewed = new Set<string>(), problems: string[] = [];
  for (const rawPassage of data.passages) {
    const row = record(rawPassage), id = note(row.source, 32), passage = passages.get(id);
    if (!passage || reviewed.has(id) || !Array.isArray(row.edits)) {
      problems.push("Неверная или повторная запись о вычитке фрагмента.");
      continue;
    }
    reviewed.add(id);
    for (const rawEdit of row.edits) {
      const edit = record(rawEdit), original = note(edit.original, 500), corrected = edit.corrected;
      const occurrence = edit.occurrence, category = categoryOf(edit.category), kind = kindOf(edit.kind);
      if (!original || original !== edit.original || typeof corrected !== "string" || !corrected.trim() || corrected.trim() === original ||
          !category || !kind || !inRussian(note(edit.explanation)) || typeof occurrence !== "number" ||
          !Number.isInteger(occurrence) || occurrence < 1 || occurrence > passage.end - passage.start) {
        problems.push(`${id}: непригодный формат правки.`);
        continue;
      }
      const first = answer.indexOf(original);
      let start = answer.indexOf(original, passage.start);
      const unique = first === start && start >= 0 && answer.indexOf(original, start + 1) < 0;
      if (!unique) {
        for (let i = 1; i < occurrence && start >= 0 && start < passage.end; i++) {
          start = answer.indexOf(original, start + original.length);
        }
      }
      if (start < 0 || start >= passage.end || /\[(?:email|имя|телефон)\]/i.test(original)) {
        problems.push(`${id}: правка не привязана к исходному фрагменту.`);
        continue;
      }
      let globalOccurrence = 1;
      let match = first;
      for (; match >= 0 && match < start; match = answer.indexOf(original, match + original.length)) globalOccurrence++;
      if (match !== start) {
        problems.push(`${id}: неоднозначное вхождение правки.`);
        continue;
      }
      edits.push({
        part: 1, original, occurrence: globalOccurrence, corrected, category, criterion: WRITING_EDIT_CRITERIA[category],
        kind: editKind(category, kind),
        explanation: note(edit.explanation, 700),
      });
    }
  }
  const unchecked = [...passages.keys()].filter((id) => !reviewed.has(id));
  if (unchecked.length) problems.push(`Не подтверждена вычитка: ${unchecked.join(", ")}.`);
  if (parsePlacementEdits(edits, input).unplaced) problems.push("Вычитка вернула дубликаты или непригодные правки.");
  return { coverage, marks, basis, reviewed: [...reviewed], edits, problems };
}

export function parseWritingRepair(raw: unknown, input: WritingRepairInput) {
  const data = record(raw), { draft, repair } = input;
  const requirements = { ...draft.writingRequirements, ...parseRequirements(data.requirements, input, repair.requirements) };
  const criteria = record(data.criteria), evidence = record(record(data.writingEvidence).criteria);
  const missing = repair.criteria.filter((id) => !Object.hasOwn(criteria, id) || !Object.hasOwn(evidence, id));
  if (missing.length) throw malformed(`Return the reassessed criterion and evidence for ${missing.join(", ")}.`);
  const patchedCriteria = Object.fromEntries(repair.criteria.map((id) => [id, criteria[id]]));
  const patchedEvidence = Object.fromEntries(repair.criteria.map((id) => [id, evidence[id]]));
  const decisions = record(data.edits);
  const editReview: Record<string, { decision: "keep" | "drop"; reason: string }> = {};
  const edits = input.proofread.edits.flatMap((edit, index) => {
    const id = `E${index + 1}`;
    if (!repair.edits[id]) return [edit];
    const row = record(decisions[id]), decision = WRITING_EDIT_DECISIONS.find((value) => value === row.decision);
    const reason = note(row.reason, 700);
    if (!decision || !inRussian(reason)) throw malformed(`edits.${id}: give a decision and Russian reason.`);
    editReview[id] = { decision, reason };
    if (decision === "drop") return [];
    const category = categoryOf(row.category), kind = kindOf(row.kind);
    if (!category || !kind) throw malformed(`edits.${id}: give a valid category and kind.`);
    return [{ ...edit, category, kind: editKind(category, kind), criterion: WRITING_EDIT_CRITERIA[category], explanation: reason }];
  });
  const patched = parseWritingDraft({
    ...draft, edits, criteria: { ...draft.criteria, ...patchedCriteria },
    writingEvidence: { ...draft.writingEvidence, criteria: { ...draft.writingEvidence?.criteria, ...patchedEvidence } },
    ...(repair.criteria.includes("language") ? { language: data.language } : {}),
    studentSummary: repair.criteria.length ? data.studentSummary : draft.studentSummary,
  }, input);
  for (const { id } of input.criteria) {
    if (!repair.criteria.includes(id)) patched.criteria[id] = draft.criteria[id];
  }
  return withRequirements({ ...patched, writingEvidence: { ...patched.writingEvidence!, editReview } }, input, requirements);
}

function writingAssessmentProblems(draft: ProductionDraft, input: WritingFeedbackInput) {
  const problems: string[] = [];
  const reference = new Set(answerPassages(input.answers).flat().map(({ id }) => id));
  const evidence = draft.writingEvidence;
  if (!draft.language) problems.push("Нет раздельного разбора лексики и грамматики.");
  for (const { id, name } of input.criteria) {
    const row = draft.criteria[id], proof = evidence?.criteria[id];
    const grounded = proof?.sources.some((source) => reference.has(source));
    const point = proof?.point;
    const missing = typeof point === "number" && point >= 1 && point <= draft.coverage.length &&
      ["partial", "missing"].includes(draft.coverage[point - 1].status);
    if (!proof?.reason || (!grounded && !missing) || ((id === "achievement" || id === "language") && !grounded)) {
      problems.push(`${name}: не найдено конкретное основание балла.`);
    }
    if (!inRussian(row.teacher) || !inRussian(row.student) || !inRussian(proof?.reason ?? "")) {
      problems.push(`${name}: требуется пояснение по-русски для обеих аудиторий.`);
    }
    if (row.mark > 0 && !row.strengths.length) problems.push(`${name}: нужен пример из работы, объясняющий балл.`);
    if (row.needsExample || row.recommendations.some(({ example }) => !usableExample(example))) {
      problems.push(`${name}: нужен применимый английский пример.`);
    }
  }
  return problems;
}

export function writingEvidenceProblems(draft: ProductionDraft, input: WritingFeedbackInput) {
  const problems = writingAssessmentProblems(draft, input);
  if (answerPassages(input.answers).flat().some(({ id }) => !draft.writingEvidence?.reviewed.includes(id))) {
    problems.push("Не отмечена вычитка всех фрагментов.");
  }
  if (parsePlacementEdits(draft.edits, input).unplaced) problems.push("Есть правки без точной привязки к оригиналу.");
  return problems;
}

type WritingCalls = {
  assess: (input: WritingFeedbackInput) => Promise<ProductionDraft>;
  proofread: (input: WritingFeedbackInput) => Promise<WritingProofread>;
  resolve: (input: WritingRepairInput) => Promise<ProductionDraft>;
};
export type WritingAttempt = { stage: WritingPilot["stage"]; attempt: number; ms: number; error?: string };

export async function evaluateWritingPilot(
  input: WritingFeedbackInput, taskId: string, calls: WritingCalls, observe?: (attempt: WritingAttempt) => void,
) {
  let technicalRetry = false;
  async function run<T>(stage: WritingPilot["stage"], assess: (pilot: WritingPilot) => Promise<T>) {
    const attempt = async (number: number, retry?: string) => {
      const started = Date.now();
      try {
        const result = await assess({ taskId, stage, retry });
        observe?.({ stage, attempt: number, ms: Date.now() - started });
        return result;
      } catch (error) {
        observe?.({ stage, attempt: number, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    };
    try {
      return await attempt(1);
    } catch (error) {
      if (technicalRetry || !(error instanceof Error)) throw error;
      const timeout = error.name === "TimeoutError" || /operation was aborted due to timeout/i.test(error.message);
      const format = error.message === WRITING_FORMAT_ERROR || error.message.startsWith(`${WRITING_FORMAT_ERROR}: `);
      if (!timeout && !format) throw error;
      const retry = timeout ? "The previous request timed out. Return the complete requested JSON with concise wording."
        : error.message.slice(WRITING_FORMAT_ERROR.length + 2, 1000) ||
          "Return a complete, valid JSON object in the requested format.";
      technicalRetry = true;
      return attempt(2, retry);
    }
  }

  const initial = await run("assess", async (pilot) => {
    const draft = await calls.assess({ ...input, pilot });
    const problems = writingAssessmentProblems(draft, input);
    if (problems.length && !technicalRetry) throw malformed(problems.join(" "));
    return draft;
  });
  const independent = await run("proofread", async (pilot) => {
    const review = await calls.proofread({ ...input, pilot });
    if (review.problems.length && !technicalRetry) throw malformed(review.problems.join(" "));
    return review;
  });
  const requirements = Object.keys(independent.coverage).filter((id) => independent.coverage[id] !== initial.writingRequirements?.[id]?.status);
  const criteria = input.criteria.map(({ id }) => id).filter((id) =>
    independent.marks[id] !== initial.criteria[id].mark || (id === "content" && requirements.length > 0));
  const edits = Object.fromEntries(independent.edits.map((edit, index) => [`E${index + 1}`, edit]));
  const repair: WritingRepair = { requirements, criteria, edits };
  const draft = { ...initial, edits: independent.edits,
    writingEvidence: { ...initial.writingEvidence!, reviewed: independent.reviewed } };
  const checked = !independent.problems.length && (criteria.length || requirements.length || Object.keys(edits).length)
    ? await run("resolve", (pilot) => calls.resolve({ ...input, pilot, draft, repair, proofread: independent }))
    : draft;
  const problems = [...new Set([...independent.problems, ...writingEvidenceProblems(checked, input)])];
  const disagreements = problems.length ? [] : writingDisagreements(input, initial, independent, checked);
  return { initial, independent, checked, disagreements, disputes: { requirements, criteria, edits: Object.keys(edits) }, problems };
}

function writingDisagreements(
  input: WritingFeedbackInput, initial: ProductionDraft, independent: WritingProofread, checked: ProductionDraft,
): WritingDisagreement[] {
  const passages = new Map(answerPassages(input.answers).flat().map(({ id, text }) => [id, text]));
  const position = (value: WritingPosition["value"], basis?: WritingBasis): WritingPosition => ({
    value, reason: basis?.reason ?? "", quotes: (basis?.sources ?? []).flatMap((id) => passages.get(id) ?? []),
  });
  return [
    ...writingRequirements(input.points).flatMap(({ id, text }) => {
      const first = initial.writingRequirements?.[id], resolved = checked.writingRequirements?.[id];
      const second = independent.coverage[id];
      return !first || !resolved || first.status === second ? [] : [{
        id, label: text, assessment: position(first.status, first),
        proofread: position(second, independent.basis[id]), resolved: position(resolved.status, resolved),
      }];
    }),
    ...input.criteria.flatMap(({ id, name }) => {
      const first = initial.criteria[id].mark, second = independent.marks[id];
      return first === second ? [] : [{
        id, label: name, assessment: position(first, initial.writingEvidence?.criteria[id]),
        proofread: position(second, independent.basis[id]),
        resolved: position(checked.criteria[id].mark, checked.writingEvidence?.criteria[id]),
      }];
    }),
  ];
}
