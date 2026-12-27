import { interimAnswers, practicalAnswer, reviewState, theoryDraftSchema, verifiedPoints } from "../src/lib/checkpoints/revisions";
import { checkpointOutcome, checkpointPercent, checkpointReportStats } from "../src/lib/checkpoints/report";
import { sentenceBank, sentenceOrder } from "../src/lib/checkpoints/sentence";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkpointTopicHint } from "../src/lib/checkpoints/topic-hints";
import { CheckpointTaskError, checkpointCards, checkpointKind, checkpointResult, checkpointTeacherRejected, checkpointMistakes, checkpointTopicMistakes, checkpointTopicGroups, checkpointQuestionTopics, checkpointRecommendation, checkpointStatus, importCheckpoint, matchesCheckpointTemplate, pointMark, studentCards, validateDefinition } from "../src/lib/checkpoints/definition";
import { amendNote, mergeNoteReview } from "../src/lib/checkpoints/notes";
import { addCheckpointCoaching, adviceLevel, missingCoaching } from "../src/lib/checkpoints/language";
import { adjusted, checkpointFeedback, feedbackRequest, studentFeedback, feedbackPriorities, needsManualReason } from "../src/lib/checkpoints/feedback";
import { type CheckpointEdit, checkpointRecommendationBreakdown, revisedCheckpointReview, checkpointAnnotations, checkpointLanguagePrompts, checkpointQuote, checkpointTaskReview } from "../src/lib/checkpoints/language";
import { checkpointAssignmentSettings, formatCheckpointDueDate } from "../src/lib/checkpoints/settings";
import { normalize, scrubWithMap } from "../src/lib/ai/check-core";
import { cleanOpts, parseImport } from "../src/lib/tasks/import-json";
import { videoEmbed } from "../src/lib/tasks/parse";

// An older deployment must not claim, replace or score a new checkpoint.
assert(!["entry", "slice", "final"].includes(checkpointKind));
assert(Object.values(checkpointStatus).every(status => !["assigned", "review", "done"].includes(status)));

const sentenceDefinition = validateDefinition({ version: 1, title: "Word order", level: "B2", stages: [
  { title: "Check", graded: true, hints: false, tasks: [
    { type: "sentence", title: "Build each sentence", content: "Go go right_now.\nWe left yesterday." },
  ] },
] });
const [sentenceCard] = checkpointCards(sentenceDefinition);
const [publicSentenceCard] = studentCards(sentenceDefinition);
const firstSentence = sentenceCard.items[0];
assert.deepEqual([...publicSentenceCard.items[0].sentence!].sort(), ["Go", "go", "right now."].sort());
assert(!("accepted" in publicSentenceCard.items[0]));
assert.deepEqual(sentenceBank(["Go", "go", "right now.", "go"], "example"),
  sentenceBank(["go", "right now.", "Go", "go"], "example"));
const used = new Set<number>();
const order = ["Go", "go", "right now."].map(word => {
  const index = firstSentence.sentence!.findIndex((token, index) => token === word && !used.has(index));
  used.add(index);
  return index;
});
const sentenceAnswers = (order: number[]) => ({ [firstSentence.id]: { value: JSON.stringify(order), unknown: false } });
assert.equal(checkpointResult(sentenceDefinition, sentenceAnswers(order)).correct, 1);
assert.equal(checkpointResult(sentenceDefinition, sentenceAnswers(order.slice(0, 2))).correct, 0);
assert.equal(checkpointResult(sentenceDefinition, sentenceAnswers([...order].reverse())).correct, 0);
assert.equal(checkpointResult(sentenceDefinition, sentenceAnswers(order)).rows[0].value, "Go go right now.");
assert.equal(sentenceOrder("[1,1]", 3), null);
assert.equal(sentenceOrder("[5]", 3), null);
assert.equal(sentenceOrder("{}", 3), null);
const malformed = { title: "Check", tasks: [
  { type: "note", content: "Teacher only" },
  { type: "sentence", content: "Alone" },
] };
assert.throws(() => importCheckpoint(JSON.stringify(malformed)), /Задание №2 в файле.*Строка 1.*от 2 до 200/);
assert.throws(() => importCheckpoint(JSON.stringify({ tasks: [{ type: "sentence", content: [] }] })),
  /Задание №1 в файле.*content должно быть строкой/);
assert.throws(() => importCheckpoint(JSON.stringify({ tasks: [{ type: "letters", content: "A" }] })),
  /Задание №1 в файле.*Тип «letters» не поддерживается/);
assert.throws(() => importCheckpoint(JSON.stringify({ tasks: [{ type: "typo", content: "A" }] })),
  /Задание №1 в файле.*поле type/);
assert.throws(() => importCheckpoint('{ "tasks": ['), /Ошибка синтаксиса JSON/);
assert.throws(() => importCheckpoint("\n\n```json\n{ invalid }\n```"), /Строка 4, столбец 3/);
const longSentence = "word ".repeat(110) + "last.";
assert.throws(() => importCheckpoint(JSON.stringify({ tasks: [{ type: "sentence", content: Array(100).fill(longSentence).join("\n") }] })),
  /Задание №1 в файле.*поле content до 50000 символов/);

const expanded = validateDefinition({ version: 1, title: "Mixed checkpoint", level: "B2", stages: [
  { title: "Check", graded: true, hints: false, tasks: [
    { type: "drag", title: "Complete", content: "We [stay] here.\nThey [go] there." },
    { type: "columns", title: "Groups", content: "Animals: cat, dog\nPlaces: port" },
    { type: "textorder", title: "Order", content: "Alpha.\nMiddle.\nOmega.", fixed: [1] },
    { type: "mark", title: "Mark", content: "I [always] walk [slowly]." },
    { type: "mark", title: "Explore", content: "Practice marking words." },
    { type: "dictation", title: "Listen", content: "Hidden dictation key." },
    { type: "crossword", title: "Crossword", content: "cat — A pet\ntea — A drink" },
    { type: "image", title: "Image", content: "", media: { urls: ["https://example.invalid/test.png"] } },
    { type: "video", title: "Video", content: "", media: { urls: ["https://example.invalid/test.mp4"] } },
    { type: "audio", title: "Audio", content: "", media: { urls: ["https://example.invalid/test.mp3"], script: "PRIVATE MEDIA NOTES", showScript: false } },
    { type: "wordset", title: "Study", content: "traffic — движение — Heavy traffic" },
    { type: "vocab", title: "Vocabulary", content: "sometimes, rarely" },
    { type: "link", title: "Reference", content: "", media: { urls: ["https://example.invalid/"] } },
  ] },
] });
const marked = (text: string) => studentCards({ ...expanded, stages: [{
  ...expanded.stages[0], tasks: [{ type: "mark", title: "", content: text }],
}] })[0].items[0].mark;
assert.deepEqual(marked("I [always walk] slowly."), marked("I always walk slowly."));
assert.deepEqual(marked("I [always,] slowly."), marked("I always, slowly."));
assert.deepEqual(marked("a[walk]ing"), marked("awalking"));
assert.deepEqual(marked("[well]-known and [don't][stop]."), marked("well-known and don'tstop."));

