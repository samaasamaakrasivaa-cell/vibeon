import assert from "node:assert/strict";
import { parseScore, applyScore, acceptOpenAnnotations, teacherPlacementNote, publishedAnnotations, repeatedAnnotationTopics, type ScoreInput } from "../src/lib/placement/ai-feedback";
import { briefForModel, composeFinalComment, finalBrief, finalEvidence, parseFinalAnalysis, parseFinalModelAnswer, parseFinalSummary } from "../src/lib/placement/final-analysis";
import { wsAssessmentSource } from "../src/lib/placement/ws-assessment";
import { RUB_V2 } from "../src/lib/placement/rubric";
import type { PState, Summary } from "../src/lib/placement/engine";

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
assert.throws(() => parseFinalAnalysis({
  level: "B1", rationale: "Copied example.",
  points: [1, 2, 3].map((id) => ({ kind: "strength или growth", evidence: "ID", observation: `Point ${id}`, practice: "Practice." })),
}, finalInput));
const rich = { lang: "ru" as const, evidence: [
  { id: "1", skill: "Grammar", label: "Reported speech · B2", result: "1/3" },
  { id: "2", skill: "Writing", label: "B2 · Язык", result: "3/5" },
  { id: "3", skill: "Speaking", label: "B2 · Беглость", result: "4/5" },
] };
const accepted = parseFinalAnalysis({
  level: "B2 +", summary: "Граница B2.",
  points: [
    { kind: "Strength", evidence: "Grammar · Reported speech · B2", observation: "Выбор устойчивый." },
    { kind: "growth", evidence: { id: 2 }, observation: "Письмо ограничивает.", action: "Шесть фраз с верной формой в пяти." },
    { kind: "strength", evidence: "3.", text: "Говорение держит уровень." },
  ],
}, rich);
assert.equal(accepted.level, "B2+");
assert.deepEqual(accepted.points.map(({ evidence, kind, practice }) => [evidence, kind, practice]), [
  ["1", "strength", ""], ["2", "growth", "Шесть фраз с верной формой в пяти."], ["3", "strength", ""],
]);
const body = JSON.stringify({ level: "B1", rationale: "Past forms are mostly accurate.", points: finalPoints });
const fenced = "```json\n" + body.slice(0, -1) + ",}\n```";
assert.equal(parseFinalModelAnswer(fenced, finalInput).level, "B1");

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
const opened = acceptOpenAnnotations(overlaps, input.answers[1], ["language"]);
assert.equal(opened.filter((edit) => edit.decision === "accepted").length, 3);
assert.equal(opened[2].decision, "accepted");
assert.equal(opened[3].decision, undefined);
assert.equal(opened.filter((edit) => edit.criterion === "language" && edit.decision === "accepted").length, 0);
const again = acceptOpenAnnotations(opened, input.answers[1], []);
assert.equal(again.filter((edit, index) => edit.decision === "accepted" && opened[index].decision !== "accepted").length, 0);

const writingState = {
  v: 1, section: "done", items: { w1: { id: "w1", type: "writing", skill: "writing", level: "B2", band: 1, topic_en: "email", topic_ru: "письмо",
    prompt_en: "Write", prompt_ru: "Напишите", min_words: 50, max_words: 120, time_min: 20, expects: [], points: ["one"] } },
  core: [], answers: {}, reading: [], listening: [], rdone: [], ldone: [], plays: {},
  writing: { id: "w1", text: "I agree because it helps." },
} as unknown as PState;
const writingSource = wsAssessmentSource(writingState, "writing", RUB_V2);
const marks = Object.fromEntries(RUB_V2.writing.map((criterion) => [criterion.id, 4]));
const approved = finalEvidence({ core: {}, reading: {}, listening: {} } as Summary, writingState, {
  wsAssessment: { schema: 1, writing: { source: writingSource.fingerprint, generation: 1, request: null, draft: null,
    confirmation: { marks, teacherId: "t", at: "2026-01-01T00:00:00.000Z" }, history: [] } },
});
assert.equal(approved.filter((row) => row.skill === "Writing").length, RUB_V2.writing.length);
assert.equal(finalEvidence({ core: {}, reading: {}, listening: {} } as Summary, writingState, {}).length, 0);

