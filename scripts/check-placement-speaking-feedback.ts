import assert from "node:assert/strict";
import { formatProductionFeedback, parseProductionDraft, speakingInput, type SpeakingFeedbackInput } from "../src/lib/placement/production-feedback";
import { speakingCriterionText } from "../src/lib/placement/speaking-comment";
import { applyScore } from "../src/lib/placement/ai-feedback";
import { flowTranscript, formatTranscript, markLongPauses, polishTranscript, transcriptDisplays, TRANSCRIPT_DISPLAY_VERSION } from "../src/lib/placement/speech-transcript";
import { RUB_V2 } from "../src/lib/placement/rubric";

const input: SpeakingFeedbackInput = {
  kind: "speaking", lang: "en", level: "B1", below: "A2", task: "",
  points: ["Where did you go?", "Why did you travel by train?", "Would you go again?"],
  answers: ["", "The ticket was cheap. It take two hours.", "Yes, I would go back."],
  criteria: RUB_V2.speaking.map(({ id, name_ru, en }) => ({ id, name: name_ru, en, level: "B1", below: "A2" })),
};
const row = {
  mark: 4, teacher: "Private: practice a second reason.",
  student: "You explained your choice. Use a past tense for the journey.",
  strengths: [
    { source: "A1S1", quote: "The ticket was cheap", comment: "Wrong question number." },
    { source: "A2S1", quote: "The ticket was cheap", comment: "A concrete reason." },
  ],
  growth: [{ source: "A2S2", quote: "It take two hours", comment: "Use took for the past journey." }],
};
const raw = {
  coverage: [
    { status: "full", reason: "Unsupported claim about a missing recording." },
    { status: "full", reason: "A reason is given." },
    { status: "full", reason: "Expresses willingness to return." },
  ],
  criteria: { grammar: row, vocabulary: row, discourse: row, pronunciation: row },
  studentSummary: "You gave a reason. Practise talking about the journey in the past.",
  edits: [
    { part: 2, original: "take", corrected: "took", criterion: "grammar", explanation: "Use the past tense." },
    { part: 3, original: "would", corrected: "will", criterion: "pronunciation", explanation: "Unsupported." },
  ],
};
const request = speakingInput(input);
assert.deepEqual(request.criteria.map(({ id }) => id), ["grammar", "vocabulary", "discourse"]);
assert.equal(request.questions[0].passages.length, 0);
assert.equal(request.questions[1].passages[0].id, "A2S1");
const draft = parseProductionDraft(raw, input);
assert.deepEqual(draft.coverage[0], { status: "unavailable", reason: "" });
const { score, teacherNote } = formatProductionFeedback(input, draft);
assert.equal(score.scores.pronunciation, null);
assert.equal(score.why.pronunciation, undefined);
const manual = applyScore("speaking", "B1", score, { pronunciation: 3 }, { pronunciation: "Teacher listened to the recording." });
assert.equal(manual.marks.pronunciation, 3);
assert.equal(manual.comments.pronunciation, "Teacher listened to the recording.");
const stuck = "Часть форм тебе удалась, однако для максимального балла не хватило устойчивого контроля грамматики в речи.\n\nПодробный разбор\n\nРекомендации\nПовтори форму.";
const fresh = { ...score, why: { ...score.why, grammar: "В этом аспекте проверяются формы.\n\nПодробный разбор\nТебе удалось" } };
assert.match(applyScore("speaking", "B1", fresh, { grammar: 4 }, { grammar: stuck }, { ...fresh, why: { grammar: stuck } }).comments.grammar, /В этом аспекте проверяются/);
assert.equal(applyScore("speaking", "B1", fresh, { grammar: 4 }, { grammar: "Я сама написала комментарий." }, { ...fresh, why: { grammar: stuck } }).comments.grammar, "Я сама написала комментарий.");
assert.match(score.why.discourse, /2 covered, 0 partly covered, 0 off topic, 1 without a transcript/);
assert.match(score.why.grammar, /You managed[\s\S]*Question 2[\s\S]*The ticket was cheap/);
assert.match(score.why.grammar, /\*\*take\*\* → \*\*took\*\*/);
assert.match(score.why.grammar, /Transcript punctuation is not assessed/);
assert.doesNotMatch(score.why.grammar + score.why.vocabulary + score.why.discourse, /comma error|поставьте запятую/);
assert.doesNotMatch(JSON.stringify(score), /Private:|Wrong question number|Unsupported claim/);
assert.match(teacherNote, /Where did you go\? — no transcribed answer\./);
assert.equal(score.edits?.length, 1);
assert.equal(score.edits?.[0]?.part, 1);
assert.equal(score.edits?.[0]?.corrected, "took");
assert.throws(() => parseProductionDraft({ ...raw, coverage: raw.coverage.slice(1) }, input));
assert.throws(() => parseProductionDraft({ ...raw, criteria: { grammar: row } }, input));
console.log("Placement Speaking: question binding, missing recording, private and public feedback, manual pronunciation, verified edits passed.");