const expandedCards = checkpointCards(expanded);
const publicExpanded = studentCards(expanded);
assert(!JSON.stringify(publicExpanded).includes("Hidden dictation key."));
assert(!JSON.stringify(publicExpanded).includes("PRIVATE MEDIA NOTES"));
assert(publicExpanded.every(card => card.items.every(item => !("accepted" in item) && !("targets" in item))));
assert(publicExpanded.slice(-6).every(card => card.items.length === 0 && !card.graded && card.number === -1));
assert.equal(publicExpanded[4].graded, false);
assert.deepEqual([...publicExpanded[0].dragBank!].sort(), ["go", "stay"]);
assert.equal(publicExpanded[2].items[0].sentence?.[1], "Middle.");
const expandedAnswers = Object.fromEntries(expandedCards.flatMap(card => card.items.map(item => {
  let value = item.accepted?.[0] ?? "";
  if (item.order) value = JSON.stringify(value.split("\n").map(line => item.sentence!.indexOf(line)));
  if (item.mark) value = JSON.stringify(item.targets);
  return [item.id, { value, unknown: false }];
})));
const expandedGrade = checkpointResult(expanded, expandedAnswers);
assert.deepEqual([expandedGrade.correct, expandedGrade.total, expandedGrade.pending], [10, 10, 0]);
assert.equal(checkpointResult(expanded, { "0:3:0": { value: "[0,1,3]", unknown: false } }).correct, 0);
assert.throws(() => validateDefinition({ ...expanded, stages: [{ ...expanded.stages[0], tasks: [
  { type: "link", title: "Unsafe", content: "", media: { urls: ["javascript:alert(1)"] } },
] }] }));
const mixedImport = importCheckpoint(JSON.stringify({ title: "Mixed", tasks: [
  { type: "drag", content: "Try [this]." },
  { type: "columns", content: "Animals: cat\nPlaces: port" },
  { type: "textorder", content: "Alpha.\nMiddle.\nOmega.", fixed: [2] },
  { type: "mark", content: "We [usually] go." },
  { type: "dictation", content: "Check it.", audio: ["https://example.invalid/dictation.mp3"] },
  { type: "crossword", content: "cat — A pet\ntea — A drink" },
  { type: "image", images: ["https://example.invalid/photo.png", { src: "https://example.invalid/photo2.png" }] },
  { type: "video", src: "https://example.invalid/test.mp4" },
  { type: "audio", url: "https://example.invalid/test.mp3" },
  { type: "wordset", content: "traffic — движение — Heavy traffic" },
  { type: "vocab", content: "sometimes, rarely" },
  { type: "link", options: { url: "https://example.invalid/", label: "Reference" } },
] }));
assert.equal(mixedImport.stages[0].tasks.length, 12);
const bounds = { start: 817, end: 827 };
const externalPage = "https://example.invalid/series/episode";
assert.deepEqual(videoEmbed(externalPage, bounds), { kind: "external", timing: "manual", src: externalPage });
assert.equal(videoEmbed("https://example.invalid/?url=https://youtu.be/0123456789A")?.kind, "external");
assert.equal(videoEmbed("javascript:alert(1)"), null);
assert.equal(videoEmbed("https://example.invalid/test.mp4?token=sample#old", bounds)?.src,
  "https://example.invalid/test.mp4?token=sample#t=817,827");
assert.equal(videoEmbed("/api/files/2026/01/video.webm", bounds)?.src, "/api/files/2026/01/video.webm#t=817,827");
const youtube = videoEmbed("https://www.youtube.com/watch?feature=shared&v=0123456789A", bounds);
assert.equal(youtube?.src, "https://www.youtube-nocookie.com/embed/0123456789A?rel=0&start=817&end=827");
assert.equal(videoEmbed("https://rutube.ru/play/embed/abc123/?p=test", bounds)?.src,
  "https://rutube.ru/play/embed/abc123?p=test&t=817&stopTime=827");
assert.equal(videoEmbed("https://rutube.ru/video/private/abc123/?p=CaseSensitive", bounds)?.src,
  "https://rutube.ru/play/embed/abc123?p=CaseSensitive&t=817&stopTime=827");
assert.equal(videoEmbed("https://vkvideo.ru/video-42_20", bounds)?.timing, "start");
assert.equal(videoEmbed("https://vk.com/video_ext.php?oid=-42&id=20&hash=example", bounds)?.src,
  "https://vk.com/video_ext.php?oid=-42&id=20&hash=example&t=13m37s");
assert.equal(videoEmbed("https://drive.google.com/file/d/example/view", bounds)?.src,
  "https://drive.google.com/file/d/example/preview");
const publicImport = importCheckpoint(JSON.stringify({ tasks: [
  { type: "drag", content: "Try [this]." },
  { type: "image", src: "https://example.invalid/private.png", options: { teacherOnly: true } },
] }));
assert.equal(publicImport.stages[0].tasks.length, 1);
assert.equal(mixedImport.stages[0].tasks[6].media?.urls.length, 2);
assert.deepEqual(mixedImport.stages[0].tasks[4].media?.urls, ["https://example.invalid/dictation.mp3"]);
assert.equal(mixedImport.stages[0].tasks[11].media?.label, "Reference");
assert.deepEqual(mixedImport.stages[0].tasks[2].fixed, [1]);
assert.throws(() => importCheckpoint(JSON.stringify({ tasks: [
  { type: "drag", content: "Try [this]." }, { type: "link", url: "javascript:alert(1)" },
] })), /Задание №2 в файле.*ссылку HTTPS/);
const single = importCheckpoint(JSON.stringify({ title: "Short checkpoint", tasks: [
  { type: "gap", title: "Fill in", topic: "Verb forms", nonum: true, content: "She [is/'s] here and they [are] ready." },
  { type: "open", title: "Write it", content: "Say it in your own words.", teacherKey: "PRIVATE EXAMPLE" },
]}));
assert.equal(single.stages[0].graded, true);
const publicCards = JSON.stringify(studentCards(single));
assert(!publicCards.includes("accepted") && !publicCards.includes("PRIVATE EXAMPLE") && !publicCards.includes("'s"));
const [gapCard] = studentCards(single);
assert.equal(gapCard.type, "gap");
assert.equal(gapCard.nonum, true);
assert.equal(studentCards(single)[1].nonum, undefined);
assert.equal(studentCards(validateDefinition(JSON.parse(JSON.stringify(single))))[0].nonum, true);
const lessonImport = parseImport(JSON.stringify({ tasks: [{ type: "test", content: "Question\nOne*\nTwo", nonum: true }] }));
assert.equal(cleanOpts(lessonImport?.units[0].lessons[0].tasks[0].options, "test").nonum, true);
assert.deepEqual(gapCard.lines?.flat().map(part => part.id ?? part.text),
  ["She ", "0:0:0", " here and they ", "0:0:1", " ready."]);
const answers = {
  "0:0:0": { value: "IS.", unknown: false, first: "was" },
  "0:0:1": { value: "", unknown: true },
  "0:1:0": { value: "An equivalent answer", unknown: false },
};
const pending = checkpointResult(single, answers);
assert.deepEqual([pending.correct, pending.total, pending.pending], [1, 3, 1]);
assert.equal(pending.rows[0].first, "was");
assert.equal(pending.rows[1].unknown, true);
assert.equal(pending.rows[1].right, false);
const confirmed = checkpointResult(single, answers, { "0:1:0": true });
assert.deepEqual([confirmed.correct, confirmed.total, confirmed.pending], [2, 3, 0]);
assert.deepEqual(confirmed.topics, [{ topic: "Verb forms", correct: 1, total: 2 }]);
const questionDefinition = { ...single, subtopic: "General sense" };
const questionReview = checkpointResult(questionDefinition, answers, { "0:1:0": { score: 2, max: 4 } });
assert.deepEqual(checkpointQuestionTopics(questionReview.rows), [
  { topic: "Verb forms", assigned: 2, correct: 1, pending: 0 },
  { topic: "General sense", assigned: 1, correct: 0, pending: 0 },
]);
assert.deepEqual([questionReview.correct, questionReview.total], [3, 6]);
assert.deepEqual(checkpointQuestionTopics(checkpointResult(questionDefinition, answers).rows).at(-1),
  { topic: "General sense", assigned: 1, correct: 0, pending: 1 });
assert.deepEqual([checkpointRecommendation(6.99, 10), checkpointRecommendation(7, 10), checkpointRecommendation(0, 0)],
  ["retake", "passed", null]);
assert.deepEqual([checkpointRecommendation(8, 10, 85), checkpointRecommendation(8.5, 10, 85),
  checkpointRecommendation(0, 10, null)], ["retake", "passed", null]);
assert(checkpointAssignmentSettings.safeParse({ dueDate: "2028-02-29", passPercent: null }).success);
assert(!checkpointAssignmentSettings.safeParse({ dueDate: "2027-02-29", passPercent: 70 }).success);
assert(!checkpointAssignmentSettings.safeParse({ dueDate: "2027-03-01", passPercent: 101 }).success);
assert.equal(formatCheckpointDueDate("2028-02-29", "en"), "29 February 2028");

