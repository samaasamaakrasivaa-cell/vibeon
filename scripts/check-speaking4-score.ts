import assert from "node:assert/strict";
import { organizationLimits, scoreSpeaking4, scoringInput, type ScoringInput } from "../src/lib/speaking4-score";

import { decisionIssue, groupCounts, languageReview, movePosition } from "../src/lib/ege-language-groups";

const collocations = languageReview(["a mistake", "several mistakes", "a decision"].map((item, start) => ({
  start, kind: "vocabulary", rule: "L02 · сочетаемость с make", quote: "do " + item, correction: "make " + item,
})));
assert.deepEqual(collocations.suggested.map(c => c.group), [0, 0, 2]);
assert.equal(groupCounts(collocations)?.total, 2);
const agreement = languageReview(["he work", "she play", "my friend read"].map((quote, start) => ({
  start, kind: "grammar", rule: "G05 · пропущено окончание", quote, correction: quote + "s", gross: true,
})), undefined, true);
assert.equal(groupCounts(agreement)?.total, 1);
assert.equal(groupCounts(agreement)?.gross, 1);

const mixed = languageReview([
  {start:0,kind:"vocabulary",quote:"enjoy doing mistakes",correction:"enjoy making mistakes"},
  {start:30,kind:"grammar",quote:"enjoy explore",correction:"enjoy exploring"},
  {start:60,kind:"vocabulary",quote:"do a mistake",correction:"make a mistake"},
]);
assert.deepEqual(mixed.entries.map(p=>p.kind),["vocabulary","grammar","vocabulary"]);
assert.deepEqual(mixed.suggested.map(c=>c.group),[0,1,0]);
const duplicate = languageReview([mixed.entries[0],mixed.entries[0]],undefined,true);
assert.equal(groupCounts(duplicate)?.total,1);
const swapped = movePosition(movePosition(duplicate.suggested,0,-1),1,1);
assert.equal(decisionIssue(duplicate,swapped,true),undefined);
assert.ok(decisionIssue({...duplicate,version:undefined},[swapped[0],{...swapped[1],severity:"?"}],true));
const compactAgreement = languageReview(["He work","She play","friend read"].map((quote,start) =>
  ({start,kind:"grammar",quote,correction:quote+"s"})),undefined,true);
assert.equal(groupCounts(compactAgreement)?.gross,1);
assert.equal(groupCounts(compactAgreement)?.total,1);

const base: ScoringInput = {
  mode: "audio", audioReviewed: true, aspects: ["+", "+", "+", "+"], phrases: 13,
  organization: { opening: true, closing: true, logicErrors: 0 },
  language: { lg: { total: 0, gross: 0 }, phonetics: { total: 0, gross: 0 }, qualityCap: 3 },
};
const score = (input: Partial<ScoringInput> = {}) => scoreSpeaking4({ ...base, ...input });
const marks = ({ k1, k2, k3, total }: ReturnType<typeof score>) => [k1, k2, k3, total];

for (const opening of [true,false]) for (const closing of [true,false]) {
  const cap = opening && closing ? 3 : opening || closing ? 1 : 0;
  [3,3,2,2,1,1,0].forEach((logicLimit,logicErrors)=>{
    const organization = {opening,closing,logicErrors};
    const shown = organizationLimits(organization);
    assert.equal(shown.composition.max,cap);
    assert.equal(shown.logic.max,logicLimit);
    assert.equal(shown.k2.min,Math.min(cap,logicLimit));
    assert.equal(score({organization}).k2,shown.k2.min);
    assert.equal(score({mode:"typed",audioReviewed:false,language:{...base.language,phonetics:null}, organization}).k2Text,shown.k2.min);
  });
}
assert.deepEqual(organizationLimits({opening:true,closing:null,logicErrors:{min:1,max:4}}).k2,{min:1,max:3});