assert.deepEqual(formatTranscript("hello I went to trai", {
  text: "Hello. I went to trai.",
  suggestions: [{ original: "trai", possible: "train" }, { original: "absent", possible: "invented" }],
}), { text: "Hello. I went to trai.", suggestions: [{ original: "trai", possible: "train" }] });
assert.equal(formatTranscript("I has a plan", { text: "I have a plan." }).text, "I has a plan.");

assert.equal(formatTranscript("it s time we re ready", { text: "It’s time. We’re ready." }).text, "It’s time. We’re ready.");
assert.equal(formatTranscript("I take a bus", { text: "I took a bus." }).text, "I take a bus.");
assert.equal(formatTranscript("So I d like to say that is is really complicated and and there s no def", {
  text: "So I'd like to say that is really complicated and there's no def.",
}).text, "So I'd like to say that is is really complicated and and there's no def.");
assert.equal(formatTranscript("So I d like and and there s no def", {
  text: "So I would like and there is no definite.",
}).text, "So I'd like and and there's no def.");
assert.deepEqual(formatTranscript("we heard jackpot trace", {
  text: "We heard jackpot trace.",
  suggestions: [{ original: "jackpot trace", possible: "jack of all trades" }],
}).suggestions, [{ original: "jackpot trace", possible: "jack of all trades" }]);
assert.equal(markLongPauses("We go home.", [
  { start: 0, end: 2, fromMs: 0, toMs: 200 },
  { start: 3, end: 5, fromMs: 300, toMs: 500 },
  { start: 6, end: 10, fromMs: 2200, toMs: 2500 },
]), "We go … home.");
const paused = formatProductionFeedback({
  ...input,
  answers: ["", "The ticket was cheap … and it was easy.", "Yes, I would go back."],
}, parseProductionDraft(raw, input));
assert.match(paused.score.why.discourse, /ellipsis is not a punctuation mistake/);
assert.doesNotMatch(paused.score.why.discourse, /comma error/);
assert.equal(formatTranscript("in today s world it s it s better and an opportunity an opportunity", {
  text: "in today s world it's it's better and an opportunity an opportunity",
}).text, "In today's world it's it's better and an opportunity an opportunity.");
assert.equal(formatTranscript("I prefer i prefer live by my own because it gives me more it gives me more.\nFreedom in playing in my day or.\nEven if i want to decide what i want to do today i I shouldn t match it with.", {
  text: "I prefer i prefer live by my own because it gives me more it gives me more.\nFreedom in playing in my day or.\nEven if i want to decide what i want to do today i I shouldn t match it with.",
}).text, "I prefer I prefer live by my own because it gives me more it gives me more, Freedom in playing in my day or, Even if I want to decide what I want to do today I I shouldn't match it with.");
assert.equal(flowTranscript("I prefer live by my own.\nFreedom in playing.", [
  { start: 20, end: 23, fromMs: 800, toMs: 1000 },
  { start: 25, end: 32, fromMs: 2800, toMs: 3200 },
]), "I prefer live by my own … Freedom in playing");
assert.equal(flowTranscript("I met Dr.\nAlice in New York."), "I met Dr. Alice in New York");
assert.equal(polishTranscript("hello there", [
  { start: 0, end: 5, fromMs: 0, toMs: 300 }, { start: 6, end: 11, fromMs: 1900, toMs: 2100 },
]), "Hello … There.");
const falseStart = "I went … I went home.";
for (const text of ["I went home.", "I went I went home.", "I went I went … home.", "… I went … I went home."])
  assert.equal(formatTranscript(falseStart, { text }).text, polishTranscript(falseStart));
