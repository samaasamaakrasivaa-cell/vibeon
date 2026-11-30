import assert from "node:assert/strict";
import { formatProductionFeedback, parseProductionDraft, speakingInput, type SpeakingFeedbackInput } from "../src/lib/placement/production-feedback";
import { applyScore } from "../src/lib/placement/ai-feedback";
import { formatTranscript, markLongPauses } from "../src/lib/placement/speech-transcript";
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
assert.match(score.why.discourse, /2 covered, 0 partly covered, 0 off topic, 1 without a transcript/);
assert.match(score.why.grammar, /Question 2\. «The ticket was cheap»/);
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
}).text, "So I'd like to say that is really complicated and there's no def.");
assert.equal(formatTranscript("So I d like and and there s no def", {
  text: "So I would like and there is no definite.",
}).text, "So I'd like and there's no def.");
assert.deepEqual(formatTranscript("we heard jackpot trace", {
  text: "We heard jackpot trace.",
  suggestions: [{ original: "jackpot trace", possible: "jack of all trades" }],
}).suggestions, [{ original: "jackpot trace", possible: "jack of all trades" }]);
assert.equal(markLongPauses("We go home.", [
  { start: 0, end: 2, fromMs: 0, toMs: 200 },
  { start: 3, end: 5, fromMs: 300, toMs: 500 },
  { start: 6, end: 10, fromMs: 2200, toMs: 2500 },
]), "We go … home.");
assert.equal(formatTranscript("in today s world it s it s better and an opportunity an opportunity", {
  text: "in today s world it's it's better and an opportunity an opportunity",
}).text, "In today's world it's better and an opportunity.");
assert.equal(formatTranscript(
  "So i'd like to say that is really complicated and there's no def there's no some definite answer but i have an opinion on it so i said that being a mastery begin an expert in one area is great and it provides you an opportunity to become the best one in it.\nBut i see that i don't i also i don't i also like to admit that uh in today s world it's much better to be to have a wide range of skills because now nowadays literally everything is changing rapidly i can see how ai is ai and other software programs changing to quickly.\nAnd this way it's it's much better to be a jackpot trace and.\nHave an opportunity an opportunity to optimize yourself in every situation in this change of world.",
  { text: "So i'd like to say that is really complicated and there's no def there's no some definite answer but i have an opinion on it so i said that being a mastery begin an expert in one area is great and it provides you an opportunity to become the best one in it.\nBut i see that i don't i also i don't i also like to admit that uh in today s world it's much better to be to have a wide range of skills because now nowadays literally everything is changing rapidly i can see how ai is ai and other software programs changing to quickly.\nAnd this way it's it's much better to be a jackpot trace and.\nHave an opportunity an opportunity to optimize yourself in every situation in this change of world." },
).text, "So I'd like to say that is really complicated and there's no def there's no some definite answer. But I have an opinion on it. So I said that being a mastery begin an expert in one area is great. And it provides you an opportunity to become the best one in it.\nBut I see that I don't I also like to admit that uh in today's world it's much better to be to have a wide range of skills. Because now nowadays literally everything is changing rapidly. I can see how AI is AI and other software programs changing to quickly.\nAnd this way it's much better to be a jackpot trace and.\nHave an opportunity to optimize yourself in every situation in this change of world.");
