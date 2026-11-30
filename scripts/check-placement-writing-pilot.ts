import assert from "node:assert/strict";
import bank from "../content/placement/14_writing_speaking.json";
import { SPECS } from "../src/lib/ai/tasks";
import { writingOutputSchema, writingProofreadSchema, writingRepairSchema } from "../src/lib/placement/writing-output-schema";
import { chat, provider, type ChatReq } from "../src/lib/ai/providers";
import { answerPassages, parsePlacementEdits } from "../src/lib/placement/ai-feedback";
import { compareProductionReview, formatProductionFeedback, type ProductionDraft, type WritingFeedbackInput } from "../src/lib/placement/production-feedback";
import { describe5, RUB_V2 } from "../src/lib/placement/rubric";
import {
  evaluateWritingPilot, parseWritingAssessment, parseWritingProofread, parseWritingRepair,
  writingGenreGuidance, writingPilotMode, writingRequirements, WRITING_PILOT_VERSION, type WritingAttempt,
} from "../src/lib/placement/writing-pilot";

const inputFor = (id: string, answer: string): WritingFeedbackInput => {
  const item = bank.find((row) => row.id === id)!;
  const task = `${item.prompt_en}\nIn your answer: ${item.points?.join("; ")}.\n(${item.min_words}–${item.max_words} words)`;
  return { kind: "writing", lang: "ru", level: item.level, below: "", task,
    points: item.points!, answers: [answer], genre: item.topic_en, diagnosisVersion: 2,
    criteria: RUB_V2.writing.map((c) => ({ id: c.id, name: c.name_ru, level: item.level, below: "",
      bands: [5, 4, 3, 2, 1, 0].map((n) => `${n} — ${describe5(c, item.level, n)}`) })) };
};

type Fixture = {
  id: string; answer: string; expect: string; variant?: string; proposalProofread?: boolean;
  requirements?: Record<string, "full" | "partial" | "missing">;
};

const cases: Fixture[] = [
  { id: "W-C1-02", proposalProofread: true, requirements: { P2R1: "full", P2R2: "full", P3R1: "full", P3R2: "full" }, answer: "The park is currently covered in rubbish. The amount of litter make the paths difficult to use. I suggest adding bins next to the entrances because they would give visitors somewhere to put their waste. By the way, new lighting would make the paths safer for people walking home after dark. Shops nearby might also gain customers if more residents visit the park.", expect: "Agreement and formal register corrections; mark benefits by group; no requirement for headings." },
  { id: "W-A1-01", answer: "Hi Sam! Sorry, I can't meet on Saturday because I have to work. By the way, I'm free on Sunday after lunch. Can we meet at the café then?", expect: "Informal register works; no invented structure requirements." },
  { id: "W-C1-01", requirements: { P3R2: "missing" }, answer: "The current arrangements cause delays and create confusion for the team. Based on the figures provided, I recommend reviewing the timetable and assigning one contact for enquiries. A trial period would help to establish whether these measures work.", expect: "Address the requested headings separately from substantive omissions." },
  { id: "W-B2-02", requirements: { P3R1: "full" }, answer: "Children should help at home without payment. Regular chores teach responsibility: preparing a meal together, for instance, means everyone has a role. For that reason, I think families should agree on a fair set of duties.", expect: "Recognise the position and ending; no automatic penalty for the lack of a counterargument." },
];

const calibrationCases: Fixture[] = [
  { id: "W-A2-02", answer: "Hi Lucy! You could visit the old market. Try our local fish soup. From the station, take bus number 4 to the city centre.",
    expect: "One place is offered. The second place is missing. British spelling is acceptable.",
    requirements: { P1R1: "full", P1R2: "missing", P2R1: "full", P3R1: "full" } },
  { id: "W-B1-03", answer: "Dear Sir or Madam,\nCould you tell me the dates of the weekend course? Should I bring my own apron? I am interested because I want to cook meals for my family.\nKind regards,\nJamie",
    expect: "Dates, items to bring and reason are covered. The price is missing.",
    requirements: { P1R1: "full", P1R2: "missing", P2R1: "full", P3R1: "full" } },
];

