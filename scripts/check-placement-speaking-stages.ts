import assert from "node:assert/strict";
import { SPECS } from "../src/lib/ai/tasks";
import { emptyState, type SpeakItem } from "../src/lib/placement/engine";
import { formatProductionFeedback, type SpeakingFeedbackInput } from "../src/lib/placement/production-feedback";
import { annotationRevision, publishedAnnotations } from "../src/lib/placement/ai-feedback";
import { RUB_V2 } from "../src/lib/placement/rubric";
import { speechSource, TRANSCRIPT_DISPLAY_VERSION } from "../src/lib/placement/speech-transcript";
import { changeSpeakingLanguageAnnotation, currentSpeakingLanguage, parseSpeakingLanguage, rubricSpeakingEvidence, speakingLanguageSource } from "../src/lib/placement/speaking-language";

const item: SpeakItem = {
  id: "synthetic-speaking", type: "speaking", skill: "speaking", level: "B1", band: 2,
  topic_en: "Travel", topic_ru: "Путешествия", intro_ru: "Расскажите о поездке.",
  intro_en: "Talk about a trip.", expects: [],
  questions: ["Where did you go?", "What helped?", "Would you go again?"].map((q) => ({ q, prep_sec: 10, speak_sec: 40 })),
};
const answers = ["", "We was early. We was quiet. I packed come on tools.", "The equipment was very useful."];
const state = { ...emptyState(), section: "done" as const, sdates: { speaking: Date.UTC(2026, 0, 1) },
  items: { [item.id]: item }, speaking: { id: item.id, rec: { "2": "synthetic-second|audio/wav", "3": "synthetic-third|audio/wav" } } };
const source = speechSource(state);
const stored = {
  rubric: 2, speechTranscript: { source, texts: answers, english: [1, 2], timings: [[], [], []] },
  speechDisplay: { source, questions: { 1: { text: answers[1], version: TRANSCRIPT_DISPLAY_VERSION }, 2: { text: answers[2], version: TRANSCRIPT_DISPLAY_VERSION } } },
};
const prepared = speakingLanguageSource(state, stored)!;
assert.ok(prepared);
assert.deepEqual(prepared.answers, answers);
const languageInput = { questions: prepared.questions, answers, instructions: prepared.instructions, lang: "en" as const, teacherNote: "SYNTHETIC PRIVATE CANARY" };
const requestA = JSON.parse(SPECS.plspeechlanguage.user(languageInput)[0].text);
assert.deepEqual(requestA.answers.map(({ number }: { number: number }) => number), [2, 3]);
assert.equal(requestA.teacherNote, undefined);
assert.equal(requestA.criteria, undefined);

const raw = { reviewed: [2, 3], edits: [
  { part: 2, original: "We was", occurrence: 1, corrected: "We were", category: "grammar", explanation: "Use were with we." },
  { part: 2, original: "We was", occurrence: 2, corrected: "We were", category: "grammar", explanation: "Use were with we." },
  { part: 2, original: "come on tools", corrected: "common tools", category: "transcription", explanation: "Listen to check the phrase." },
  { part: 2, original: "packed come on tools", corrected: "packed some tools", category: "grammar", explanation: "Overlapping guess." },
  { part: 3, original: "useful", corrected: "useful.", category: "grammar", explanation: "Punctuation." },
  { part: 1, original: "The equipment", corrected: "The supplies", category: "vocabulary", explanation: "Wrong question." },
] };
assert.throws(() => parseSpeakingLanguage({ ...raw, reviewed: [2] }, languageInput), /coverage/u);
assert.throws(() => parseSpeakingLanguage({ ...raw, reviewed: [2, 2, 3] }, languageInput), /coverage/u);
assert.throws(() => parseSpeakingLanguage({ ...raw, reviewed: [2, 4] }, languageInput), /coverage/u);
assert.throws(() => SPECS.plspeechlanguage.parse('{"reviewed":[2,3],"edits":[', languageInput), /format/u);
assert.throws(() => SPECS.plspeechlanguage.parse("", languageInput), /format/u);
assert.throws(() => parseSpeakingLanguage({ reviewed: [2, 3] }, languageInput), /format/u);
assert.throws(() => parseSpeakingLanguage({ reviewed: [2, 3], edits: Array(201).fill(null) }, languageInput), /format/u);
const language = parseSpeakingLanguage(raw, languageInput);
const numbered = { reviewed: ["3", "2"], edits: raw.edits.map((edit) => ({ ...edit, part: String(edit.part) })) };
const fenced = "[Speaking feedback]\n```json\n" + JSON.stringify(numbered) + "\n```";
assert.deepEqual(SPECS.plspeechlanguage.parse(fenced, languageInput), language);
assert.throws(() => SPECS.plspeechlanguage.parse(fenced + "\n" + JSON.stringify(numbered), languageInput), /format/u);
assert.deepEqual(language.edits.map(({ category }) => category), ["grammar", "grammar", "transcription"]);
assert.equal(language.edits[1].start, answers[1].lastIndexOf("We was"));
assert.deepEqual(parseSpeakingLanguage({ reviewed: [2, 3], edits: [] }, languageInput), { edits: [], unplaced: 0 });