const production = importCheckpoint(JSON.stringify({ title: "Production", level: "B2", tasks: [
  { type: "record", part: "Warm-up", content: "Try a short recorded answer." },
  { type: "essay", part: "Check your skills", content: "Write your opinion.", topic: "Writing" },
  { type: "record", part: "Check your skills", content: "Record a short summary.", topic: "Speaking", teacherKey: "PRIVATE VOICE KEY" },
  { type: "test", part: "Check your skills", content: "Which?\nOne*\nTwo" },
] }));
assert.equal(studentCards(production)[2].type, "record");
assert(!JSON.stringify(studentCards(production)).includes("PRIVATE VOICE KEY"));
const productionAnswers = {
  "0:0:0": { value: "", unknown: false, recording: "practice.webm" },
  "1:0:0": { value: "Something happened.", unknown: false },
  "1:1:0": { value: "", unknown: false, recording: "spoken.webm" },
  "1:2:0": { value: "One", unknown: false },
};
assert.equal(checkpointResult(production, productionAnswers).pending, 3);
const custom = checkpointResult(production, productionAnswers, {
  "0:0:0": { score: 0.1, max: 0.5 }, "1:0:0": { score: 8, max: 10 }, "1:1:0": { score: 2, max: 3 },
});
assert.deepEqual([custom.correct, custom.total, custom.pending], [11, 14, 0]);
assert.deepEqual(custom.rows.map(row => [row.score, row.max, row.answered]), [[0.1, 0.5, true], [8, 10, true], [2, 3, true], [1, 1, true]]);
// A zero mark is still an approved attempt. Warm-ups, theory, unanswered and ungraded items cannot be retried.
assert.deepEqual(custom.rows.map(practicalAnswer), [false, true, true, false]);
assert(practicalAnswer({ ...custom.rows[1], score: 0 }));
assert(!practicalAnswer({ ...custom.rows[1], answered: false }));
assert(!practicalAnswer({ ...custom.rows[1], score: null }));
assert(!practicalAnswer({ ...custom.rows[1], manual: false }));
assert.deepEqual(custom.topics.map(topic => [topic.topic, topic.correct, topic.total]), [["Writing", 8, 10], ["Speaking", 2, 3]]);
assert.equal(checkpointResult(production, {}, { "1:1:0": { score: 0, max: 3 } }).total, 5);
assert(!pointMark.safeParse({ score: 11, max: 10 }).success);
assert(!pointMark.safeParse({ score: 0, max: 0 }).success);
assert(!pointMark.safeParse({ score: 0.001, max: 1 }).success);
assert(pointMark.safeParse({ score: 0.29, max: 0.53 }).success);
const text = "He go by bus. Its fine. Wodrs.";
const filtered = normalize({ edits: [
  { original: "He go", corrected: "He goes", category: "grammar" },
  { original: "Its", corrected: "It's", category: "grammar" },
  { original: "Wodrs", corrected: "Words", category: "spelling" },
  { original: "fine", corrected: "okay", category: "other" },
  { original: "not in the response", corrected: "made up", category: "vocabulary" },
] }, { student_text: text, level: "B2", task_type: "essay" }, checkpointLanguagePrompts("ru").categories);
assert.deepEqual(checkpointAnnotations(filtered.result.edits, text, true).map(edit => [edit.category, edit.original]), [["grammar", "He go"]]);
assert.deepEqual(checkpointAnnotations(filtered.result.edits, text).map(edit => edit.category), ["grammar", "punctuation", "spelling"]);
const optionalThat = "I don't think that they can guarantee it.";
const optional = normalize({ edits: [
  { original: "think that they", corrected: "think they", category: "grammar" },
] }, { student_text: optionalThat, level: "B2", task_type: "essay" });
assert.deepEqual(checkpointAnnotations(optional.result.edits, optionalThat), []);
const prompt = "Give one objection. Use one reporting passive construction.";
const evidence = "People often say that the app helps. I don't think it can guarantee sleep.";
const requirements = [
  { instruction: "Give one objection.", status: "met", evidence: "I don't think it can guarantee sleep.", explanation: "Есть возражение.", max: 1, deduction: 0 },
  { instruction: "Use one reporting passive construction.", status: "missing", evidence: "People often say that the app helps.", explanation: "Употреблена активная конструкция.", max: 2, deduction: 2 },
];
assert.deepEqual(checkpointTaskReview({ requirements }, prompt, evidence, 3), { requirements, max: 3, score: 1 });
assert.deepEqual(checkpointTaskReview({ requirements }, prompt, evidence, 4)?.requirements.map(row => [row.max, row.deduction]),
  [[1.33, 0], [2.67, 2.67]]);