async function localChecks() {
  assert.equal(writingPilotMode("id", false, "a,id", "on"), "pilot");
  assert.equal(writingPilotMode("id", false, "id", "paused"), "manual");
  assert.equal(writingPilotMode("id", true, "id", "on"), "legacy");
  assert.equal(writingPilotMode("id", false, "another", "on"), "legacy");
  const tasks = bank.filter((row) => row.type === "writing");
  assert.equal(tasks.length, 30);
  for (const task of tasks) {
    assert.notEqual(writingGenreGuidance(task.id), writingGenreGuidance("unknown"), task.id);
    const points = writingRequirements(task.points!);
    assert.equal(new Set(points.map(({ point }) => point)).size, task.points!.length);
    assert.equal(new Set(points.map(({ id }) => id)).size, points.length);
  }
  assert.deepEqual(writingRequirements(["say where and when the party is"]).map(({ text }) => text),
    ["say where the party is", "say when the party is"]);
  assert.equal(writingRequirements(["say the colour of the bag"]).length, 1);

  const { id } = cases[0];
  const input = inputFor(id, "By the way, by the way. By the way. People pass the park.");
  const passages = answerPassages(input.answers).flat();
  const pilot = { ...input, pilot: { taskId: id, stage: "assess" as const } };
  const ids = writingRequirements(input.points).map(({ id }) => id);
  const name = passages[0].id;
  const raw = {
    requirements: Object.fromEntries(ids.map((id) => [id, { status: "full", reason: "Идея понятна.", sources: [name], example: "" }])),
    criteria: Object.fromEntries(input.criteria.map(({ id }) => [id, { mark: 3, teacher: "Разбор для преподавателя.", student: "Основание балла.",
      strengths: [{ source: name, quote: "Invented by model.", comment: "Указан предмет обсуждения." }],
      growth: [], recommendations: [{ problem: "Тон", action: "Уточни меру.", example: "A further priority is public safety." }] }])),
    language: { grammar: { accuracy: "Точность", range: "Диапазон", examples: [] }, vocabulary: { accuracy: "Точность", range: "Диапазон", examples: [] } },
    studentSummary: "Итог.",
    writingEvidence: { criteria: Object.fromEntries(input.criteria.map(({ id }) =>
      [id, { sources: [name], reason: "Вывод и наблюдаемый эффект.", point: 0 }])) },
  };
  raw.requirements.P2R2 = { status: "missing", reason: "Причина меры пропущена.", sources: [], example: "Lighting would make the path safer after dark." };
  const draft = parseWritingAssessment(raw, pilot);
  assert.equal(draft.criteria.achievement.strengths[0].quote, passages[0].text);
  assert.equal(draft.coverage[1].status, "partial");
  assert.match(draft.coverage[1].reason, /Предложенный текст.*Lighting/);
  assert.throws(() => parseWritingAssessment({
    ...raw, requirements: { ...raw.requirements, P2R2: { ...raw.requirements.P2R2, example: "For example." } },
  }, pilot));
  assert.throws(() => parseWritingAssessment({
    ...raw, requirements: { ...raw.requirements, P2R2: { ...raw.requirements.P2R2, sources: [name] } },
  }, pilot));

  const finding = { original: "By the way", occurrence: 1, corrected: "Additionally", category: "register", kind: "context", explanation: "Разговорный переход." };
  const review = {
    coverage: Object.fromEntries(ids.map((id) => [id, raw.requirements[id].status])),
    marks: Object.fromEntries(input.criteria.map(({ id }) => [id, 3])),
    basis: {
      ...Object.fromEntries(ids.map((id) => [id, { reason: raw.requirements[id].reason, sources: raw.requirements[id].sources }])),
      content: { reason: "Во втором проходе учтена формулировка меры.", sources: [name] },
      ...Object.fromEntries(input.criteria.filter(({ id }) => id !== "content").map(({ id }) => [id, { reason: "Основание оценки.", sources: [name] }])),
    },
    passages: passages.map(({ id }, index) => ({ source: id, edits: index < 2 ? [finding] : [] })),
  };
  const checked = parseWritingProofread(review, input);
  assert.deepEqual(checked.problems, []);
  const parsed = parsePlacementEdits(checked.edits, input);
  assert.equal(parsed.unplaced, 0);
  assert.deepEqual(parsed.edits.map(({ start, criterion, kind }) => [start, criterion, kind]),
    [[0, "achievement", "context"], [24, "achievement", "context"]]);
  const wrongCase = structuredClone(review);
  wrongCase.passages[1].edits[0].original = "by the way";
  assert(parseWritingProofread(wrongCase, input).problems.some((problem) => problem.includes("исходному")));
  const omitted = { ...review, passages: review.passages.slice(0, -1) };
  assert(parseWritingProofread(omitted, input).problems.some((problem) => problem.includes("Не подтверждена вычитка")));
  const single = inputFor(id, "By the way, there is another issue. Other information follows.");
  const singleReview = { ...review, passages: answerPassages(single.answers).flat().map(({ id, text }) => ({
    source: id, edits: text.startsWith(finding.original) ? [{ ...finding, occurrence: 2 }] : [],
  })) };
  const exact = parseWritingProofread(singleReview, single);
  assert.deepEqual(exact.problems, []);
  assert.equal(parsePlacementEdits(exact.edits, single).edits[0].start, 0);
  const wrongPassage = structuredClone(singleReview);
  wrongPassage.passages[1].edits = wrongPassage.passages[0].edits.splice(0, 1);
  assert(parseWritingProofread(wrongPassage, single).problems.some((problem) => problem.includes("исходному")));
  const abbreviated = structuredClone(singleReview);
  abbreviated.passages[0].edits[0].original = "By the way...";
  assert(parseWritingProofread(abbreviated, single).problems.some((problem) => problem.includes("исходному")));
  const repeated = inputFor(id, "Make a research and then make a research and make a research.");
  const repeatedReview = { ...review, passages: [{ source: name, edits: [{
    ...finding, original: "make a research", occurrence: 2, corrected: "conduct research", category: "collocation", kind: "error",
  }] }] };
  const anchored = parsePlacementEdits(parseWritingProofread(repeatedReview, repeated).edits, repeated);
  assert.equal(anchored.edits[0].start, repeated.answers[0].lastIndexOf("make a research"));
  assert.equal(anchored.edits[0].criterion, "language");

  const attempts: WritingAttempt[] = [];
  const result = await evaluateWritingPilot(input, id, {
    assess: async () => draft,
    proofread: async (request) => {
      const outgoing = JSON.parse(SPECS.plwritingproofread.user(request)[0].text);
      assert.equal(outgoing.pilot.stage, "proofread");
      assert(!("draft" in outgoing));
      assert.deepEqual(writingProofreadSchema(request).required, ["coverage", "marks", "basis", "passages"]);
      if (attempts.length === 1) assert.equal(outgoing.pilot.retry, undefined);
      else assert.match(outgoing.pilot.retry, new RegExp(passages.at(-1)!.id));
      return parseWritingProofread(attempts.length === 1 ? omitted : review, request);
    },
    resolve: async (request) => {
      assert.deepEqual(request.repair.requirements, []);
      assert.deepEqual(request.repair.criteria, []);
      assert.deepEqual(writingRepairSchema(request).required, ["edits"]);
      return parseWritingRepair({
        edits: {
          E1: { decision: "keep", category: "register", kind: "context", reason: "Разговорный переход." },
          E2: { decision: "drop", category: "register", kind: "context", reason: "Здесь замечание не обосновано." },
        },
      }, request);
    },
  }, (attempt) => attempts.push(attempt));
  assert.deepEqual(attempts.map(({ stage, attempt }) => [stage, attempt]), [["assess", 1], ["proofread", 1], ["proofread", 2], ["resolve", 1]]);
  assert.deepEqual(result.problems, []);
  assert.equal(result.checked.edits.length, 1);
  assert.equal(result.checked.writingEvidence?.editReview?.E2.decision, "drop");
  const feedback = formatProductionFeedback(input, result.checked);
  assert.match(feedback.score.why.content, /^Основание балла\..*Предложенный текст/s);
  assert.match(feedback.teacherNote, /Разбор для преподавателя/);
  assert.match(feedback.score.why.achievement, /Замечание по контексту/);
  assert(!feedback.score.why.achievement.includes("Разбор для преподавателя"));
  assert.equal(writingOutputSchema(pilot)?.required.includes("edits"), false);

  const noEdits = await evaluateWritingPilot(input, id, {
    assess: async () => draft, proofread: async () => ({ ...checked, edits: [] }),
    resolve: async () => { assert.fail("An assessment and proofread that agree require no reconciliation."); },
  });
  assert.deepEqual(noEdits.problems, []);
  await assert.rejects(evaluateWritingPilot(input, id, {
    assess: async () => draft, proofread: async () => checked,
    resolve: async (request) => parseWritingRepair({ edits: {} }, request),
  }), /response malformed/);

  const disputed = await evaluateWritingPilot(input, id, {
    assess: async () => draft,
    proofread: async () => ({ ...checked, marks: { ...checked.marks, content: 4 }, coverage: { ...checked.coverage, P2R2: "partial" },
      basis: { ...checked.basis, P2R2: { reason: "Вторая оценка нашла часть обоснования.", sources: [name] } },
      edits: checked.edits.map((edit) => ({ ...edit, category: "collocation", kind: "suggestion", criterion: "language" })) }),
    resolve: async (request) => {
      assert.deepEqual(request.repair.requirements, ["P2R2"]);
      assert.deepEqual(request.repair.criteria, ["content"]);
      const outgoing = JSON.parse(SPECS.plwritingresolve.user(request)[0].text);
      assert.equal(outgoing.repair.requirements.P2R2.independent.reason, "Вторая оценка нашла часть обоснования.");
      assert.deepEqual(writingRepairSchema(request).required, ["requirements", "criteria", "writingEvidence", "edits", "studentSummary"]);
      return parseWritingRepair({
        requirements: { P2R2: { status: "partial", reason: "Часть причин пояснена.", sources: [name], example: "Better lighting would make the path safer." } },
        criteria: { content: { ...raw.criteria.content, mark: 4 }, achievement: { ...raw.criteria.achievement, mark: 0 } },
        writingEvidence: { criteria: { content: raw.writingEvidence.criteria.content } },
        edits: Object.fromEntries(Object.keys(request.repair.edits).map((id) => [id, {
          decision: "keep", category: "register", kind: "context", reason: "Разговорный переход.",
        }])),
        studentSummary: "Уточните причины мер.",
      }, request);
    },
  });
  assert.deepEqual(disputed.problems, []);
  assert.equal(disputed.checked.criteria.content.mark, 4);
  assert.equal(disputed.checked.criteria.achievement.mark, 3);
  assert.deepEqual(disputed.checked.edits, checked.edits);
  assert.equal(disputed.independent.edits[0].category, "collocation");
  assert.equal(disputed.independent.edits[0].kind, "suggestion");
  assert.equal(parsePlacementEdits(disputed.checked.edits, input).edits[0].category, "register");
  assert.equal(disputed.checked.writingRequirements!.P2R2.status, "partial");
  assert.deepEqual(disputed.disagreements.map(({ id }) => id), ["P2R2", "content"]);
  assert.deepEqual(disputed.disagreements[0].assessment.quotes, []);
  assert.deepEqual(disputed.disagreements[0].proofread.quotes, [passages[0].text]);
  assert.equal(disputed.disagreements[0].resolved.value, "partial");
  assert.equal(disputed.disagreements[1].assessment.value, 3);
  assert.equal(disputed.disagreements[1].proofread.value, 4);
  assert.deepEqual(compareProductionReview(input, disputed.initial, disputed.checked, disputed.disagreements).writingDisagreements,
    disputed.disagreements);
  const invalidBasis = { ...review, basis: { ...review.basis, content: { reason: "Неизвестная ссылка.", sources: ["A1S999"] } } };
  assert.throws(() => SPECS.plwritingproofread.parse(JSON.stringify(invalidBasis), pilot), /basis.content/);
  assert.throws(() => SPECS.plwriting.parse(JSON.stringify({
    ...raw, criteria: { ...raw.criteria, content: { ...raw.criteria.content, mark: 6 } },
  }), pilot), /criteria.content/);
  const invalidFirst = structuredClone(draft);
  invalidFirst.criteria.content.recommendations = [];
  invalidFirst.criteria.content.needsExample = true;
  const retried = await evaluateWritingPilot(input, id, {
    assess: async (request) => {
      if (request.pilot?.retry) {
        assert.match(request.pilot.retry, /английский пример/);
        return draft;
      }
      return invalidFirst;
    },
    proofread: async () => ({ ...checked, edits: [] }),
    resolve: async () => { assert.fail("No questions remain after technical retry."); },
  });
  assert.deepEqual(retried.problems, []);
  let calls = 0;
  const never = async () => { assert.fail("Do not continue after an assessment error"); };
  await assert.rejects(evaluateWritingPilot(input, id, {
    assess: async () => { calls++; throw new Error("Pilot Writing response malformed"); }, proofread: never, resolve: never,
  }));
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(evaluateWritingPilot(input, id, {
    assess: async () => { calls++; throw new Error("AI HTTP 401"); }, proofread: never, resolve: never,
  }));
  assert.equal(calls, 1);
  console.log("PASS Adult Writing pilot: task requirements, focused reconciliation, whole-text proofread, exact repeated spans, bounded retry.");
}