const withLanguage = { ...stored, speakingLanguage: { ...language, source, revision: prepared.revision, at: "2026-01-01" } };
assert.deepEqual(currentSpeakingLanguage(state, withLanguage)?.edits, language.edits);
assert.equal(currentSpeakingLanguage({ ...state, speaking: { ...state.speaking, rec: {} } }, withLanguage), null);
assert.equal(currentSpeakingLanguage({ ...state, items: { [item.id]: { ...item, intro_en: "Explain the changed task." } } }, withLanguage), null);
assert.equal(currentSpeakingLanguage(state, { ...withLanguage, speechDisplay: { ...stored.speechDisplay,
  questions: { ...stored.speechDisplay.questions, 1: { text: "A corrected transcript.", version: TRANSCRIPT_DISPLAY_VERSION } } } }), null);

const originalAnalysis = withLanguage.speakingLanguage;
const dismiss = changeSpeakingLanguageAnnotation(originalAnalysis, answers, { index: 0, current: annotationRevision(language.edits[0]), decision: "dismissed" })!;
assert.equal(dismiss.next.decision, "dismissed");
assert.equal(originalAnalysis.edits[0].decision, undefined);
assert.equal(dismiss.edits[1].decision, undefined); // repeated quote in the same recording is independent
assert.equal(rubricSpeakingEvidence(answers, dismiss.edits).verified.length, 1);
assert.equal(publishedAnnotations(dismiss.edits, answers[1], 1).length, 0);
const dismissed = { ...originalAnalysis, edits: dismiss.edits };
assert.equal(changeSpeakingLanguageAnnotation(dismissed, answers, { index: 0, current: annotationRevision(language.edits[0]), decision: "accepted" }), null); // stale edit
const restored = changeSpeakingLanguageAnnotation(dismissed, answers, { index: 0, current: annotationRevision(dismiss.next), decision: "restored" })!;
assert.equal(restored.next.decision, undefined);
const accepted = changeSpeakingLanguageAnnotation({ ...originalAnalysis, edits: restored.edits }, answers, { index: 0, current: annotationRevision(restored.next), decision: "accepted" })!;
assert.equal(publishedAnnotations(accepted.edits, answers[1], 1).length, 1);
const amended = changeSpeakingLanguageAnnotation({ ...originalAnalysis, edits: accepted.edits }, answers, { index: 0, current: annotationRevision(accepted.next), decision: "accepted", corrected: "We arrived", explanation: "Teacher revision" })!;
assert.equal(amended.next.corrected, "We arrived");
assert.equal(rubricSpeakingEvidence(answers, amended.edits).examples[0].corrected, "We arrived");
assert.equal(changeSpeakingLanguageAnnotation(originalAnalysis, answers, { index: 2, current: annotationRevision(language.edits[2]), decision: "accepted" }), null); // unverified ASR
assert.ok(changeSpeakingLanguageAnnotation(originalAnalysis, answers, { index: 2, current: annotationRevision(language.edits[2]), decision: "dismissed" }));
assert.equal(changeSpeakingLanguageAnnotation(originalAnalysis, ["", "Changed text", answers[2]], { index: 0, current: annotationRevision(language.edits[0]), decision: "dismissed" }), null);
const added = changeSpeakingLanguageAnnotation(originalAnalysis, answers, { index: -1, decision: "accepted", add: { part: 2, occurrence: 1, original: "very useful", criterion: "vocabulary" }, corrected: "extremely useful", category: "range", kind: "suggestion", explanation: "Teacher suggestion" })!;
assert.equal(added.next.part, 2);
assert.equal(added.next.decision, "accepted");
assert.equal(added.next.kind, "suggestion");
assert.equal(added.edits.length, language.edits.length + 1);
const evidence = rubricSpeakingEvidence(answers, language.edits);
assert.equal(evidence.verified.length, 2);
const rubric: SpeakingFeedbackInput = {
  ...languageInput, kind: "speaking", level: "B1", below: "A2", task: item.intro_en!, points: prepared.questions,
  answers: evidence.readable, languageEvidence: evidence.examples,
  criteria: RUB_V2.speaking.map(({ id, name_ru, en }) => ({ id, name: name_ru, en, level: "B1", below: "A2" })),
};
const requestB = SPECS.plspeaking.user(rubric)[0].text;
assert.match(requestB, /\[unclear\]/u);
assert.match(requestB, /We were/u);
assert.doesNotMatch(requestB, /come on tools|common tools|SYNTHETIC PRIVATE CANARY|"recognition"|pronunciation/u);

