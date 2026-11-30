import assert from "node:assert/strict";
import bank from "../content/placement/14_writing_speaking.json";
import { SPECS } from "../src/lib/ai/tasks";
import { writingOutputSchema, writingProofreadSchema, writingRepairSchema } from "../src/lib/placement/writing-output-schema";
import { chat, provider, type ChatReq } from "../src/lib/ai/providers";
import { answerPassages, parsePlacementEdits } from "../src/lib/placement/ai-feedback";
import { formatProductionFeedback, type WritingFeedbackInput } from "../src/lib/placement/production-feedback";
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

const cases = [
  { id: "W-C1-02", answer: "The park is currently covered in rubbish. The amount of litter make the paths difficult to use. I suggest adding bins next to the entrances because they would give visitors somewhere to put their waste. By the way, new lighting would make the paths safer for people walking home after dark. Shops nearby might also gain customers if more residents visit the park.", expect: "Agreement and formal register corrections; mark benefits by group; no requirement for headings." },
  { id: "W-A1-01", answer: "Hi Sam! Sorry, I can't meet on Saturday because I have to work. By the way, I'm free on Sunday after lunch. Can we meet at the café then?", expect: "Informal register works; no invented structure requirements." },
  { id: "W-C1-01", answer: "The current arrangements cause delays and create confusion for the team. Based on the figures provided, I recommend reviewing the timetable and assigning one contact for enquiries. A trial period would help to establish whether these measures work.", expect: "Address the requested headings separately from substantive omissions." },
  { id: "W-B2-02", answer: "Children should help at home without payment. Regular chores teach responsibility: preparing a meal together, for instance, means everyone has a role. For that reason, I think families should agree on a fair set of duties.", expect: "Recognise the position and ending; no automatic penalty for the lack of a counterargument." },
];

const calibrationCases = [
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
      assert.deepEqual(writingProofreadSchema(request).required, ["coverage", "marks", "passages"]);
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
      edits: checked.edits.map((edit) => ({ ...edit, category: "collocation", kind: "suggestion", criterion: "language" })) }),
    resolve: async (request) => {
      assert.deepEqual(request.repair.requirements, ["P2R2"]);
      assert.deepEqual(request.repair.criteria, ["content"]);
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

async function main() {
  await localChecks();
  if (process.env.PLACEMENT_WRITING_EVAL !== "1") return;
  if (provider() === "mock") throw new Error("A configured live assessment provider is required.");
  const suite = process.env.PLACEMENT_WRITING_EVAL_SUITE ?? "core";
  if (suite !== "core" && suite !== "calibration") throw new Error("Unknown Writing evaluation suite.");
  const fixtures = suite === "calibration" ? calibrationCases : cases;
  let incompleteCases = 0;
  const check = async (fixture: (typeof cases)[number] & { requirements?: Record<string, string> }) => {
    const input = inputFor(fixture.id, fixture.answer);
    for (let repetition = 1; repetition <= 2; repetition++) {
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
      const baseline = await observe(async () => call("baseline-review", SPECS.plwritingreview,
        { ...input, draft: await call("baseline-assess", SPECS.plwriting, input) }));
      const pilot = await observe(() => evaluateWritingPilot(input, fixture.id, {
        assess: (request) => call("assess", SPECS.plwriting, request),
        proofread: (request) => call("proofread", SPECS.plwritingproofread, request),
        resolve: (request) => call("resolve", SPECS.plwritingresolve, request),
      }, (attempt) => attempts.push(attempt)));
      const draft = pilot.result?.checked;
      const regressions: string[] = [];
      if (draft) {
        const edits = parsePlacementEdits(draft.edits, input).edits.filter(({ kind }) => kind !== "suggestion");
        const register = (edit: typeof edits[number]) => edit.criterion === "achievement" && edit.category === "register" &&
          /by the way/i.test(edit.original) && /^(?:additionally|in addition|furthermore|moreover|another|a further)\b/i.test(edit.corrected);
        const agreement = (edit: typeof edits[number]) => edit.category === "grammar" && /\bmake\b/i.test(edit.original) &&
          /\bmakes\b/i.test(edit.corrected) && fixture.answer[edit.start - 1] === " " && edit.start < fixture.answer.indexOf("I suggest");
        if (fixture.id === "W-C1-02") {
          if (!edits.some(register) || !edits.some(agreement)) regressions.push("Missing correct register or agreement finding.");
          if (edits.some((edit) => !register(edit) && !agreement(edit))) regressions.push("False local correction in the proposal.");
          for (const id of ["P2R1", "P2R2", "P3R1", "P3R2"]) {
            if (draft.writingRequirements?.[id]?.status !== "full") regressions.push(`Proposal requirement ${id} should be fulfilled.`);
          }
        } else if (edits.length) {
          regressions.push("False local correction in a text with acceptable English.");
        }
        for (const [id, status] of Object.entries(fixture.requirements ?? {})) {
          if (draft.writingRequirements?.[id]?.status !== status) regressions.push(`Requirement ${id} should be ${status}.`);
        }
        if (fixture.id === "W-C1-01" && draft.writingRequirements?.P3R2?.status !== "missing") {
          regressions.push("The report has no requested headings.");
        }
        if (fixture.id === "W-B2-02" && draft.writingRequirements?.P3R1?.status !== "full") {
          regressions.push("The essay provides a functional conclusion.");
        }
      }
      if (!pilot.result || pilot.result.problems.length || regressions.length) incompleteCases++;
      console.log(JSON.stringify({ task: fixture.id, repetition, method: WRITING_PILOT_VERSION, expectation: fixture.expect,
        provider: provider(), usage, attempts, baseline, pilot, regressions }));
    }
  };
  for (let i = 0; i < fixtures.length; i += 2) await Promise.all(fixtures.slice(i, i + 2).map(check));
  if (incompleteCases) process.exitCode = 1;
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