const casualBody = "Sorry, I can't meet for coffee today because I have to work. I'm free on Sunday afternoon. Can we meet at the café at two?";
const opinionEssay = [
  "I believe children should help with housework without being paid. Doing a fair share is part of living in a family.",
  "Regular chores teach responsibility. For example, a child who feeds the family dog each morning learns that another living thing depends on them. This routine is more meaningful than a lesson about responsibility at school.",
  "Helping at home also prepares children to live independently. When a teenager helps to plan a meal and wash the dishes, they learn how much time it takes to cook and clean. They can use these skills when they move out.",
  "Families should agree on tasks that match each child's age and schedule. That is how everyday chores can teach skills and responsibility.",
].join("\n\n");
const gapYearEssay = [
  "I believe that taking a year off can be a valuable experience before university or a career. It gives young people time to choose a direction and become more independent.",
  "For example, working in a hospital might help someone decide whether they want to study nursing. They can learn what the job involves and make a more informed decision before committing to a degree.",
  "Travelling can also help people learn to manage money. A student who plans a trip must work out what they can afford and make their own decisions about transport and accommodation.",
  "For these reasons, I would encourage students to plan a year of work or travel around a clear goal. The experience can prepare them for their next step.",
].join("\n\n");
const staffReport = [
  "Employees identified four main sources of stress. The number of meetings makes it difficult to finish important tasks. Priorities often change without notice, leaving staff unsure which work to do first. Late emails make it harder to switch off, and the shared office offers little space for confidential calls or uninterrupted work.",
  "I recommend replacing routine meetings with a short weekly update and asking each team lead to share the three most important tasks for the week. Staff should schedule non-urgent emails to arrive during working hours. One small meeting room could also be reserved for quiet work when it is available.",
  "A one-month trial would give the team time to test these measures. At the end of the trial, a brief staff survey could identify which measures reduced stress and what still needs attention.",
];
const councilProposal = [
  "The benches in North Park are clustered beside the main entrance. The paths are also poorly lit after sunset, and the nearest crossing to the shopping street is difficult to see from the park.",
  "I recommend adding benches along the central path so that visitors can rest during a longer walk. Low-level lights would make the route home safer while limiting glare. A sign at the exit would direct visitors to the existing crossing.",
  "Older residents would have regular places to rest, while commuters could use the park comfortably after dark. By directing park visitors towards the shops, the sign could also bring more customers to nearby businesses.",
  "Lighting should be the first priority. The council could then trial the new sign and ask residents which sections of the central path most need a bench.",
];
const withHeadings = (paragraphs: string[], headings: string[]) =>
  paragraphs.map((paragraph, index) => `${headings[index]}\n${paragraph}`).join("\n\n");