assert.equal(formatTranscript(falseStart, { text: "I went... I went home." }).text, "I went... I went home.");
assert.equal(flowTranscript("Well...\nI went home."), "Well... I went home");
assert.equal(formatTranscript("I went to New York with Alice in May.", { text: "I went to new York with alice in may." }).text,
  "I went to New York with Alice in May.");
assert.equal(formatTranscript("They said it was unnoticable. It cost $10.50.", { text: "They said it was unnoticeable. It cost €10.50." }).text,
  "They said it was unnoticeable. It cost $10.50.");
assert.equal(formatTranscript("[email] sent [имя] a message.", { text: "Email sent [имя] a message." }).text, "[email] sent [имя] a message.");
assert.equal(formatTranscript("Please email [email].", { text: "Please [email] email." }).text, "Please email [email].");
assert.equal(formatTranscript("The change was -10%, near 12:30.", { text: "The change was 10%, near 12.30." }).text, "The change was -10%, near 12:30.");
assert.equal(markLongPauses("We go home.", [
  { start: 0, end: 2, fromMs: 1200, toMs: 1400 }, { start: 3, end: 5, fromMs: 300, toMs: 500 },
]), "We go home.");
assert.deepEqual(formatTranscript("I said rings, not drinks, but I said rings twice.", {
  suggestions: [{ original: "ring", possible: "drink" }, { original: "rings", possible: "drinks" }, { original: "rings", possible: "drinks", occurrence: 2 }],
}).suggestions, [{ original: "rings", possible: "drinks" }]);
assert.equal(TRANSCRIPT_DISPLAY_VERSION, 4);
const v4 = { text: "I went to, new York.", phonetics: "Teacher notes.", version: 4 };
assert.deepEqual(transcriptDisplays({ speechDisplay: { source: "recording", questions: { 0: v4 } } }, "recording"), { 0: v4 });
assert.deepEqual(transcriptDisplays({ speechDisplay: { source: "recording", questions: { 0: v4 } } }, "replacement"), {});
const nostalgia = {
  lang: "ru", level: "C1", points: ["Some people think nostalgia holds us back, while others think it helps us. What is your view?"],
  answers: ["I think nostalgia helps us because it connects us with our past."],
};
const nostalgiaDraft = {
  coverage: [{ status: "partial" as const, reason: "Мнение есть, аргумент короткий.", quote: "I think nostalgia helps us" }],
  criteria: { discourse: { mark: 4, strengths: [], growth: [] }, grammar: { mark: 4, strengths: [], growth: [] }, vocabulary: { mark: 3, strengths: [], growth: [] } },
};
const discourse = speakingCriterionText(nostalgia, nostalgiaDraft, "discourse", []);
assert.match(discourse, /Тебе удалось|Однако/);
assert.match(discourse, /nostalgia/);
assert.doesNotMatch(discourse, /I went to the city/);
const grammar = speakingCriterionText(nostalgia, nostalgiaDraft, "grammar", []);
assert.match(grammar, /Тебе удалось[\s\S]*I think nostalgia helps us because it connects us with our past/);
const vocabulary = speakingCriterionText(nostalgia, nostalgiaDraft, "vocabulary", [
  { part: 0, start: 0, end: 8, original: "squatted", corrected: "vague", criterion: "vocabulary", category: "vocabulary", explanation: "bad", kind: "error" },
]);
assert.doesNotMatch(vocabulary, /\*\*vague\*\*/);
assert.match(vocabulary, /Тебе удалось/);