assert.equal(checkpointTaskReview({ requirements: [{ ...requirements[0], evidence: "Made up quote." }] }, prompt, evidence), null);
assert.equal(checkpointTaskReview({ requirements }, prompt, evidence, 0.01), null);
assert.equal(checkpointTaskReview({ requirements: [
  { ...requirements[0], status: "partial", deduction: 0.5 },
] }, prompt, evidence, 0.01), null);
const writingPrompt = "Question the claim. Give a personal example. Use a reporting passive.";
const writingAnswer = "I don’t think it guarantees anything. For example, I sometimes wake up tired.";
const writingRequirements = [
  { instruction: "Question the claim.", status: "met", evidence: "I don't think it guarantees anything.", explanation: "Есть возражение.", max: 0.33, deduction: 0 },
  { instruction: "Give a personal example.", status: "partial", evidence: "I sometimes wake up tired.", explanation: "Есть наблюдение, но связь можно уточнить.", max: 0.33, deduction: 0.11 },
  { instruction: "Use a reporting passive.", status: "missing", evidence: "", explanation: "Форма отсутствует.", max: 0.33, deduction: 0.12 },
];
const writingReview = checkpointTaskReview({ requirements: writingRequirements }, writingPrompt, writingAnswer, 1);
assert.ok(writingReview);
assert.deepEqual([writingReview.max, writingReview.score], [1, 0.56]);
assert.deepEqual(writingReview.requirements.map(row => [row.max, row.deduction]), [[0.34, 0], [0.33, 0.11], [0.33, 0.33]]);
const quote = (phrase: string) => checkpointQuote(phrase, writingAnswer, scrubWithMap(writingAnswer));
assert.equal(quote(writingRequirements[0].evidence), "I don’t think it guarantees anything.");
assert.equal(quote("I don't think it guarantees better sleep."), undefined);
{

// A missing structure and an unrelated agreement error are distinct.
const taskAnswer = "Well, it appear to help. It appear to work.";
const taskPrompt = "Reply to a friend. Use a reporting passive.";
const task = checkpointTaskReview({ requirements: [
  { instruction: "Reply to a friend.", evidence: taskAnswer, status: "met", explanation: "Yes", max: 8, deduction: 0 },
  { instruction: "Use a reporting passive.", evidence: "", status: "missing", explanation: "Omitted", max: 2, deduction: 2 },
] }, taskPrompt, taskAnswer)!;
const agreement = { start: 6, end: 15, original: "it appear", corrected: "it appears", category: "grammar", kind: "error",
  criterion: "grammar", part: 0, explanation: "Agreement" } as const;
const second = { ...agreement, original: "It appear", start: 25, end: 34 };
const breakdown = checkpointRecommendationBreakdown(task, [agreement, agreement, { ...second, kind: "suggestion" },
  { ...second, decision: "dismissed" }, { ...second, category: "transcription" }], taskAnswer);
assert.deepEqual([breakdown.score, breakdown.count, breakdown.deduction, breakdown.unresolved], [7.5, 1, 0.5, false]);
assert.equal(checkpointRecommendationBreakdown(task, [agreement, second], taskAnswer).score, 7.5);
assert.equal(checkpointRecommendationBreakdown(task, [agreement, second], taskAnswer, { rate: 5, decisions: { 1: "repeat" } }).score, 7.5);
assert.equal(checkpointRecommendationBreakdown(task, [agreement], taskAnswer, { rate: 0, decisions: {} }).score, 8);
assert.equal(checkpointRecommendationBreakdown(task, [agreement, second, { ...second, start: 28, original: "appear" }],
  taskAnswer, { rate: 10, decisions: {}, groups: { 1: 1, 2: 2 } }).score, 6);
assert.equal(checkpointRecommendationBreakdown({ ...task, score: 0.1 }, [agreement], taskAnswer).score, 0);
const overlap = { ...task, requirements: [task.requirements[0], { ...task.requirements[1], evidence: taskAnswer }] };
assert.ok(checkpointRecommendationBreakdown(overlap, [agreement], taskAnswer).unresolved);
assert.equal(checkpointRecommendationBreakdown(overlap, [agreement], taskAnswer, { rate: 5, decisions: { 0: "covered" } }).score, 8);
// A wrong negative flag from the model must not disable explicit grammar requirements.
const misplaced = "It is said be useful.";
const attempted = { ...task, score: 9, requirements: [task.requirements[0], { ...task.requirements[1],
  status: "partial" as const, deduction: 1, grammarTarget: false, evidence: misplaced }] };
const passiveError = { ...agreement, original: "said be", corrected: "said to be", start: 6, end: 13 };
assert.ok(checkpointRecommendationBreakdown(attempted, [passiveError], misplaced).unresolved);
assert.equal(checkpointRecommendationBreakdown(attempted, [passiveError], misplaced, { rate: 5, decisions: { 0: "covered" } }).score, 9);
const revised = (patch: Partial<typeof task.requirements[number]>, rate = 5, confirmed = true) => revisedCheckpointReview(
  { confirmed, taskReview: task, draft: [agreement] },
  { requirements: [{ ...task.requirements[0], ...patch }, task.requirements[1]], score: 999 },
  { rate, decisions: {} }, taskPrompt, taskAnswer);
assert.equal(revised({ status: "partial", deduction: 0.75, explanation: "Revised" })?.taskReview.score, 7.25);
assert.equal(revised({ status: "missing", evidence: "" })?.taskReview.score, 0);
assert.equal(revised({ status: "partial", deduction: 8 }), undefined);
assert.equal(revised({ max: 10 }), undefined);
assert.equal(revised({ evidence: "Invented" }), undefined);
assert.equal(revised({ instruction: "Invented" }), undefined);
assert.equal(revised({}, 100), undefined);
assert.equal(revised({}, 5, false), undefined);
}
{
  const source = "He work. She like. It seem. I enjoy read. Big rain. False friends. " +
    "Wether. Wether. However I agree. Teh. Suggestion. Draft.";
  function note(original: string, corrected: string, category: CheckpointEdit["category"], from = 0): CheckpointEdit {
    const start = source.indexOf(original, from);
    assert.ok(start >= 0);
    return { part: 0, start, end: start + original.length, original, corrected, category, criterion: category!,
      explanation: "Check " + corrected, kind: "error" };
  }
  const task = checkpointTaskReview({ requirements: [
    { instruction: "Tell a story.", evidence: "He work.", status: "met", explanation: "Done.", max: 10, deduction: 0 },
  ] }, "Tell a story.", source)!;
  const draft: CheckpointEdit[] = [
    note("He work", "He works", "grammar"), note("like", "likes", "grammar"), note("It seem", "It seems", "grammar"),
    note("enjoy read", "enjoy reading", "grammar"), note("Big rain", "Heavy rain", "collocation"),
    { ...note("False friends", "Real friends", "vocabulary"), severity: "material" },
    note("Wether", "Weather", "spelling"), note("Wether", "Weather", "spelling", source.indexOf("Wether") + 1),
    note("However I", "However, I", "punctuation"), { ...note("Teh", "The", "spelling"), typo: true },
    { ...note("Suggestion", "Alternative", "vocabulary"), kind: "suggestion" },
    { ...note("Draft", "Hidden", "grammar"), decision: "dismissed", explanation: "PRIVATE" },
  ];
  const score = checkpointRecommendationBreakdown(task, draft, source);
  assert.deepEqual(score.entries.map(e => e.deduction), [0.5, 0, 0, 0.25, 0.25, 0.25, 0.1, 0, 0.05, 0]);
  assert.deepEqual(score.entries.map(e => e.repeatOf).filter(x => x !== undefined), [0, 0, 6]);
  assert.deepEqual([score.count, score.score], [6, 8.6]);
  assert.equal(checkpointRecommendationBreakdown(task, draft, source, undefined, true).score, 8.75);
  assert.equal(score.entries[5].severity, "?");
  assert.equal(checkpointRecommendationBreakdown(task, draft, source, { rate: 5, decisions: {}, gross: { 5: true } }).score, 8.35);
  const forced = checkpointRecommendationBreakdown(task, draft, source, {
    rate: 5, decisions: {}, groups: { 2: 2, 3: 0 }, gross: { 0: false, 5: false },
  });
  assert.equal(forced.entries[3].repeatOf, 0);
  assert.equal(forced.entries[0].rate, 2.5);
  assert.equal(forced.entries[5].rate, 2.5);
  assert.equal(forced.entries[2].deduction, 0.5);
  const capped = checkpointRecommendationBreakdown(task, draft, source, { rate: 5, decisions: {}, groups: { 1: 1, 2: 2 } });
  assert.equal(capped.score, 8);
  assert.equal(capped.entries.reduce((n, entry) => n + Math.round(100 * entry.deduction), 0), 200);
  for (const groups of [{ 1: 8 }, { 4: 0 }, { 2: 1 }, { 1: 0 }]) {
    const decisions = groups[1] === 0 ? { 0: "ignore" } : {};
    assert.equal(revisedCheckpointReview({ draft, taskReview: task, confirmed: true }, task,
      { rate: 5, decisions, groups }, "Tell a story.", source), undefined);
  }
  const request = { useReview: true, comment: "Good", advice: "Review agreement" };
  const language = { confirmed: true, rawTranscript: "PRIVATE", transcript: source, draft, taskReview: task };
  const feedback = checkpointFeedback(request, language, source, false)!;
  assert.equal(feedback.notes.length, 11);
  assert.equal(feedback.notes[1].repeatOf, 1);
  assert.equal(feedback.notes[9].reason, "typo");
  assert.equal(feedback.recommended, 8.6);
  assert.equal(adjusted({ score: 8.6, max: 10 }, feedback), false);
  assert.equal(adjusted({ score: 9, max: 10 }, feedback), true);
  assert.doesNotMatch(JSON.stringify(feedback), /PRIVATE|Hidden|rawTranscript|grammarTarget|decisions/);
  assert.equal(checkpointFeedback(request, { ...language, confirmed: false }, source, false), null);
  const spoken = checkpointFeedback(request, language, "", true)!;
  assert.equal(spoken.notes.length, 7);
  assert.equal(spoken.text, source);
  assert.equal(spoken.recommended, 8.75);
  const caseEdits = ["polish", "Polish"].map((original, i) => ({ ...draft[6], original,
    corrected: i === 0 ? "Polish" : "polish", start: i * 7, end: i * 7 + 6 }));
  assert.equal(checkpointRecommendationBreakdown(task, caseEdits, "polish Polish").count, 2);
  const raw = { edits: [{ original: "Teh", corrected: "The", type: "error", category: "spelling", rule: "typo" }] };
  const input = { student_text: source, level: "B2", task_type: "essay" as const };
  assert.equal(normalize(raw, input).result.edits[0].checkpointRule, undefined);
  assert.equal(checkpointAnnotations(normalize(raw, input, undefined, false, false, true).result.edits, source)[0].typo, true);
}

const originalNames = "Liam agreed. Nora disagreed. Liam reported it. Nora reported it.";
const maskedNames = scrubWithMap(originalNames, ["Liam", "Nora"]);
assert.equal(checkpointQuote("[имя] disagreed.", originalNames, maskedNames), "Nora disagreed.");
assert.equal(checkpointQuote("[имя] reported it.", originalNames, maskedNames), undefined);
assert.equal(checkpointQuote("мя] disagreed.", originalNames, maskedNames), undefined);
const adjacentNames = "Liam Nora Alex";
assert.equal(checkpointQuote("[имя] [имя]", adjacentNames, scrubWithMap(adjacentNames, ["Liam", "Nora", "Alex"])), undefined);
assert.throws(() => importCheckpoint(JSON.stringify({ title: "Broken", tasks: [
  { type: "test", title: "", content: "Question\nOne\nTwo" },
]})), /звёздочку в конце/);
const context = importCheckpoint(JSON.stringify({ title: "Context checkpoint", tasks: [
  { type: "info", content: "Read the instructions." },
  { type: "test", title: "Choose an article.", content: "*Ты навещаешь друга. *\n\nI’m going to ___ hospital.\n—\nthe*" },
]}));
const [, contextualQuestion] = studentCards(context);
assert.equal(contextualQuestion.testContext, "Ты навещаешь друга.");
assert.deepEqual(contextualQuestion.items, [{ id: "0:1:0", question: "I’m going to ___ hospital.", options: ["—", "the"] }]);
assert.equal(checkpointResult(context, { "0:1:0": { value: "the", unknown: false } }).correct, 1);
context.stages[0].tasks[1].content = "*Ты навещаешь друга. *\n\nI’m going to ___ hospital.\n—*\nthe*";
assert.throws(() => validateDefinition(context), error => error instanceof CheckpointTaskError
  && error.stageIndex === 0 && error.taskIndex === 1 && /задание 1.*Отмечено несколько ответов/.test(error.message));
