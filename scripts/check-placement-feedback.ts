import assert from "node:assert/strict";
import { parseScore, applyScore, teacherPlacementNote, publishedAnnotations, repeatedAnnotationTopics, type ScoreInput } from "../src/lib/placement/ai-feedback";
import { parseFinalAnalysis } from "../src/lib/placement/final-analysis";

const input: ScoreInput = { kind: "speaking", level: "B2", below: "B1", task: "", answers: ["", "I told a clear story. I did went. I did went."],
  criteria: ["grammar", "pronunciation"].map((id) => ({ id, name: id, level: "B2", below: "B1" })) };
const strength = { source: "A2S1", quote: "I told a clear story", comment: "Удачная форма прошедшего времени." };
const growth = { source: "A2S2", quote: "I did went", comment: "После did нужна начальная форма." };
const evidence = { grammar: { strengths: [strength], growth: [growth] } };
const edit = { part: 2, original: "did went", corrected: "went", occurrence: 2, criterion: "grammar", explanation: "В Past Simple достаточно went." };
const raw = { scores: { grammar: 4, pronunciation: 5 }, evidence, edits: [edit, edit, { ...edit, original: "heard this" }, { ...edit, occurrence: undefined }, { ...edit, criterion: "pronunciation" }] };
const score = parseScore(raw, input);
assert.equal(score.edits?.length, 1);
assert.equal(score.edits[0].start, input.answers[1].lastIndexOf("did went"));
assert.equal(score.unplaced, 4);
assert.equal(score.scores.pronunciation, null);
assert.equal(score.why.pronunciation, undefined);
assert.match(score.why.grammar, /За что начислены баллы\n«I told a clear story»[\s\S]*Что улучшить\n«I did went»/);
assert.throws(() => parseScore({ ...raw, evidence: { grammar: { ...evidence.grammar, strengths: [] } } }, input));
assert.throws(() => parseScore({ ...raw, evidence: { grammar: { ...evidence.grammar, growth: [] } } }, input));
assert.throws(() => parseScore({ ...raw, evidence: { grammar: { ...evidence.grammar, growth: [{ ...growth, source: "A2S1" }] } } }, input));
assert.throws(() => parseScore({ ...raw, evidence: { grammar: { ...evidence.grammar, strengths: [{ ...strength, quote: "invented" }] } } }, input));
const variantInput = { ...input, answers: ["", "I didn’t  go by train. I did went. I did went."] };
const variantStrength = { ...strength, quote: "I didn't go by train" };
const variantEvidence = { grammar: {
  strengths: [{ ...strength, quote: "invented" }, variantStrength], growth,
} };
const variant = parseScore({ ...raw, evidence: variantEvidence }, variantInput);
assert.match(variant.why.grammar, /«I didn’t  go by train»/);
assert.doesNotMatch(variant.why.grammar, /invented/);
assert.match(variant.why.grammar, /«I did went»/);
assert.match(parseScore({ ...raw, scores: { grammar: 5 }, evidence: { grammar: { strengths: [strength], growth: [] } } }, input).why.grammar, /Удачная форма/);
assert.match(parseScore({ ...raw, scores: { grammar: 0 }, evidence: { grammar: { strengths: [], growth: [growth] } } }, input).why.grammar, /Что улучшить/);
const manual = applyScore("speaking", "B2", score, { pronunciation: 4 }, { grammar: "Учитель уточнил", pronunciation: "По записи" });
assert.equal(manual.marks.pronunciation, 4);
assert.equal(manual.comments.grammar, "Учитель уточнил");
assert.equal(manual.comments.pronunciation, "По записи");
assert.equal(applyScore("speaking", "B2", score).comments.grammar, score.why.grammar);
const legacy = { ...score, feedback: { lang: "en" as const, strengths: { overview: "Old strengths.", examples: [] },
  growth: { overview: "Old growth.", examples: [] } } };
assert.equal(teacherPlacementNote("What went well\nOld strengths.\n\nWhat to improve\nOld growth.", legacy), "");
assert.equal(teacherPlacementNote("Edited teacher note.", legacy), "Edited teacher note.");

const finalInput = { lang: "en" as const, evidence: ["1", "2", "3"].map((id) => ({
  id, skill: "Grammar", label: "A2", result: "3/4",
})) };
const finalPoints = [
  { kind: "strength", evidence: 1, observation: "Correct past forms." },
  { kind: "growth", evidence: " 2 ", observation: "Confuses two past tenses.", practice: "Get four out of five contrasts right." },
  { kind: "strength", evidence: "3", observation: "Uses time markers." },
];
const unsupported = { ...finalPoints[0], evidence: 99 };
const final = { level: "B1", rationale: "Past forms are mostly accurate.", points: [unsupported, ...finalPoints] };
assert.deepEqual(parseFinalAnalysis(final, finalInput).points.map(({ evidence }) => evidence), ["1", "2", "3"]);
assert.throws(() => parseFinalAnalysis({ ...final, points: [unsupported, ...finalPoints.slice(1)] }, finalInput));
assert.throws(() => parseFinalAnalysis({ ...final, points: [...finalPoints.slice(0, 2), finalPoints[0]] }, finalInput));

const overlaps = parseScore({ ...raw, edits: [
  { ...edit, kind: "error", category: "grammar", topic: "Past Simple", occurrence: 1 },
  { ...edit, kind: "error", category: "grammar", topic: "Past Simple", occurrence: 2 },
  { ...edit, kind: "suggestion", category: "range", corrected: "did manage to go" },
  { ...edit, kind: "uncertain", category: "transcription", corrected: "did when" },
] }, input).edits!;
assert.equal(overlaps.length, 4);
assert.equal(overlaps[0].original, "did went");
assert.notEqual(overlaps[0].start, overlaps[1].start);
assert.deepEqual(repeatedAnnotationTopics(overlaps), [{ topic: "Past Simple", occurrences: 2 }]);
const release = publishedAnnotations(overlaps.map((e, i) => ({ ...e, decision: i === 2 ? "dismissed" : "accepted" })), input.answers[1], 1);
assert.equal(release.length, 2);
assert(release.every((e) => !("decision" in e) && e.kind === "error"));
assert.equal(publishedAnnotations(release, input.answers[1], 1).length, 0);
