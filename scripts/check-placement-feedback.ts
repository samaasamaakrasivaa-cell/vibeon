import assert from "node:assert/strict";
import { parseScore, applyScore, teacherPlacementNote, type ScoreInput } from "../src/lib/placement/ai-feedback";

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