// Exhaust the 81 ordered combinations, with expectations keyed by the two relevant counts.
for (const phoneticsCap of [0, 1, 2, 3] as const) {
  const language = { ...base.language, phonetics: null, phoneticsCap };
  assert.equal(score({ language }).k3, phoneticsCap);
  assert.equal(score({ language: { ...language, lg: { total: 3, gross: 1 } } }).k3, Math.min(2, phoneticsCap));
  assert.equal(score({ language: { ...language, qualityCap: 1 } }).k3, Math.min(1, phoneticsCap));
  assert.equal(scoringInput.safeParse({ ...base, language, audioReviewed: false }).success, false);
  assert.equal(scoringInput.safeParse({ ...base, language, response: "none" }).success, false);
  assert.equal(scoringInput.safeParse({ ...base, language: { ...base.language, phoneticsCap } }).success, false);
  assert.equal(scoringInput.safeParse({ ...base, mode: "typed", audioReviewed: false, language }).success, false);
}
// A teacher's estimate is not evidence that the submitted script was performed.
for (const phoneticsCap of [0, 1, 2, 3] as const) {
  const language = { ...base.language, lg: { total: 3, gross: 2 }, phonetics: null, phoneticsCap };
  const typed = { ...base, mode: "typed" as const, audioReviewed: false, language };
  const target = Math.min(2, phoneticsCap);
  const estimated = scoreSpeaking4({ ...typed, spokenSource: "estimate" });
  assert.equal(estimated.status, "provisional");
  assert.equal(estimated.k3, null);
  assert.deepEqual(estimated.range?.total, { min: 4, max: 7 + target });
  const live = scoreSpeaking4({ ...typed, spokenSource: "live" });
  assert.equal(live.status, "proposed_complete");
  assert.equal(live.k3, target);
  assert.equal(live.total, 7 + target);
  assert.ok(!scoringInput.safeParse({ ...base, spokenSource: "live" }).success);
  assert.ok(!scoringInput.safeParse({ ...typed, spokenSource: "live", audioReviewed: true }).success);
  assert.ok(!scoringInput.safeParse({ ...typed, spokenSource: "estimate", language: base.language }).success);
  assert.ok(!scoringInput.safeParse({ ...typed, spokenSource: "estimate", alternatives: [{ reason: "test", evidence: {
    aspects: base.aspects, phrases: 12, organization: base.organization, language: base.language,
  } }] }).success);
}
const matrix = [[4, 3, 3, 2, 1], [3, 2, 1, 0], [1, 0, 0], [0, 0], [0]];
const aspects = ["−", "±", "+"] as const;
for (const a of aspects) for (const b of aspects) for (const c of aspects) for (const d of aspects) {
  const statuses: ScoringInput["aspects"] = [a, b, c, d];
  const m = statuses.filter((value) => value === "−").length;
  const p = statuses.filter((value) => value === "±").length;
  const current = score({ aspects: statuses });
  assert.equal(current.k1, matrix[m][p], statuses.join(""));
  statuses.forEach((value, i) => {
    if (value === "+") return;
    const better = [...statuses] as ScoringInput["aspects"];
    better[i] = value === "−" ? "±" : "+";
    assert.ok(score({ aspects: better }).total! >= current.total!);
  });
}

for (const [phrases, expected] of [[0, 0], [6, 0], [7, 0], [8, 1], [9, 1], [10, 2], [11, 2], [12, 4], [15, 4], [16, 4], [20, 4]]) {
  assert.deepEqual(marks(score({ phrases })), expected ? [expected, 3, 3, expected + 6] : [0, 0, 0, 0]);
}

for (const opening of [false, true]) for (const closing of [false, true]) {
  [3, 3, 2, 2, 1, 1, 0, 0].forEach((logicLimit, logicErrors) => {
    const expected = opening && closing ? logicLimit : (opening || closing) && logicLimit ? 1 : 0;
    assert.equal(score({ organization: { opening, closing, logicErrors } }).k2, expected);
  });
}

