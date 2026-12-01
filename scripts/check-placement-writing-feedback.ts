import assert from "node:assert/strict";
import { formatProductionFeedback, parseProductionDraft, writingInput, skillTeacherText, type WritingFeedbackInput } from "../src/lib/placement/production-feedback";
import { missingTeacherExample, parsePlacementEdits } from "../src/lib/placement/ai-feedback";
import { describe5, RUB_V2 } from "../src/lib/placement/rubric";

const input: WritingFeedbackInput = {
  kind: "writing", lang: "en", level: "A1", below: "", task: "Message to Sam.",
  points: ["apologise", "give a reason", "offer another time"],
  answers: ["Sorry, Sam. I has a doctor’s appointment."],
  criteria: RUB_V2.writing.map(({ id, name_ru, en }) => ({ id, name: name_ru, en, level: "A1", below: "" })),
};

const strengths = [{ source: "a1s2", quote: "a doctor's appointment", comment: "Gives a clear reason." }];
const raw = {
  coverage: [
    { status: "full", reason: "The writer apologises." },
    { status: "full", reason: "The appointment explains why." },
    { status: "missing", reason: "Sam still needs a new date or time." },
  ],
  criteria: Object.fromEntries(input.criteria.map(({ id }) => [id, {
    mark: id === "content" ? 4 : 5,
    teacher: "Private diagnosis: prioritise the missing rescheduling information.",
    student: "You gave a clear reason and apologised. Say when you are free next.",
    strengths: [...strengths, { ...strengths[0], quote: "Fabricated text" }],
    growth: [],
  }])),
  studentSummary: "Your reason is clear. Add a day when you can meet.",
  edits: [{ part: 1, original: "I has", corrected: "I have", criterion: "language", explanation: "Use have after I." }],
};
const draft = parseProductionDraft(raw, input);
const { score, teacherNote } = formatProductionFeedback(input, draft);
assert.deepEqual(writingInput(input).points, input.points);
assert.equal(score.scores.content, 4);
const contentWhy = score.why.content;
const commentAt = contentWhy.indexOf("Gives a clear reason.");
const quoteAt = contentWhy.indexOf("«a doctor’s appointment»");
const taskAt = contentWhy.indexOf("Task requirements: 2 covered, 0 partly covered, 1 missing.");
const findingAt = contentWhy.indexOf("You gave a clear reason");
assert.ok(commentAt >= 0 && commentAt < quoteAt && quoteAt < taskAt && findingAt > taskAt);
assert.match(contentWhy, /Gives a clear reason\.\n«a doctor’s appointment»/);
assert.doesNotMatch(JSON.stringify(score), /Private diagnosis|Fabricated text/);
assert.match(teacherNote, /Content · 4\/5[\s\S]+offer another time — missing[\s\S]+Private diagnosis/);
assert.equal(score.edits?.[0]?.original, "I has");
assert.equal(score.edits?.[0]?.corrected, "I have");
assert.throws(() => parseProductionDraft({ ...raw, coverage: raw.coverage.slice(0, 2) }, input));
assert.throws(() => parseProductionDraft({ ...raw, criteria: { ...raw.criteria, content: { ...raw.criteria.content, student: "" } } }, input));
assert.throws(() => parseProductionDraft({ ...raw, criteria: { ...raw.criteria, content: { ...raw.criteria.content, mark: 6 } } }, input));
assert.equal(skillTeacherText({ old: { text: "Private earlier note." } }, "new"), "");
assert.match(describe5(RUB_V2.writing.find((c) => c.id === "language")!, "A1", 5), /передать ключевую информацию/);
console.log("Placement Writing: ordered coverage, separate audiences, verified examples, edits and A1 scoring anchor passed.");

assert.throws(() => parseProductionDraft(raw, input, true), /Missing concrete next step/);
const complete = { ...raw, criteria: Object.fromEntries(Object.entries(raw.criteria).map(([id, value]) => [id, {
  ...value, recommendations: [{ problem: "Ученик не предложил новое время.", action: "Добавьте день встречи.", example: "Could we meet on Friday instead?" }],
}])) };
assert.match(formatProductionFeedback(input, parseProductionDraft(complete, input, true)).score.why.content, /How to work towards 5\/5[\s\S]*Could we meet on Friday instead/);

const incomplete = formatProductionFeedback(input, parseProductionDraft({
  ...complete,
  criteria: { ...complete.criteria, content: { ...complete.criteria.content, recommendations: [] } },
}, input));
assert.equal(incomplete.score.needsExamples, undefined);
assert.equal(incomplete.score.scores.content, 4);
assert.equal(incomplete.score.edits?.[0]?.corrected, "I have");
assert.match(incomplete.score.why.content, /Could we meet on Friday instead\?/);
assert.equal(missingTeacherExample(incomplete.score, "content", 4, incomplete.score.why.content), false);

const quoted = parseProductionDraft({
  ...raw,
  coverage: [
    { status: "full", reason: "The writer apologises.", source: "A1S1", quote: "Sorry, Sam." },
    raw.coverage[1],
    raw.coverage[2],
  ],
}, input);
assert.match(formatProductionFeedback(input, quoted).score.why.content, /1\. apologise — covered\.\nThe writer apologises\.\n«Sorry, Sam\.»/);
const marked = parsePlacementEdits([
  { part: 1, original: "Sorry", corrected: "I apologise", criterion: "achievement", explanation: "Слишком формально для записки другу." },
  { part: 1, original: "Sam.", corrected: "Sam,", criterion: "language", category: "grammar", explanation: "Запятая в обращении." },
  { part: 1, original: "I has", corrected: "I have", criterion: "language", explanation: "Согласование подлежащего." },
  { part: 1, original: "appointment", corrected: "visit", criterion: "language", category: "vocabulary", explanation: "Слишком общее слово." },
], input);
assert.deepEqual(marked.edits.map((edit) => [edit.original, edit.category]), [
  ["Sorry", "register"], ["Sam.", "punctuation"], ["I has", "grammar"], ["appointment", "vocabulary"],
]);