const pairedCases: { first: Fixture; second: Fixture; equalMarks?: string[] }[] = [
  {
    first: { id: "W-A1-01", variant: "without-greeting", answer: casualBody, expect: "No greeting is required.",
      requirements: { P1R1: "full", P2R1: "full", P3R1: "full" } },
    second: { id: "W-A1-01", variant: "with-greeting", answer: `Hi Sam!\n${casualBody}\nSee you, Alex.`, expect: "The greeting is optional.",
      requirements: { P1R1: "full", P2R1: "full", P3R1: "full" } },
    equalMarks: ["content", "achievement"],
  },
  {
    first: { id: "W-B2-02", variant: "own-opinion", answer: opinionEssay, expect: "The task asks for a supported opinion.",
      requirements: { P1R1: "full", P2R1: "full", P2R2: "full", P3R1: "full" } },
    second: { id: "W-B2-03", variant: "second-side-missing", answer: gapYearEssay, expect: "The required opposing view is missing.",
      requirements: { P1R1: "full", P2R1: "missing", P3R1: "full" } },
  },
  {
    first: { id: "W-C1-01", variant: "without-headings", answer: staffReport.join("\n\n"), expect: "Required headings are absent.",
      requirements: { P1R1: "full", P2R1: "full", P3R1: "full", P3R2: "missing" } },
    second: { id: "W-C1-01", variant: "with-headings", answer: withHeadings(staffReport, ["Main findings", "Recommendations", "Trial period"]),
      expect: "The report has the required headings.", requirements: { P1R1: "full", P2R1: "full", P3R1: "full", P3R2: "full" } },
    equalMarks: ["content"],
  },
  {
    first: { id: "W-C1-02", variant: "without-headings", answer: councilProposal.join("\n\n"), expect: "Clear paragraphs fulfil this proposal task.",
      requirements: { P1R1: "full", P2R1: "full", P2R2: "full", P3R1: "full", P3R2: "full" } },
    second: { id: "W-C1-02", variant: "with-headings", answer: withHeadings(councilProposal, ["Current conditions", "Proposed changes", "Benefits", "Priority"]),
      expect: "Headings are optional.", requirements: { P1R1: "full", P2R1: "full", P2R2: "full", P3R1: "full", P3R2: "full" } },
    equalMarks: ["content", "organisation"],
  },
];