const groupBands = [
  [3], [3, 2], [3, 2, 2], [3, 2, 2, 1], [2, 2, 2, 1, 0], [2, 2, 2, 1, 0, 0],
  [1, 1, 1, 1, 0, 0, 0], [1, 1, 1, 1, 0, 0, 0, 0], Array<number>(9).fill(0), Array<number>(10).fill(0),
];
groupBands.forEach((row, total) => row.forEach((expected, gross) => {
  for (const group of ["lg", "phonetics"] as const) {
    assert.equal(score({ language: { ...base.language, [group]: { total, gross } } }).k3, expected);
    if (total + 1 < groupBands.length) assert.ok(groupBands[total + 1][gross] <= expected);
  }
}));
assert.equal(score({ language: { ...base.language, lg: { total: 3, gross: 0 }, phonetics: { total: 3, gross: 0 } } }).k3, 3);
assert.equal(score({ language: { ...base.language, lg: { total: 5, gross: 2 }, phonetics: { total: 5, gross: 2 } } }).k3, 2);
assert.equal(score({ language: { ...base.language, qualityCap: 2 } }).k3, 2);
assert.equal(score({ language: { ...base.language, wordSalad: true } }).k3, 0);

// Independent compact fixtures reproduce all 23 archive examples using just their confirmed evidence.
type ArchiveCase = [id: string, aspects: string, phrases: number, marks: (number | null)[], overrides?: Partial<ScoringInput>];
const archive: ArchiveCase[] = [
  ["S01", "++++", 13, [4, 3, 3, 10]], ["S02", "+±++", 14, [3, 3, 3, 9]], ["S03", "±±±±", 10, [1, 3, 3, 7]],
  ["S04", "+++−", 7, [0, 0, 0, 0], { organization: { opening: false, closing: false, logicErrors: 0 } }],
  ["S05", "++++", 8, [1, 3, 3, 7]], ["S06", "++++", 9, [1, 3, 3, 7]],
  ["S07", "++++", 10, [2, 3, 3, 8]], ["S08", "++++", 11, [2, 3, 3, 8]],
  ["S09", "++−+", 13, [3, 3, 3, 9]], ["S10", "±−−−", 13, [0, 0, 0, 0]], ["S11", "±+++", 13, [3, 3, 3, 9]],
  ["S12", "±+++", 13, [3, 3, 3, 9], { needsReview: true }],
  ["S13", "++++", 13, [4, 0, 3, 7], { organization: { opening: false, closing: false, logicErrors: 0 } }],
  ["S14", "++++", 13, [4, 3, 0, 7], { language: { ...base.language, lg: { total: 4, gross: 4 } } }],
  ["S15", "++++", 13, [4, 3, 2, 9], { language: { ...base.language, lg: { total: 1, gross: 1 } } }],
  ["S16", "++++", 13, [4, 3, 3, 10], { needsReview: true }], ["S17", "++++", 13, [4, 3, 3, 10]],
  ["S18", "++++", 13, [null, null, null, null], { mode: "typed", audioReviewed: false, language: { ...base.language, phonetics: null } }],
  ["S19", "+±++", 13, [3, 3, 3, 9]],
  ["S20", "+++−", 13, [3, 1, 3, 7], { organization: { opening: true, closing: false, logicErrors: 0 } }],
  ["S21", "++++", 13, [4, 2, 1, 7], { needsReview: true, organization: { ...base.organization, logicErrors: 2 },
    language: { ...base.language, lg: { total: 3, gross: 3 } } }],
  ["S22", "++++", 14, [4, 3, 3, 10], { needsReview: true,
    language: { ...base.language, lg: { total: 1, gross: 0 }, phonetics: { total: 3, gross: 0 } } }],
  ["S23", "++++", 13, [null, null, null, null], { audioReviewed: false, language: { ...base.language, phonetics: null } }],
];
for (const [id, statuses, phrases, expected, overrides] of archive) {
  const result = score({ aspects: Array.from(statuses) as ScoringInput["aspects"], phrases, ...overrides });
  assert.deepEqual(marks(result), expected, id);
  assert.equal(result.status, id === "S18" ? "provisional" : id === "S23" || overrides?.needsReview ? "needs_review" : "proposed_complete", id);
  if (id === "S18" || id === "S23") {
    assert.deepEqual([result.k1Text, result.k2Text, result.k3LgCeiling], [4, 3, 3]);
    assert.deepEqual(result.range?.total, { min: 4, max: 10 });
    assert.equal(result.conditionalTarget, 10);
  }
}

