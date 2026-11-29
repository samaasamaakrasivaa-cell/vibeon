import assert from "node:assert/strict";
import bank from "../content/placement/14_writing_speaking.json";
import { SPECS } from "../src/lib/ai/tasks";
import { writingOutputSchema } from "../src/lib/placement/writing-output-schema";
import { chat, provider } from "../src/lib/ai/providers";
import { answerPassages, parsePlacementEdits } from "../src/lib/placement/ai-feedback";
import { parseProductionDraft, type ProductionDraft, type WritingFeedbackInput } from "../src/lib/placement/production-feedback";
import { describe5, RUB_V2 } from "../src/lib/placement/rubric";
import { evaluateWritingPilot, writingEvidenceProblems, writingGenreGuidance, writingPilotMode } from "../src/lib/placement/writing-pilot";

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

async function main() {
  assert.equal(writingPilotMode("id", false, "a,id", "on"), "pilot");
  assert.equal(writingPilotMode("id", false, "id", "paused"), "manual");
  assert.equal(writingPilotMode("id", true, "id", "on"), "legacy");
  assert.equal(writingPilotMode("id", false, "another", "on"), "legacy");
  assert.equal(bank.filter((item) => item.type === "writing").length, 30);
  for (const item of bank.filter((row) => row.type === "writing")) {
    assert.notEqual(writingGenreGuidance(item.id), writingGenreGuidance("unknown"), item.id);
  }
  const { id, answer } = cases[0];
  const input = inputFor(id, answer);
  const passages = answerPassages(input.answers).flat();
  const draft: ProductionDraft = {
    coverage: input.points.map(() => ({ status: "partial", reason: "Нужны подробности." })),
    criteria: Object.fromEntries(input.criteria.map(({ id }) => [id, { mark: 3, teacher: "Диагноз", student: "Комментарий",
      needsExample: false, strengths: [], growth: [], recommendations: [{ problem: "Тон", action: "Уточни меру.", example: "A further priority is public safety." }] }])),
    language: { grammar: { accuracy: "Точность", range: "Диапазон", examples: [] }, vocabulary: { accuracy: "Точность", range: "Диапазон", examples: [] } },
    studentSummary: "Итог.",
    edits: [{ part: 1, original: "By the way", corrected: "A further priority", criterion: "achievement", category: "register", explanation: "Разговорный переход.", kind: "context" }],
    writingEvidence: {
      reviewed: passages.map(({ id }) => id), coverage: input.points.map(() => [passages[0].id]),
      criteria: Object.fromEntries(input.criteria.map(({ id }) => [id, { sources: [passages[0].id], quotes: [passages[0].text], reason: "Вывод и наблюдаемый эффект." }])),
    },
  };
  assert.deepEqual(writingEvidenceProblems(draft, input), []);
  const generated = structuredClone(draft);
  generated.writingEvidence!.criteria.achievement = {
    sources: [passages[0].id, passages[1].id], quotes: ["Invented by model."], reason: "Два исходных фрагмента.",
  };
  generated.criteria.achievement.strengths = [{ source: passages[0].id, quote: "Invented.", comment: "Удачная фраза." }];
  const response = parseProductionDraft(generated, { ...input, pilot: { taskId: id, stage: "first" } });
  assert.deepEqual(response.writingEvidence?.criteria.achievement.quotes, [passages[0].text, passages[1].text]);
  assert.equal(response.criteria.achievement.strengths[0].quote, passages[0].text);
  generated.writingEvidence!.criteria.language.sources = ["A9S9"];
  assert(writingEvidenceProblems(parseProductionDraft(generated, { ...input, pilot: { taskId: id, stage: "first" } }), input)
    .some((problem) => problem.includes("Лексика и грамматика")));
  const resolvePilot = { taskId: id, stage: "resolve" as const, disputes: ["Первый", "Второй"] };
  const resolved = parseProductionDraft({ ...draft, writingEvidence: { ...draft.writingEvidence, resolution: { D2: "Второй", D1: "Первый" } } },
    { ...input, pilot: resolvePilot });
  assert.deepEqual(resolved.writingEvidence?.resolution, ["Первый", "Второй"]);
  let calls = 0;
  const retried = await evaluateWritingPilot(input, id, async () => {
    if (++calls === 1) throw new Error("Pilot Writing response malformed");
    return draft;
  });
  assert.equal(calls, 3);
  assert.deepEqual(retried.problems, []);
  calls = 0;
  await assert.rejects(evaluateWritingPilot(input, id, async () => { calls++; throw new Error("Pilot Writing response malformed"); }));
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(evaluateWritingPilot(input, id, async () => { calls++; throw new Error("AI HTTP 401"); }));
  assert.equal(calls, 1);

  assert(writingEvidenceProblems({ ...draft, writingEvidence: undefined }, input).length);
  const generic = structuredClone(draft);
  generic.criteria.achievement.recommendations[0].example = "For example.";
  assert(writingEvidenceProblems(generic, input).some((problem) => problem.includes("английский пример")));
  const stages: string[] = [];
  const recovered = await evaluateWritingPilot(input, id, async (pilot, initial) => {
    stages.push(pilot.stage);
    if (pilot.stage === "first") return draft;
    if (pilot.stage === "independent") {
      const outgoing = JSON.parse(SPECS.plwritingreview.user({ ...input, pilot, draft: initial! })[0].text);
      assert.equal(writingOutputSchema({ ...input, pilot })?.required.includes("writingEvidence"), true);
      assert(!("draft" in outgoing) && !("candidates" in outgoing.pilot));
      return { ...draft, edits: [] };
    }
    assert.equal(pilot.disputes?.length, 1);
    return { ...draft, writingEvidence: { ...draft.writingEvidence!, resolution: ["Переход разговорный для местной администрации."] } };
  });
  assert.deepEqual(stages, ["first", "independent", "resolve"]);
  assert.deepEqual(recovered.problems, []);
  const incomplete = await evaluateWritingPilot(input, id, async () => generic);
  assert(incomplete.problems.length);
  console.log("PASS Adult Writing pilot: 30 genre entries, evidence validation, independent review, bounded resolution and manual switch.");

  if (process.env.PLACEMENT_WRITING_EVAL !== "1") return;
  if (provider() === "mock") throw new Error("A configured live assessment provider is required.");
  let incompleteCases = 0;
  const check = async (fixture: (typeof cases)[number]) => {
    const input = inputFor(fixture.id, fixture.answer);
    for (let repetition = 1; repetition <= 2; repetition++) {
      const models: string[] = [];
      const talk = async (request: Parameters<typeof chat>[0]) => {
        const output = await chat(request);
        models.push(output.model);
        return output.text;
      };
      const primary = SPECS.plwriting, review = SPECS.plwritingreview;
      const observe = async <T,>(evaluate: () => Promise<T>) => {
        try { return { result: await evaluate() }; }
        catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
      };
      const initial = async (data: WritingFeedbackInput) => primary.parse(await talk({
        system: primary.system(data), messages: primary.user(data), strong: primary.strong, json: primary.json,
        maxTokens: primary.maxTokens, temperature: primary.temperature, outputSchema: writingOutputSchema(data),
      }), data);
      const independent = async (data: WritingFeedbackInput & { draft: ProductionDraft }) => review.parse(await talk({
        system: review.system(data), messages: review.user(data), strong: review.strong, json: review.json,
        maxTokens: review.maxTokens, temperature: review.temperature, outputSchema: writingOutputSchema(data),
      }), data);
      const baseline = await observe(async () => independent({ ...input, draft: await initial(input) }));
      const pilot = await observe(() => evaluateWritingPilot(input, fixture.id, (pilot, first) => first
        ? independent({ ...input, pilot, draft: first }) : initial({ ...input, pilot })));
      const edits = pilot.result ? parsePlacementEdits(pilot.result.checked.edits, input).edits : [];
      const register = edits.some((edit) => edit.category === "register" && /by the way/i.test(edit.original));
      const agreement = edits.some((edit) => edit.category === "grammar" && /amount|make/i.test(edit.original) &&
        /makes/i.test(edit.corrected));
      const regressions: string[] = [];
      if (pilot.result && !pilot.result.problems.length && fixture.id === "W-C1-02" && (!register || !agreement)) {
        regressions.push("Missing register or agreement finding in the proposal.");
      }
      if (pilot.result && fixture.id === "W-A1-01" && register) regressions.push("False register finding in a message to a friend.");
      if (!pilot.result || pilot.result.problems.length || regressions.length) incompleteCases++;
      console.log(JSON.stringify({ task: fixture.id, repetition, expectation: fixture.expect, models, baseline, pilot, regressions }));
    }
  };
  for (let i = 0; i < cases.length; i += 2) await Promise.all(cases.slice(i, i + 2).map(check));
  if (incompleteCases) process.exitCode = 1;
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