function fixtureRegressions(fixture: Fixture, draft: ProductionDraft, input: WritingFeedbackInput) {
  const regressions: string[] = [];
  const edits = parsePlacementEdits(draft.edits, input).edits.filter(({ kind }) => kind !== "suggestion");
  if (fixture.proposalProofread) {
    const register = (edit: typeof edits[number]) => edit.criterion === "achievement" && edit.category === "register" &&
      /by the way/i.test(edit.original) && /^(?:additionally|in addition|furthermore|moreover|another|a further)\b/i.test(edit.corrected);
    const agreement = (edit: typeof edits[number]) => edit.category === "grammar" && /\bmake\b/i.test(edit.original) &&
      /\bmakes\b/i.test(edit.corrected) && fixture.answer[edit.start - 1] === " " && edit.start < fixture.answer.indexOf("I suggest");
    if (!edits.some(register) || !edits.some(agreement)) regressions.push("Missing correct register or agreement finding.");
    if (edits.some((edit) => !register(edit) && !agreement(edit))) regressions.push("False local correction in the proposal.");
  } else if (edits.length) {
    regressions.push("False local correction in a text with acceptable English.");
  }
  for (const [id, status] of Object.entries(fixture.requirements ?? {})) {
    if (draft.writingRequirements?.[id]?.status !== status) regressions.push(`Requirement ${id} should be ${status}.`);
  }
  return regressions;
}

