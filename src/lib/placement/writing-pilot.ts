import { answerPassages, parsePlacementEdits } from "./ai-feedback";
import type { ProductionDraft, WritingFeedbackInput } from "./production-feedback";

export const WRITING_PILOT_VERSION = "writing-0.3/genre-1.0/evidence-2";

export type WritingPilot = {
  taskId: string;
  stage: "first" | "independent" | "resolve";
  disputes?: string[];
  candidates?: ProductionDraft[];
};

export function writingPilotMode(teacherId: string, teen: boolean, accounts = process.env.PLACEMENT_WRITING_PILOT_TEACHERS,
  mode = process.env.PLACEMENT_WRITING_PILOT_MODE) {
  if (teen || !accounts?.split(",").some((value) => value.trim() === teacherId)) return "legacy";
  return mode === "on" ? "pilot" : "manual";
}

export function writingEvidenceProblems(draft: ProductionDraft, input: WritingFeedbackInput) {
  const problems: string[] = [];
  if (draft.reviewIncomplete) return ["Модель вернула неполный результат."];
  const passages = answerPassages(input.answers).flat();
  const reference = new Map(passages.map(({ id, text }) => [id, text]));
  const evidence = draft.writingEvidence;
  if (!evidence || !passages.every(({ id }) => evidence.reviewed.includes(id))) problems.push("Не отмечена вычитка всех фрагментов.");
  if (evidence?.coverage.length !== draft.coverage.length) problems.push("Карта доказательств не совпадает с пунктами задания.");
  if (!draft.language) problems.push("Нет раздельного разбора лексики и грамматики.");
  for (const [index, row] of draft.coverage.entries()) {
    if (row.status !== "missing" && !evidence?.coverage[index]?.some((anchor) => reference.has(anchor))) {
      problems.push(`Пункт задания ${index + 1}: нет привязки к ответу.`);
    }
  }
  for (const { id, name } of input.criteria) {
    const row = draft.criteria[id], proof = evidence?.criteria[id];
    const grounded = proof?.sources.some((source) => reference.has(source));
    const point = proof?.point;
    const missing = typeof point === "number" && Number.isInteger(point) && point >= 1 && point <= draft.coverage.length &&
      ["partial", "missing"].includes(draft.coverage[point - 1].status);
    if (!proof?.reason || (!grounded && !missing) || ((id === "achievement" || id === "language") && !grounded)) {
      problems.push(`${name}: не найдено конкретное основание балла.`);
    }
    if (row.needsExample || (row.mark < 5 && row.recommendations.some(({ example }) => {
      const model = example.replace(/^(?:for example|e\.g\.)\s*[:,.]?\s*/i, "");
      return !/[a-z]{2,}/i.test(model) || /^(?:add (?:more )?details|give an example|use examples?)\W*$/i.test(model.trim());
    }))) {
      problems.push(`${name}: нужен применимый английский пример.`);
    }
  }
  if (parsePlacementEdits(draft.edits, input).unplaced) problems.push("Есть правки без точной привязки к оригиналу.");
  return problems;
}

const editIdentity = (edit: ReturnType<typeof parsePlacementEdits>["edits"][number]) =>
  JSON.stringify([edit.criterion, edit.category, edit.start, edit.end, edit.corrected]);
const editIdentities = (draft: ProductionDraft, input: WritingFeedbackInput) =>
  new Set(parsePlacementEdits(draft.edits, input).edits.map(editIdentity));

export function writingDisputes(first: ProductionDraft, second: ProductionDraft, input: WritingFeedbackInput) {
  const conflict = input.criteria.flatMap(({ id, name }) =>
    first.criteria[id].mark !== second.criteria[id].mark ? [`${name}: ${first.criteria[id].mark} / ${second.criteria[id].mark}.`] : []);
  for (const [index, row] of first.coverage.entries()) {
    if (row.status !== second.coverage[index].status) conflict.push(`Пункт ${index + 1}: ${row.status} / ${second.coverage[index].status}.`);
  }
  const proposals = (draft: ProductionDraft) => parsePlacementEdits(draft.edits, input).edits
    .filter((edit) => edit.kind !== "suggestion" && edit.kind !== "uncertain");
  const a = proposals(first), b = proposals(second);
  const only = (own: typeof a, other: typeof a) => own.filter((edit) => !other.some((match) => editIdentity(match) === editIdentity(edit)));
  for (const edit of [...only(a,b), ...only(b,a)]) {
    conflict.push(`Правка ${edit.criterion} ${edit.start}–${edit.end}: требуется сверка.`);
  }
  return conflict;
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

export async function evaluateWritingPilot(
  input: WritingFeedbackInput,
  taskId: string,
  assess: (pilot: WritingPilot, first?: ProductionDraft) => Promise<ProductionDraft>,
) {
  let technicalRetry = false;
  async function run(pilot: WritingPilot, first?: ProductionDraft) {
    try {
      return await assess(pilot, first);
    } catch (error) {
      const transient = error instanceof Error && (error.name === "TimeoutError" ||
        /(?:operation was aborted due to timeout|pilot writing response malformed)/i.test(error.message));
      if (!transient || technicalRetry) throw error;
      technicalRetry = true;
      return assess(pilot, first);
    }
  }
  const initial = await run({ taskId, stage: "first" });
  const independent = await run({ taskId, stage: "independent" }, initial);
  const disputes = [...new Set([...writingEvidenceProblems(initial, input),
    ...writingEvidenceProblems(independent, input), ...writingDisputes(initial, independent, input)])];
  if (!disputes.length) return { initial, independent, checked: independent, disputes, problems: [] as string[] };
  const checked = await run({ taskId, stage: "resolve", disputes, candidates: [initial, independent] }, initial);
  const problems = writingEvidenceProblems(checked, input);
  for (const { id, name } of input.criteria) {
    if (initial.criteria[id].mark === independent.criteria[id].mark && checked.criteria[id].mark !== independent.criteria[id].mark) {
      problems.push(`${name}: при сверке изменился согласованный балл.`);
    }
  }
  for (const [index, row] of independent.coverage.entries()) {
    if (initial.coverage[index].status === row.status && checked.coverage[index].status !== row.status) {
      problems.push(`Пункт ${index + 1}: при сверке изменился согласованный статус.`);
    }
  }
  const agreed = editIdentities(independent, input), final = editIdentities(checked, input);
  if ([...editIdentities(initial, input)].some((id) => agreed.has(id) && !final.has(id))) {
    problems.push("При сверке исчезло замечание, подтверждённое обоими проходами.");
  }
  const decisions = checked.writingEvidence?.resolution;
  if (decisions?.length !== disputes.length || decisions.some((decision) => !decision.trim())) {
    problems.push("Не объяснены решения по всем расхождениям.");
  }
  return { initial, independent, checked, disputes, problems };
}