const row = { mark: 4, teacher: "Private diagnostic.", student: "You gave a reason.",
  strengths: [{ source: "A3S1", quote: "very useful", comment: "Gives a relevant impression." }],
  growth: [{ source: "A2S3", quote: "[unclear]", comment: "Unsupported recognition judgment." }],
  recommendations: [{ problem: "Use the correct past-tense form.", action: "Practise agreement.", example: "We were early." }] };
const output = { criteria: { grammar: row, vocabulary: row, discourse: row }, studentSummary: "Use were with we.",
  coverage: [{ status: "full", reason: "Fabricated answer" }, { status: "partial", reason: "A relevant point has no example." },
    { status: "full", reason: "Responds with an impression.", source: "A2S1", quote: "We was early" }],
  edits: [{ part: 3, original: "very useful", corrected: "helpful", criterion: "grammar", explanation: "Invented additional edit." }] };
const assessed = SPECS.plspeaking.parse(JSON.stringify(output), rubric);
assert.deepEqual(assessed.edits, []);
assert.deepEqual(assessed.coverage[0], { status: "unavailable", reason: "" });
assert.equal(assessed.coverage[2].quote, undefined);
assert.deepEqual(assessed.criteria.grammar.growth, []);
const result = formatProductionFeedback(rubric, assessed, language);
assert.deepEqual(result.score.edits, language.edits);
assert.equal(result.score.scores.pronunciation, null);
assert.match(result.score.why.grammar, /We were/u);
assert.doesNotMatch(result.score.why.grammar + result.score.why.discourse, /come on tools|Unsupported recognition judgment|\[unclear\]|Private diagnostic/u);
assert.match(result.teacherNote, /Private diagnostic/u);
assert.throws(() => SPECS.plspeaking.parse(JSON.stringify({ ...output, criteria: { ...output.criteria, grammar: { ...row, recommendations: [] } } }), rubric),
  /Missing concrete next step/u);

console.log("Placement Speaking stages: partial sources, repeated quotes, ASR masking, separate detailed rubric, revision and example validation OK");

// A second model can repeat a dismissed diagnosis without returning another edit.
const team = "The team have already agreed on the next step.";
const removed = { part:0,start:0,end:13,original:"The team have",corrected:"The team has",criterion:"grammar",
  explanation:"PRIVATE_REJECTION",category:"grammar",kind:"error",decision:"dismissed" } as const;
const safeEvidence = rubricSpeakingEvidence([team,team],[removed]);
const b2 = {...rubric, level:"B2", points:["Decision?","Next?"], answers:safeEvidence.readable,
  languageEvidence:safeEvidence.examples, excludedEvidence:safeEvidence.excluded};
const payload = SPECS.plspeaking.user(b2)[0].text;
assert.match(payload,/excludedEvidence/);
assert.doesNotMatch(payload,/PRIVATE_REJECTION|The team has/);
const reason = "The singular subject team requires has, not have.";
const adverse = { ...row, teacher:reason, recommendations:[{problem:reason,action:reason,example:"The team has."}],
  growth:[{source:"A1S1",quote:team,comment:reason}] };
const checked = SPECS.plspeaking.parse(JSON.stringify({...output,coverage:[{status:'partial',reason},output.coverage[2]],
  criteria:{grammar:adverse, vocabulary:row, discourse:row}}),b2);
const clean = formatProductionFeedback(b2,checked,{edits:[removed],unplaced:0});
assert.equal(clean.score.scores.grammar,4);
assert(clean.score.needsExamples?.includes("grammar"));
assert(!JSON.stringify([clean.score.why,clean.score.summary,clean.teacherNote]).includes(reason));
const other = {source:"A2S1",quote:team,comment:"SECOND_QUESTION"};
const independent = {...checked,criteria:{...checked.criteria,grammar:{...checked.criteria.grammar,
  growth:[...checked.criteria.grammar.growth,other]}}};
const filtered = formatProductionFeedback(b2,independent,{edits:[removed],unplaced:0});
assert(filtered.score.why.grammar.includes(other.comment));
assert(!filtered.score.why.grammar.includes(reason));
assert(!filtered.score.needsExamples?.includes("grammar"));
assert.equal(checked.criteria.grammar.growth[0].comment,reason);
console.log("PASS: ignored evidence cannot reappear in rubric or private explanation, independent source retained.");