function pairRegressions(equalMarks: string[], first?: ProductionDraft, second?: ProductionDraft) {
  if (!first || !second) return [];
  return equalMarks.filter((id) => first.criteria[id]?.mark !== second.criteria[id]?.mark)
    .map((id) => `Optional formatting changed ${id}: ${first.criteria[id]?.mark} / ${second.criteria[id]?.mark}.`);
}

function checkPairBench() {
  const sample = (fixture: Fixture): ProductionDraft => ({
    coverage: [], edits: [], studentSummary: "",
    criteria: Object.fromEntries(inputFor(fixture.id, fixture.answer).criteria.map(({ id }) => [id, {
      mark: 5, teacher: "", student: "", strengths: [], growth: [], recommendations: [], needsExample: false,
    }])),
    writingRequirements: Object.fromEntries(Object.entries(fixture.requirements!).map(([id, status]) => [id, {
      status, reason: "", sources: [], example: "",
    }])),
  });
  for (const { first, second, equalMarks = [] } of pairedCases) {
    const a = sample(first), b = sample(second);
    for (const [fixture, draft] of [[first, a], [second, b]] as const) {
      const input = inputFor(fixture.id, fixture.answer);
      assert.deepEqual(Object.keys(fixture.requirements!), writingRequirements(input.points).map(({ id }) => id), fixture.id);
      assert.deepEqual(fixtureRegressions(fixture, draft, input), []);
    }
    assert.deepEqual(pairRegressions(equalMarks, a, b), []);
    for (const id of equalMarks) {
      b.criteria[id].mark--;
      assert(pairRegressions(equalMarks, a, b).some((problem) => problem.includes(id)));
      b.criteria[id].mark++;
    }
    const missing = Object.entries(second.requirements!).find(([, status]) => status === "missing")?.[0];
    if (missing) {
      b.writingRequirements![missing].status = "full";
      assert(fixtureRegressions(second, b, inputFor(second.id, second.answer)).some((problem) => problem.includes(missing)));
    }
  }
  console.log("PASS Adult Writing benchmark fixtures: four paired controls across A1, B2 and C1.");
}