const noSound = { ...base.language, phonetics: null };
assert.deepEqual(marks(score({ phrases: 7, audioReviewed: false, language: noSound })), [0, 0, 0, 0]);
assert.deepEqual(marks(score({ mode: "typed", phrases: 7, audioReviewed: false, language: noSound })), [null, null, null, null]);
assert.deepEqual(score({ mode: "typed", phrases: 7, audioReviewed: false, language: noSound }).range?.total, { min: 0, max: 0 });
assert.deepEqual(marks(score({ language: { ...noSound, lg: { total: 8, gross: 0 } } })), [4, 3, 0, 7]);
assert.deepEqual(marks(score({ audioReviewed: false, language: { ...noSound, lg: { total: 8, gross: 0 } } })), [null, null, 0, null]);
assert.deepEqual(score({ phrases: { min: 7, max: 8 } }).range?.total, { min: 0, max: 7 });
assert.equal(score({ phrases: { min: 7, max: 8 } }).total, null);
assert.deepEqual(score({ aspects: ["+", "+", "unknown", "unknown"] }).range?.total, { min: 7, max: 10 });
assert.equal(score({ response: "none" }).status, "no_response");
assert.deepEqual(marks(score({ response: "none" })), [0, 0, 0, 0]);
assert.deepEqual(marks(score({ response: "unavailable", audioReviewed: false, language: noSound })), [null, null, null, null]);
assert.equal(score({ response: "unavailable", audioReviewed: false, aspects: ["unknown", "unknown", "unknown", "unknown"],
  phrases: null, organization: { opening: null, closing: null, logicErrors: null }, language: { lg: null, phonetics: null, qualityCap: null } }).range, null);
assert.equal(scoringInput.safeParse({ ...base, aspects: ["+", "+", "+"] }).success, false);
assert.equal(scoringInput.safeParse({ ...base, phrases: { min: 12, max: 8 } }).success, false);
assert.equal(scoringInput.safeParse({ ...base, language: { ...base.language, lg: { total: 2, gross: 3 } } }).success, false);
assert.equal(scoringInput.safeParse({ ...base, audioReviewed: false }).success, false);
assert.equal(scoringInput.safeParse({ ...base, mode: "typed", audioReviewed: false }).success, false);

const alternate = (overrides: Partial<ScoringInput>) => ({ reason: "Synthetic alternative based on the same recorded evidence.", evidence: {
  aspects: base.aspects, phrases: base.phrases, organization: base.organization, language: base.language, ...overrides,
} });
const best = score({ aspects: ["+", "±", "±", "±"], alternatives: [alternate({ organization: { ...base.organization, logicErrors: 2 } })] });
assert.deepEqual(marks(best), [4, 2, 3, 9]);
assert.deepEqual(best.range?.total, { min: 8, max: 9 }); // 4 and 3 cannot be combined from different scenarios.
assert.equal(best.status, "needs_review");
const tie = score({ aspects: ["+", "±", "+", "+"], alternatives: [alternate({ organization: { ...base.organization, logicErrors: 2 } })] });
assert.deepEqual(marks(tie), [null, null, 3, 9]);
assert.equal(tie.ambiguity, true);

console.log("Speaking 4 scoring: archive examples, exhaustive thresholds, ranges, ambiguity and cascade passed.");