context.stages[0].tasks[1].content = "I’m going to ___ hospital.\n\n—\nthe*";
assert.throws(() => validateDefinition(context), /задание 1.*варианта сразу под вопросом/);
assert.throws(() => validateDefinition({ ...single, stages: [{ ...single.stages[0], graded: false }] }), /зачётное/);
assert.throws(() => importCheckpoint(JSON.stringify({ title: "Bad type", tasks: [
  { type: "unknown", content: "Question" },
]})));
const staged = importCheckpoint(JSON.stringify({ title: "Staged checkpoint", tasks: [
  { type: "test", part: "Warm-up", content: "Question\nOne*\nTwo", help: { grammar: "Rule" } },
  { type: "pairs", part: "Mixed", content: "either — or\nneither — nor" },
]}));
assert.deepEqual(staged.stages.map(stage => [stage.graded, stage.hints]), [[false, true], [true, false]]);
assert.equal(studentCards(staged)[0].help, "Rule");
assert.equal(checkpointResult(staged, {}).total, 2);
assert.equal(checkpointResult({ ...staged, stages: staged.stages.map(s => ({ ...s, graded: true })) }, {}).total, 3);
staged.stages[0].tasks[0].topic = "Practice only";
staged.stages[1].tasks[0].topic = "Pairing";
const practice = checkpointResult(staged, {
  "0:0:0": { value: "Two", unknown: false },
  "1:0:0": { value: "or", unknown: false },
  "1:0:1": { value: "nor", unknown: false },
});
assert.deepEqual(practice.rows.map(row => [row.graded, row.right, row.expected]),
  [[false, false, "One"], [true, true, "or"], [true, true, "nor"]]);
assert.deepEqual([practice.correct, practice.total, practice.pending], [2, 2, 0]);
assert.deepEqual(practice.topics, [{ topic: "Pairing", correct: 2, total: 2 }]);
const creditedPractice = checkpointResult(staged, { "0:0:0": { value: "Two", unknown: false } }, { "0:0:0": true });
assert.equal(creditedPractice.rows[0].right, true);
assert.deepEqual(checkpointQuestionTopics(practice.rows), [
  { topic: "Pairing", assigned: 2, correct: 2, pending: 0 },
]);
assert.equal(creditedPractice.correct, 0);
const repeatedStages = importCheckpoint(JSON.stringify({ title: "Repeated stages", tasks: [
  { type: "info", part: "Skills", title: "Before you start", content: "Try each question on your own first." },
  { type: "gap", part: "Skills", content: "She [is/'s] here and they [are] ready." },
  { type: "text", part: "Skills", content: "Read the next question carefully." },
  { type: "test", part: "Skills", content: "Question\nOne*\nTwo" },
  { type: "info", part: "Reminder", content: "Leave unknown answers blank." },
  { type: "test", part: "Skills", content: "Another question\nA*\nB" },
]}));
assert.deepEqual(studentCards(repeatedStages).map(card => [
  card.stageIndex, card.taskIndex, card.number, card.stageTotal, card.graded, card.items.map(item => item.id),
]), [
  [0, 0, -1, 2, false, []],
  [0, 1, 0, 2, true, ["0:1:0", "0:1:1"]],
  [0, 2, -1, 2, false, []],
  [0, 3, 1, 2, true, ["0:3:0"]],
  [1, 0, -1, 0, false, []],
  [2, 0, 0, 1, true, ["2:0:0"]],
]);
assert.equal(checkpointResult(repeatedStages, {}).total, 4);
const imported = importCheckpoint(JSON.stringify({ title: "Articles", level: "B1", subtopic: "Географические названия", tasks: [
  { type: "dropdown", title: "Choose an article", content: "We swam in [no article/the*] Black Sea.", topic: "Places" },
  { type: "transform", content: "Change the sentence | only → PRIVATE KEY" },
]}));
assert.equal(imported.subtopic, "Географические названия");
const template = { title: imported.title, topic: "Articles", definition: imported };
assert(matchesCheckpointTemplate(template, "B1 ГЕОГРАФИЧЕСКИЕ places"));
assert(!matchesCheckpointTemplate(template, "B2"));
assert(matchesCheckpointTemplate({ ...template, definition: { ...imported, subtopic: undefined } }, "B1"));
const [menu, transform] = studentCards(imported);
assert.deepEqual(menu.items[0].options, ["no article", "the"]);
assert.equal(transform.items[0].keyword, "only");
assert(!JSON.stringify([menu, transform]).includes("PRIVATE KEY"));
assert(!JSON.stringify([menu, transform]).includes("the*"));
const corrections = importCheckpoint(JSON.stringify({ title: "School fair", tasks: [
  { type: "errors", content: "The two [teacher/teachers*] have a plan.\nWe need four [childs|children].\nThe scissors [is|are] on the desk." },
  { type: "errors", content: "[hidden first*/hidden second*]", nonum: true },
]}));
const [findError, fallback] = studentCards(corrections);
assert.deepEqual(findError.items.map(item => item.id), ["0:0:0", "0:0:1", "0:0:2"]);
assert(findError.items.every(item => !item.options));
assert.deepEqual(findError.lines?.flat().map(part => "wrong" in part ? part.wrong : undefined).filter(Boolean),
  ["teacher", "childs", "is"]);
assert.equal(fallback.nonum, true);
assert(!JSON.stringify([findError, fallback]).includes("teachers"));
assert(!JSON.stringify([findError, fallback]).includes("children"));
assert(!JSON.stringify([findError, fallback]).includes("hidden "));
const corrected = checkpointResult(corrections, {
  "0:0:0": { value: " teachers ", first: "teachs", unknown: false },
  "0:0:1": { value: "child", unknown: false },
});
assert.equal(corrected.correct, 1);
assert.equal(corrected.total, 4);
assert.deepEqual(corrected.rows.map(row => row.right), [true, false, false, false]);
assert.equal(corrected.rows[0].first, "teachs");
if (process.argv[2]) {
  const b1 = importCheckpoint(readFileSync(process.argv[2], "utf8"));
  assert.deepEqual(b1.stages.map(stage => [stage.title, stage.tasks.length, stage.graded]),
    [["Warm-up", 37, false], ["Check your skills", 31, true], ["One last check", 13, true]]);
  const cards = studentCards(b1);
  assert.equal(cards.filter(card => card.help).length, 36);
  assert(cards.every(card => card.help === undefined || !card.graded));
  assert.deepEqual(cards.filter(card => card.number === 0).map(card => card.stageTotal), [36, 30, 12]);
  assert.equal(cards.filter(card => card.number === -1 && !card.graded).length, 3);
}
const optionSets = "She works.*\nHe work.\nThey work.*\nShe work.\n\n2.\nI leave.*\nI leaves.\nWe leaves.\nThey leaves.";
const multiImport = (content: string, extra = {}) => importCheckpoint(JSON.stringify({ title: "Grammar", tasks: [{ type: "test", title: "", topic: "Agreement", content, ...extra }] }));
const multi = multiImport(optionSets, { multi: true });
assert.equal(multiImport("She works.\nHe works.*\nThey work.*\nShe work.").stages[0].tasks[0].type, "test-multi");
assert.equal(multi.stages[0].tasks[0].type, "test-multi");
const [publicMulti] = studentCards(multi);
assert.equal(publicMulti.multi, true);
assert.match(publicMulti.title, /^Choose all grammatically correct sentences\./);
assert.deepEqual(publicMulti.items.map(item => item.options?.length), [4, 4]);
assert(publicMulti.items.every(item => !("accepted" in item)));
assert.equal(multiImport(optionSets.split("\n\n")[1], { options: { multi: true } }).stages[0].tasks[0].type, "test-multi");
assert.equal(multiImport("Which?\nRight*\nWrong").stages[0].tasks[0].type, "test");
assert.equal(multiImport("*Which is right?*\nI go.*\nHe go.\nWe goes.").stages[0].tasks[0].type, "test");
assert.equal(multiImport("*Which is right?*\nI go.*\nHe go.\nWe goes.\nShe go.").stages[0].tasks[0].type, "test");
assert.equal(multiImport("Choose the *correct option*\nI go.*\nHe go.\nWe goes.").stages[0].tasks[0].type, "test");
assert.equal(multiImport("Choose the correct option ✓\nI go.*\nHe go.\nWe goes.").stages[0].tasks[0].type, "test");
assert.throws(() => multiImport("First*\nSecond*\nThird", { multi: true }), /Задание №1.*Набор 1.*четыре/);
assert.throws(() => multiImport("First\nSecond\nThird\nFourth", { multi: true }), /Задание №1.*Набор 1.*звёздочку/);
const pick = (indexes: number[]) => ({ value: JSON.stringify(indexes), unknown: false });
for (const [indexes, score] of [[[], 0], [[0], 1], [[0, 2], 2], [[0, 1], 0], [[0, 1, 2], 1], [[0, 1, 2, 3], 0], [[0, 0], 0], [[4], 0]] as const) {
  const result = checkpointResult(multi, { "0:0:0": pick([...indexes]), "0:0:1": pick([0]) });
  assert.deepEqual(result.rows.map(row => [row.score, row.max]), [[score, 2], [1, 1]]);
  assert.deepEqual([result.correct, result.total], [score + 1, 3]);
}
assert.equal(checkpointResult(multiImport("A*\nB*\nC*\nD"), { "0:0:0": pick([0, 1, 2, 3]) }).correct, 0);
assert.equal(checkpointResult(multiImport("A*\nB*\nC*\nD*"), { "0:0:0": pick([0, 1, 2, 3]) }).correct, 4);