async function main() {
  await localChecks();
  checkPairBench();
  if (process.env.PLACEMENT_WRITING_EVAL !== "1") return;
  if (provider() === "mock") throw new Error("A configured live assessment provider is required.");
  const suite = process.env.PLACEMENT_WRITING_EVAL_SUITE ?? "core";
  if (suite !== "core" && suite !== "calibration" && suite !== "pairs") throw new Error("Unknown Writing evaluation suite.");
  let incompleteCases = 0;
  const check = async (fixture: Fixture, repetition: number) => {
    const input = inputFor(fixture.id, fixture.answer);
    type Stage = "baseline-assess" | "baseline-review" | WritingAttempt["stage"];
    const usage: { stage: Stage; model: string; tokensIn: number; tokensOut: number }[] = [];
    const attempts: WritingAttempt[] = [];
    const talk = async (stage: Stage, request: ChatReq) => {
      const { model, tokensIn, tokensOut, text } = await chat(request);
      usage.push({ stage, model, tokensIn, tokensOut });
      return text;
    };
    const observe = async <T,>(evaluate: () => Promise<T>) => {
      try { return { result: await evaluate() }; }
      catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
    };
    const call = async <I, O>(stage: Stage, spec: {
      system: (input: I) => string; user: (input: I) => ChatReq["messages"]; parse: (text: string, input: I) => O;
      strong?: boolean; json?: boolean; maxTokens?: number; temperature?: number; outputSchema?: (input: I) => object | undefined;
    }, request: I) => spec.parse(await talk(stage, {
      system: spec.system(request), messages: spec.user(request), strong: spec.strong, json: spec.json,
      maxTokens: spec.maxTokens, temperature: spec.temperature, outputSchema: spec.outputSchema?.(request),
    }), request);
    const baseline = suite === "pairs" ? undefined : await observe(async () => call("baseline-review", SPECS.plwritingreview,
      { ...input, draft: await call("baseline-assess", SPECS.plwriting, input) }));
    const pilot = await observe(() => evaluateWritingPilot(input, fixture.id, {
      assess: (request) => call("assess", SPECS.plwriting, request),
      proofread: (request) => call("proofread", SPECS.plwritingproofread, request),
      resolve: (request) => call("resolve", SPECS.plwritingresolve, request),
    }, (attempt) => attempts.push(attempt)));
    const draft = pilot.result?.checked;
    const regressions = draft ? fixtureRegressions(fixture, draft, input) : [];
    return { task: fixture.id, variant: fixture.variant, repetition, method: WRITING_PILOT_VERSION, expectation: fixture.expect,
      provider: provider(), usage, attempts, baseline, pilot, regressions };
  };
  const report = (row: Awaited<ReturnType<typeof check>>) => {
    if (!row.pilot.result || row.pilot.result.problems.length || row.regressions.length) incompleteCases++;
    console.log(JSON.stringify(row));
  };
  if (suite === "pairs") {
    for (const { first, second, equalMarks = [] } of pairedCases) {
      const rows = await Promise.all([check(first, 1), check(second, 1)]);
      const [a, b] = rows.map(({ pilot }) => pilot.result?.problems.length ? undefined : pilot.result?.checked);
      const problems = pairRegressions(equalMarks, a, b);
      rows.forEach((row) => {
        row.regressions.push(...problems);
        report(row);
      });
    }
  } else {
    const fixtures = suite === "calibration" ? calibrationCases : cases;
    const checkBoth = async (fixture: Fixture) => {
      for (let repetition = 1; repetition <= 2; repetition++) report(await check(fixture, repetition));
    };
    for (let i = 0; i < fixtures.length; i += 2) await Promise.all(fixtures.slice(i, i + 2).map(checkBoth));
  }
  if (incompleteCases) process.exitCode = 1;
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