const profileState = {
  v: 1, section: "done",
  items: {
    w1: { id: "w1", type: "writing", skill: "writing", level: "B2", band: 1, topic_en: "email", topic_ru: "письмо",
      prompt_en: "Write", prompt_ru: "Напишите", min_words: 50, max_words: 120, time_min: 20, expects: [], points: ["one"] },
    s1: { id: "s1", type: "speaking", skill: "speaking", level: "B2", band: 1, topic_en: "travel", topic_ru: "путешествие",
      intro_ru: "Ответьте", expects: [], questions: [{ q: "Where did you go?", prep_sec: 10, speak_sec: 60 }] },
  },
  core: [], answers: {}, reading: [], listening: [], rdone: [], ldone: [], plays: {},
  writing: { id: "w1", text: "I agree because it helps." },
  speaking: { id: "s1", rec: { "1": "clip" } },
} as unknown as PState;
const confirmed = (source: string, marks: Record<string, number>, comments: Record<string, string>) => ({
  source, generation: 1, request: null, draft: null,
  confirmation: { marks, comments, teacherId: "t", at: "2026-01-01T00:00:00.000Z" }, history: [],
});
const writingMarks = { content: 5, achievement: 5, organisation: 4, language: 4 };
const speakingMarks = { grammar: 5, vocabulary: 5, discourse: 4, pronunciation: 4 };
const writingProfile = wsAssessmentSource(profileState, "writing", RUB_V2);
const speakingProfile = wsAssessmentSource(profileState, "speaking", RUB_V2);
const profileSummary = {
  core: { B1: { grammar: [32, 37], vocabulary: [0, 0] } },
  coreStep: 7, vstep: 8, readStep: 8, listenStep: 8,
  reading: { B1: [12, 12], C1: [6, 8] }, listening: { B1: [10, 12], C1: [5, 8] },
  v6: { topics: [
    { id: "iq", name: "Косвенные вопросы", nameEn: "Indirect questions", level: "B1", verdict: "gap", n: 2, c: 0 },
    { id: "cmp", name: "Сравнения", nameEn: "Comparisons", level: "B2", verdict: "part", n: 2, c: 1 },
    { id: "cond", name: "Условные", nameEn: "Conditionals", level: "B2", verdict: "own", n: 2, c: 2 },
  ], base: [] },
  vweak: ["Фразовые глаголы"],
} as unknown as Summary;
const profileReview = {
  writingTeacherNotes: { w1: "секрет учителя" },
  speakingTeacherNotes: { s1: "личная заметка" },
  wsAssessment: {
    schema: 1,
    writing: confirmed(writingProfile.fingerprint!, writingMarks, { content: "Пункты письма раскрыты." }),
    speaking: confirmed(speakingProfile.fingerprint!, speakingMarks, { grammar: "Формы в речи держатся." }),
  },
};
const brief = finalBrief(profileSummary, profileState, profileReview, "ru");
assert.equal(brief.level, "B2+");
assert.deepEqual(brief.skills.map(({ id, level }) => [id, level]), [
  ["grammar", "B2+"], ["vocabulary", "C1"], ["reading", "C1"], ["listening", "C1"], ["writing", "B2"], ["speaking", "B2"],
]);
assert.deepEqual(brief.grammar.review, ["Косвенные вопросы · B1", "Сравнения · B2"]);
assert.deepEqual(brief.grammar.strong, ["Условные · B2"]);
assert.deepEqual(brief.vocabularyReview, ["Фразовые глаголы"]);
const payload = JSON.stringify(briefForModel(brief, "ru"));
assert.doesNotMatch(payload, /32\/37|секрет учителя|личная заметка/);
assert.match(payload, /Пункты письма раскрыты/);
const prose = {
  unevenness: "Модель ошибочно пишет B1, но пассив уже собран.",
  grammarStrengths: "Условные предложения держатся.",
  grammarWeaknesses: "Косвенные вопросы и сравнения ещё не устойчивы.",
  grammarRecommendation: "Восполни пробелы по косвенным вопросам и сравнениям.",
  vocabulary: "Запас широкий, но пассивный.",
  vocabularyRecommendation: "Выводи фразовые глаголы в речь.",
  reading: "Тексты высокого уровня читаются уверенно.",
  readingRecommendation: "Продолжай читать тексты этого уровня и пересказывать их.",
  listening: "На слух держится высокий уровень.",
  listeningRecommendation: "Слушай развёрнутые интервью и пересказывай их вслух.",
  writingWorks: "Содержание и задача раскрыты.",
  writingNext: "Свяжи абзацы явными переходами.",
  speakingWorks: "Грамматика в речи устойчивая.",
  speakingNext: "Тренируй связки между идеями.",
  overall: "Начни с косвенных вопросов и вывода пассива в письмо и речь.",
};
const summary = parseFinalSummary(JSON.stringify({ ...prose, level: "B1" }), { lang: "ru", brief });
assert.equal(summary.level, "B2+");
assert.match(summary.comment, /Сводка\nТвой уровень — B2\+\./);
assert.match(summary.comment, /Грамматика — B2\+/);
assert.match(summary.comment, /Чтение — C1/);
assert.match(summary.comment, /Чтение и аудирование выше письма и говорения/);
assert.match(summary.comment, /Косвенные вопросы · B1/);
assert.match(summary.comment, /Содержание 5\/5 — Пункты письма раскрыты/);
assert.match(summary.comment, /Грамматика 5\/5 — Формы в речи держатся/);
assert.match(summary.comment, /Общая рекомендация/);
assert.doesNotMatch(summary.comment, /32\/37|12\/12|секрет учителя/);
assert.equal(composeFinalComment(brief, prose, "ru"), summary.comment);
assert.throws(() => parseFinalSummary(JSON.stringify({ ...prose, overall: "" }), { lang: "ru", brief }));