const rescoreAnswers = { "0:0:0": pick([0]), "0:0:1": pick([0]) };
const rescored = checkpointResult(multi, rescoreAnswers, {}, "any-correct");
assert.deepEqual([rescored.correct, rescored.total], [3, 3]);
assert.deepEqual(rescored.rows.map(row => [row.score, row.max, row.right]), [[2, 2, true], [1, 1, true]]);
assert.equal(checkpointResult(multi, rescoreAnswers, {}, "per-option").correct, 2);
// Only the teacher's explicit alternate mode removes the per-option deduction.
assert.equal(checkpointResult(multi, { "0:0:0": pick([0, 1, 2, 3]) }, {}, "any-correct").correct, 2);
assert.equal(checkpointResult(multi, { "0:0:0": pick([1, 3]) }, {}, "any-correct").correct, 0);
assert.equal(checkpointResult(multi, { "0:0:1": pick([0, 1]) }, {}, "any-correct").correct, 0);
assert.equal(checkpointResult(multi, { "0:0:0": { ...pick([0]), unknown: true } }, {}, "any-correct").correct, 0);

const reportFormat = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
assert.equal(checkpointPercent(5, 8, reportFormat), "62.5%");
assert.equal(checkpointPercent(6.96, 10, reportFormat, 70), "69.6%");
assert.equal(checkpointPercent(699.99, 1000, reportFormat, 70), "<70%");
assert.equal(checkpointPercent(700, 1000, reportFormat, 70), "70%");
assert.equal(checkpointPercent(0, 0, reportFormat), "—");
const reportBase = checkpointResult(multi, {}).rows[0];
const sampleTopic = (questionTopic: string, states: (boolean | null)[]) =>
  states.map(right => ({ ...reportBase, questionTopic, right, max: 2, score: right === null ? null : right ? 2 : 1 }));
const reportStats = checkpointReportStats([
  ...sampleTopic("Polish", [false, true, true]),
  ...sampleTopic("Priority", [false, false, true]),
  ...sampleTopic("Strong", [true, true]),
  ...sampleTopic("Pending", [false, null]),
  { ...reportBase, graded: false, right: false, questionTopic: "Practice" },
]);
assert.deepEqual(reportStats.growth.map(x => x.name), ["Polish", "Priority"]);
assert.equal(checkpointOutcome(1, 4, null, "passed"), "passed");
assert.equal(checkpointOutcome(4, 4, null, "retake"), "retake");
assert.equal(checkpointOutcome(4, 4, null), null);
assert.equal(checkpointOutcome(3, 4, 75), "passed");
assert.equal(checkpointOutcome(3, 4, 76, "passed"), "retake");
assert.deepEqual(reportStats.strengths.map(x => x.name), ["Strong"]);
const repeatedTopic = checkpointReportStats([
  { ...reportBase, questionTopic: "Same topic", stageIndex: 1, stage: "Earlier", right: true },
  { ...reportBase, questionTopic: "Same topic", stageIndex: 2, stage: "Later", right: false },
]);
assert.deepEqual(repeatedTopic.blockGrowth.map(({ stage, count, errors }) => [stage, count, errors]), [["Later", 1, 1]]);
assert.equal(repeatedTopic.growth.length, 1);
assert.equal(reportStats.stages[0].count, 10);

const explained = importCheckpoint(JSON.stringify({ title: "Explanations", tasks: [
  { type: "test", content: "First?\nRight*\nWrong\n\nSecond?\nYes*\nNo", explanation: "General rule", explanations: ["Specific rule", null] },
  { type: "columns", content: "Place: zoo, port\nAnimal: cat", explanations: ["Zoo rule", "Port rule", "Cat rule"] },
  { type: "crossword", content: "cat — A pet\ntraffic — Cars on a road", explanations: ["Cat clue", "Traffic clue"] },
] }));
assert.deepEqual(checkpointResult(explained, {}).rows.slice(0, 2).map(row => row.explanation), ["Specific rule", "General rule"]);
const byQuestion = new Map(checkpointResult(explained, {}).rows.map(row => [row.question.replace(/^\d+\. /, ""), row.explanation]));
assert.equal(byQuestion.get("port"), "Port rule");
assert.equal(byQuestion.get("cat"), "Cat rule");
assert.equal(byQuestion.get("A pet"), "Cat clue");
assert.equal(byQuestion.get("Cars on a road"), "Traffic clue");
assert.doesNotMatch(JSON.stringify(studentCards(explained)), /Specific rule|General rule|Cat clue|explanation/);
assert.throws(() => multiImport(optionSets, { multi: true, explanations: ["First only"] }), /Задание №1.*2 значений/);
assert.throws(() => multiImport(optionSets, { multi: true, explanations: [null, 15] }), /Задание №1.*explanations/);

assert.throws(() => importCheckpoint(JSON.stringify({
  title: "Invalid material feedback", tasks: [{ type: "info", title: "Read", content: "Read this", explanation: "Unsupported" }],
})), /Задание №1.*только в карточки с ответами/);


{
  const original = "these choices";
  const source = "🙂 these choices, these choices!";
  const start = source.lastIndexOf(original);
  const input = { start, end: start + original.length, original, category: "grammar", kind: "error", corrected: "this choice",
    remove: false, explanation: "", alternatives: ["the choice", "the choice"] };
  for (const [original, corrected, category] of [["However", "However,", "punctuation"], ["i", "I", "spelling"]]) {
    const patch = { ...input, original, corrected, start: 0, end: original.length };
    assert.equal(amendNote({}, patch, original, false)?.draft?.[0].category, category);
    assert.equal(amendNote({}, patch, original, true), undefined);
  }
  const draft = amendNote({}, input, source, true)!.draft!;
  assert.equal(draft[0].start, start);
  assert.equal(draft[0].teacher, "added");
  assert.deepEqual(draft[0].alternatives, ["the choice"]);
  for (const bad of [{ start: 0 }, { end: 100 }, { original: "other" }, { category: "spelling" },
    { index: 1 }, { corrected: "" }, { category: "pronunciation" }, { alternatives: Array(6).fill("a") }]) {
    assert.equal(amendNote({}, { ...input, ...bad }, source, true), undefined);
  }
  assert.equal(amendNote({ draft }, input, source, true), undefined);
  const request = { useReview: true, comment: "", advice: "" };
  const task = checkpointTaskReview({ nextStep: "Try a linking phrase.", requirements: [
    { instruction: "Share choices.", status: "met", evidence: original, explanation: "Done", max: 10, deduction: 0,
      tip: "Link the ideas.", example: "Still, there are other options." },
  ] }, "Share choices.", source)!;
  const auto = { ...draft[0], teacher: undefined, severity: "material" as const, topic: "old" };
  const language = { transcript: source, confirmed: true, taskReview: task, draft: [auto],
    grammar: { rate: 5 as const, decisions: { 0: "count" as const }, gross: { 0: true } } };
  assert.equal(checkpointFeedback(request, language, "", true)?.recommended, 9.5);
  const revised = { ...input, index: 0, checked: true, category: "pronunciation", explanation: "Vowel length" };
  assert.equal(amendNote(language, revised, source, false), undefined);
  assert.equal(amendNote(language, { ...revised, start: 3, end: 3 + original.length }, source, true), undefined);
  const changed = amendNote(language, revised, source, true)!;
  assert.equal(changed.draft![0].teacher, "edited");
  assert.equal(changed.draft![0].topic, undefined);
  assert.deepEqual(changed.grammar?.gross, {});
  assert.equal(checkpointFeedback(request, changed, "", true), null);
  const published = checkpointFeedback(request, { ...changed, confirmed: true }, "", true)!;
  assert.equal(published.recommended, 10);
  assert.equal(published.notes[0].edit.category, "pronunciation");
  assert.match(published.notes[0].edit.explanation, /the choice/);
  assert.equal(published.task?.requirements[0].example, "Still, there are other options.");
  assert.equal(published.task?.nextStep, task.nextStep);
  const privateNote = amendNote(language, { ...revised, category: "transcription" }, source, true)!;
  assert.deepEqual(checkpointFeedback(request, { ...privateNote, confirmed: true }, "", true)?.notes, []);
  assert.deepEqual(mergeNoteReview(privateNote.draft!, [auto]), privateNote.draft);
  const suggestion = amendNote(language, { ...input, index: 0, kind: "suggestion" }, source, true)!;
  assert.equal(checkpointFeedback(request, { ...suggestion, confirmed: true }, "", true)?.recommended, 10);
  const revisedTask = revisedCheckpointReview(language, { ...task, nextStep: "Try again",
    requirements: [{ ...task.requirements[0], example: "For instance...", tip: "One more" }] }, language.grammar, "Share choices.", source)!;
  const withOverview = { ...language, taskReview: { ...task, overview: "Saved" } };
  const keep = revisedCheckpointReview(withOverview, { ...task, overview: "Client" }, { ...language.grammar, rate: 2 }, "Share choices.", source)!;
  assert.equal(keep.taskReview.overview, "Saved");
  const changedEvidence = { ...task, requirements: [{ ...task.requirements[0], explanation: "Changed" }] };
  assert.equal(revisedCheckpointReview(withOverview, changedEvidence, language.grammar, "Share choices.", source)?.taskReview.overview, undefined);
  assert.equal(revisedTask.taskReview.score, task.score);
  assert.equal(revisedTask.taskReview.requirements[0].tip, "One more");
  assert.equal(revisedTask.taskReview.nextStep, "Try again");
  assert.equal(checkpointTaskReview({ ...task, nextStep: 42 }, "Share choices.", source)?.score, 10);
  assert.equal(adviceLevel("B1+", "A2"), "B1+");
  assert.equal(adviceLevel("private", "B2"), "B2");
  assert.equal(adviceLevel(null, "untrusted"), undefined);
}

{
  const review = {
    max: 7, score: 4.25, nextStep: "Teacher priority",
    requirements: [
      { instruction: "Share an opinion.", evidence: "I think", status: "met" as const, explanation: "Manual", max: 3, deduction: 0,
        tip: "Teacher tip" },
      { instruction: "Give a reason.", evidence: "It helps.", status: "partial" as const, explanation: "Needs detail", max: 4,
        deduction: 2.75, example: "Teacher example", grammarTarget: false },
    ],
  };
  const proposal = { nextStep: "Other priority", requirements: [
    { number: 2, tip: "Explain why.", example: "Remove this." },
    { number: 1, tip: "Replace this.", example: "I think it can help." },
  ] };
  assert(missingCoaching(review));
  const result = addCheckpointCoaching(review, proposal)!;
  assert.equal(result.added, 2);
  assert.deepEqual(result.taskReview, { ...review, requirements: [
    { ...review.requirements[0], example: "I think it can help." },
    { ...review.requirements[1], tip: "Explain why." },
  ] });
  assert.equal(review.requirements[0].example, undefined);
  assert(!missingCoaching(result.taskReview));
  assert.equal(addCheckpointCoaching(result.taskReview, proposal)?.added, 0);
  assert.equal(addCheckpointCoaching({ ...review, nextStep: " " }, { requirements: [], nextStep: "Practise." })?.taskReview.nextStep, "Practise.");
  for (const invalid of [[{ number: 1 }, { number: 1 }], [{ number: 3 }], [{ number: 0 }],
    [{ number: 2, deduction: 0 }], [{ number: 1, example: "[email]" }], [{ number: 2, tip: "x".repeat(601) }]]) {
    assert.equal(addCheckpointCoaching(review, { requirements: invalid }), undefined);
  }
  assert.equal(addCheckpointCoaching(review, { ...proposal, score: 7 }), undefined);
}

console.log("Checkpoint import, privacy, optional stages, partial marks, annotations and coaching checks passed.");

{
  const key = "1:0:0", voice = "1:1:0";
  const old = { value: "Original", unknown: false };
  const submission = { value: "Revision", unknown: false };
  const base = { definition: production, topic: "Practice", marks: { [key]: { max: 10, score: 2 }, [voice]: { max: 3, score: 3 } },
    publishedFeedback: { [key]: { comment: "Published", advice: "", notes: [] } }, language: { [key]: { confirmed: true } } };
  const revision = { id: "attempt", requestedAt: "test", answer: old, message: "Add an example" };
  const answers = { ...productionAnswers, [key]: old };
  const suggested = { score: "4", max: "7", suggested: true };
  assert.deepEqual(verifiedPoints(suggested, { confirmed: false }, old), { max: "7", score: "" });
  assert.equal(verifiedPoints({ ...suggested, suggested: false }, { confirmed: false }, old).score, "4");
  const checked = { confirmed: true, draft: [], taskReview: { score: 4, max: 7, requirements: [] } };
  assert.equal(verifiedPoints(suggested, checked, old), suggested);
  assert.equal(verifiedPoints({ ...suggested, score: "5" }, checked, old).score, "");
  const opened = reviewState({ ...base, revisions: { [key]: [{ ...revision, phase: "open" }] } }, answers);
  assert(opened.waiting);
  assert.equal(opened.answers[key], old);
  const review = reviewState({ ...base, revisions: { [key]: [{ ...revision, phase: "submitted", submission, language: { version: "new" } }] } }, answers);
  assert.deepEqual(review.submitted, [key]);
  assert.equal(review.answers[key], submission);
  assert.equal(review.language[key].confirmed, undefined);
  assert.equal(review.publishedFeedback[key], undefined);
  assert.equal(review.marks[key], undefined);
  assert.equal(review.marks[voice], base.marks[voice]);
  assert.equal(base.marks[key].score, 2);
  assert.equal(answers[key], old);
  assert.equal(base.publishedFeedback[key].comment, "Published");
  assert.deepEqual(reviewState({ ...base, revisions: { [key]: [{ ...revision, phase: "published", submission }] } }, answers).submitted, []);
}

{
  const source = "We fell more alert. These advice helps.";
  const { result } = normalize({ edits: [
    { type: "error", category: "grammar", original: "fell", corrected: "feel", explanation: "Check tense" },
  ], uncertain: [{ original: "These advice", corrected: "This advice", explanation: "Check the audio" }] },
    { student_text: source, level: "A2", task_type: "speech_transcript" }, undefined, false, false, true);
  const draft = checkpointAnnotations(result.edits, source, true, result.speech?.uncertain);
  assert.deepEqual(draft.map(e => e.kind), ["uncertain", "uncertain"]);
  assert.equal(checkpointRecommendationBreakdown({ score: 6, max: 6, requirements: [] }, draft, source, undefined, true).deduction, 0);
  assert.equal(checkpointFeedback({ useReview: true, comment: "", advice: "" },
    { draft, confirmed: true, transcript: source }, "", true)?.notes.length, 0);
}

// A draft credit is private. A shared interim report is anchored to the exact attempt.
{
  const key = "0:0:0", old = { value: "First", unknown: false }, next = { value: "Second", unknown: false };
  const draft = { decisions: { [key]: null }, mode: "any-correct" };
  assert.deepEqual(theoryDraftSchema.parse(draft), draft);
  assert(!theoryDraftSchema.safeParse({ decisions: { [key]: 1 } }).success);
  const revisions = { [key]: [{ id: "rev", phase: "submitted" as const, answer: old, submission: next, message: "", requestedAt: "" }] };
  const interim = { version: "one", marks: {}, feedback: {}, attempts: {} };
  const original = { [key]: old };
  assert.equal(interimAnswers({ revisions, interim }, original)[key], old);
  assert.equal(interimAnswers({ revisions, interim: { ...interim, attempts: { [key]: "rev" } } }, original)[key], next);
  assert.equal(original[key], old);
  const small = { instruction: "Link ideas", status: "partial" as const, max: 2, deduction: 1,
    evidence: "PRIVATE EXCERPT", explanation: "Weak link", tip: "Link the ideas." };
  const big = { ...small, status: "missing" as const, max: 3, deduction: 3, explanation: "No evidence", tip: "Give evidence." };
  const advice = feedbackPriorities({ comment: "", advice: "", notes: [], task: { max: 5, score: 1, requirements: [small, big] } }, false)!;
  assert.equal(advice.advice, "1. Give evidence.\n2. Link the ideas.");
  assert(advice.comment.includes("No evidence"));
  assert(needsManualReason({ max: 5, score: 2 }, { ...advice, comment: "−3 · No evidence\n−1 · Weak link",
    notes: [], recommended: 1, task: { max: 5, score: 1, requirements: [small, big] } }));
  const all = Array.from({ length: 16 }, (_, i) => ({ ...big, tip: "Task " + i + " " + "x".repeat(570) }));
  const full = feedbackPriorities({ comment: "", advice: "", notes: [], task: { max: 48, score: 0,
    requirements: all, nextStep: "Write three sentences.", overview: "Link your arguments." } }, false)!;
  assert.equal(full.advice.split("\n").length, 17);
  assert(full.advice.includes("Task 15 ") && full.advice.endsWith("Write three sentences."));
  assert.equal(full.comment, "Link your arguments.");
  assert(feedbackRequest.safeParse({ ...full, useReview: true }).success);
  assert(!JSON.stringify(advice).includes("PRIVATE"));
  const shared = { ...advice, notes: [], recommended: 1, task: { max: 5, score: 1, requirements: [small, big] } };
  assert(needsManualReason({ max: 5, score: 2 }, shared));
  assert(!needsManualReason({ max: 5, score: 2 }, { ...shared, comment: "Credit for a valid alternative." }));
  const cleared = checkpointFeedback({ useReview: false, edited: { advice: true }, comment: "", advice: "" },
    undefined, "", false, shared)!;
  const privateTask = { ...shared.task, overview: "Private summary", nextStep: "Old advice" };
  assert.deepEqual(studentFeedback({ ...shared, task: privateTask })?.task, shared.task);
  assert.deepEqual(studentFeedback({ ...cleared, task: privateTask })?.task, shared.task);
  assert.equal(studentFeedback({ ...shared, advice: "", task: privateTask })?.task?.nextStep, "Old advice");
  assert.equal(cleared.omitAdvice, true);
  assert(!("edited" in cleared));
}

{
  const topics = [
    ["Infinitive phrases", [[2,0],[1,1],[1,1],[2,2],[2,2],[2,2],[3,3],[1,1],[2,2],[2,2],[1,1]]],
    ["Subject raising", [[1,1],[2,2],[2,1],[1,1],[1,1],[2,2]]],
    ["Existential there", [[1,1],[1,1]]],
    ["Reporting passive", [[1,1],[1,1],[1,1],[1,0],[1,1]]],
    ["Subject phrases", [[1,1],[1,1],[1,1],[1,1],[1,1],[1,1],[1,1],[1,0]]],
    ["Communication", [[1,null],[1,null]]],
  ] as const;
  const rows = topics.flatMap(([topic, skills]) => skills.flatMap(([assigned, correct], i) =>
    Array.from({ length: assigned }, (_, n) => ({ graded: true, questionTopic: topic + " · " + (topic === "Communication" ? ["speaking", "writing"][i] : "skill " + i),
      right: correct === null ? null : n < correct }))));
  const groups = checkpointTopicGroups(checkpointQuestionTopics([...rows, { ...rows[0], graded: false }]));
  assert.deepEqual(groups.map(g => [g.assigned, g.correct, g.pending, g.details.length]),
    [[19,17,0,11], [24,21,0,4], [2,0,2,2]]);
  assert.deepEqual(groups[1].details.map(g => [g.topic, g.assigned, g.correct, g.details.length]),
    [["Infinitive forms",9,8,6], ["Existential there",2,2,2], ["Reporting passive",5,4,5], ["Subject phrases",8,7,8]]);
  const errors = checkpointMistakes([...rows, { ...rows[0], graded: false }]);
  assert.deepEqual(checkpointTopicMistakes(errors, groups[1]).map(e => e.number), [24, 34, 43]);
  assert.deepEqual(groups[1].details.map(d => checkpointTopicMistakes(errors, d).map(e => e.number)), [[24], [], [34], [43]]);
  assert.deepEqual(checkpointTopicMistakes(errors, groups[1].details[0].details[2]).map(e => e.number), [24]);
  assert.deepEqual(checkpointTopicMistakes(errors, groups[0]).map(e => e.number), [1, 2]);
  assert.deepEqual(checkpointTopicMistakes(errors, groups[2]), []);
  const credited = rows.map((row, i) => i === 23 ? { ...row, right: true } : row);
  assert.deepEqual(checkpointTopicMistakes(checkpointMistakes(credited), groups[1]).map(e => e.number), [34, 43]);
  const standalone = checkpointTopicGroups(checkpointQuestionTopics(rows.filter(r => !r.questionTopic.startsWith("Infinitive phrases"))));
  assert.equal(standalone.length, 5);
  assert.equal(groups[2].practice, true);
  assert(!standalone.some(group => group.practice));
  const other = checkpointTopicGroups(checkpointQuestionTopics(rows.filter(r =>
    !/^(Existential there|Subject phrases)/.test(r.questionTopic))));
  assert.deepEqual(other.map(g => g.topic), ["Infinitive phrases", "Subject raising", "Reporting passive", "Communication"]);
  const quiz = checkpointTopicGroups(checkpointQuestionTopics(rows.map(r => ({
    ...r, questionTopic: r.questionTopic.replace("Communication · speaking", "Communication · theory"),
  }))));
  assert(!quiz.some(g => g.practice));
  assert.equal(groups[0].details[0].topic, "skill 0");
  assert.equal(groups[0].details[0].correct, 0);
  assert.equal(groups[1].details[0].details[2].correct, 1);
  assert.deepEqual(checkpointTopicGroups(checkpointQuestionTopics(questionReview.rows)).map(g => g.details), [[], []]);
}

{
  const topics = ["Subject raising · perfect infinitive", "Subject phrases · perfect infinitive", null, "T · a · b"];
  const questions = topics.map(questionTopic => ({ questionTopic, graded: true, right: false }));
  const groups = checkpointTopicGroups(checkpointQuestionTopics(questions));
  assert.deepEqual(groups.map(g => checkpointTopicMistakes(checkpointMistakes(questions), g).map(e => e.number)), [[1], [2], [3], [4]]);
}

assert.match(checkpointTopicHint("Subject raising · perfect infinitive", "to have walked", "ru")!, /перфектный/);
assert.match(checkpointTopicHint("Subject phrases · perfect infinitive", "to have left", "ru")!, /вероятност/);
assert.match(checkpointTopicHint("Reporting passive · earlier action", "is said to have left", "en")!, /before the report/);
assert.equal(checkpointTopicHint("Other · perfect infinitive", "to have left", "ru"), undefined);
assert.equal(checkpointTopicHint("Subject raising · perfect infinitive", "to leave", "ru"), undefined);
assert.equal(checkpointTopicHint("Subject raising · perfect infinitive", "to have a break", "ru"), undefined);
assert.equal(checkpointTopicHint("Reporting passive · earlier action", "is reported to have no proof", "en"), undefined);
assert.equal(checkpointTopicHint("Subject phrases · perfect infinitive", "to have iced tea", "ru"), undefined);
assert.equal(checkpointTeacherRejected({ automatic: true, right: false, type: "gap" }), true);
assert.equal(checkpointTeacherRejected({ automatic: true, right: false, type: "test-multi" }), false);
assert.equal(checkpointTeacherRejected({ automatic: false, right: false, type: "mark" }), false);
assert.equal(checkpointTeacherRejected({ automatic: false, right: true, type: "gap" }), false);

// Run the versioned profile alongside legacy checkpoint fixtures in CI.
import "./check-master-assessment";
