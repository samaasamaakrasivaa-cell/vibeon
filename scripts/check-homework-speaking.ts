import { homeworkDisplay, needsSpeechFormatting, alignSpeechTimes } from "../src/lib/ai/homework-transcript";
import { editableSpeech, moveRemarks } from "../src/lib/ai/homework-decisions";
import assert from "node:assert/strict";
import { checkWith, cleanFinal, normalize, restoreSpeechDisplay, scrubWithMap, type CheckInput, type Llm } from "../src/lib/ai/check-core";
import { locateSpeechQuote, readableSpeechText, sameSpeechWords } from "../src/lib/ai/speech-review";
import { SPECS } from "../src/lib/ai/tasks";
import { speechAnswerSource } from "../src/lib/ai/speech-answer-source";
import { speechSubmissionValue } from "../src/lib/homework-review";

const original = "smart drinks are expected to be outsell legacy watches they fit Daily outfits they they look like come on jewelry it s unnoticable";
const text = "Smart drinks are expected to be outsell legacy watches. They fit daily outfits. They, they look like come on jewelry. It's unnoticeable.";
const candidates = [
  { original: "Smart drinks", corrected: "Smart rings", category: "vocabulary", explanation: "Check what is said." },
  { original: "be outsell", corrected: "outsell", category: "grammar", explanation: "Use the infinitive after to." },
  { original: "daily", corrected: "Daily", category: "grammar", explanation: "Case." },
  { original: "outfits", corrected: "outfits.", category: "grammar", explanation: "Full stop." },
  { original: "legacy", corrected: "legacy", category: "grammar", explanation: "Identical." },
  { original: "They, they", corrected: "They", category: "grammar", explanation: "Hesitation." },
  { original: "unnoticable", corrected: "unnoticeable", category: "grammar", explanation: "Spelling in the transcript." },
  { original: "come on", corrected: "common", category: "vocabulary", explanation: "Check the audio." },
  { original: "sentence not present", corrected: "invented sentence", category: "grammar", explanation: "Absent." },
];

assert.equal(readableSpeechText(original, text), text);
assert.equal(readableSpeechText(original, text.replace("unnoticeable", "unnoticable")), text);
const noisy = "Existing watches fit Daily outfits, and i Easily fit Existing parts Into Smartwatches. i chose A small model with Ada Daily and NASA. They read the Daily Mail on an iPhone. Noticable, noticable and unnoticable are artifacts.";
const polished = "Existing watches fit daily outfits, and I easily fit existing parts into smartwatches. I chose a small model with Ada Daily and NASA. They read the Daily Mail on an iPhone. Noticeable, noticeable and unnoticeable are artifacts.";
assert.equal(readableSpeechText(noisy), polished);
assert.equal(readableSpeechText(noisy, noisy), polished);
assert.equal(readableSpeechText(noisy, polished), polished);
assert.equal(readableSpeechText(polished), polished);
assert.ok(sameSpeechWords(noisy, polished));
const contact = "[email] sent noticable.team@example.test and https://example.test/unnoticable on Monday.";
assert.equal(readableSpeechText(contact), contact);
for (const fabricated of [text.replace("be outsell", "outsell"), text.replace("come on", "common"), text.replace("drinks", "rings"), text.replace("They, they", "They"), "I said " + text]) {
  const fallback = readableSpeechText(original, fabricated);
  assert.notEqual(fallback, fabricated);
  assert.ok(sameSpeechWords(fallback, original));
}
assert.equal(sameSpeechWords("I will say it", "I'll say it"), false);
assert.equal(sameSpeechWords("10.5 percent", "10,5 percent"), false);
assert.equal(locateSpeechQuote("We went. We went.", "We went"), -1);
assert.equal(locateSpeechQuote("We went. We went.", "We went", 2), 9);
assert.equal(locateSpeechQuote("We went. We went.", "went", undefined, 12), 12);
assert.equal(locateSpeechQuote("Outfits", "fit"), -1);
assert.equal(locateSpeechQuote("a a a", "a a"), -1);
for (const [source, altered] of [
  ["it was -42 yesterday", "It was 42 yesterday."], ["it cost $10", "It cost €10."],
  ["we saw 1 000", "We saw 1. 000."], ["it increased by 10%", "It increased by 10."],
  ["the result was >10", "The result was <10."], ["it was 40°C", "It was 40 C."],
]) assert.notEqual(readableSpeechText(source, altered), altered);
const personal = "anna visited ben they was happy";
const names = ["Anna", "Ben"];
const masked = scrubWithMap(personal, names);
const privateDisplay = "[имя] visited [имя]. They was happy.";
assert.equal(restoreSpeechDisplay(privateDisplay, personal, masked, names).text, "anna visited ben. They was happy.");
assert.notEqual(readableSpeechText(masked.text, "[Имя] visited [имя]. They was happy."), "[Имя] visited [имя]. They was happy.");

const selfCheck = SPECS.speech.parse(JSON.stringify({ text, remarks: candidates }), { task: "Describe an invention", text: original });
assert.deepEqual(selfCheck.notes.map(({ from }) => from), ["be outsell"]);
assert.deepEqual(selfCheck.speech?.remarks.filter(({ category }) => category === "transcription").map(({ original }) => original),
  ["Smart drinks", "come on"]);
assert.ok(selfCheck.corrected.includes("expected to outsell") && selfCheck.corrected.includes("come on jewelry"));

async function main() {
  const input: CheckInput = { student_text: original, task_type: "speech_transcript", level: "B1", exam: "none", task_prompt: "Describe an invention", lesson_focus: "", teacher_notes: "", exam_criteria: "" };
  const requests: Parameters<Llm>[] = [];
  const stub: Llm = async (...request) => {
    requests.push(request);
    const response = requests.length === 1 ? { text } : { edits: candidates, summary: {}, scores: null,
      uncertain: [{ original: "legacy watches", corrected: "older watches", explanation: "Check the audio." }] };
    return { text: JSON.stringify(response), model: "synthetic", tokensIn: 100, tokensOut: 200 };
  };
  const { source, result, meta } = await checkWith(stub, "synthetic", input, { check: "Review transcript.", review: "Review edits." });
  assert.equal(requests.length, 2);
  assert.equal(requests[0][1][1].content, original);
  assert.ok(requests[1][1][1].content.includes(text));
  assert.ok(requests.every((request) => request[2]?.dataLogging === false));
  assert.equal(meta.tokensOut, 400);
  assert.equal(source, text);
  assert.deepEqual(result.edits.map(({ original }) => original), ["be outsell"]);
  assert.equal(result.speech?.uncertain.length, 3);
  assert.equal(cleanFinal({ ...result, edits: [...result.edits, { start: text.indexOf("outfits"), end: text.indexOf("outfits") + 7, category: "grammar", corrected: "outfits." }] }, text, result.speech)?.edits.length, 1);
  assert.equal(cleanFinal(result, text, result.speech)?.speech?.uncertain.length, 3);
  const cachedRequests: Parameters<Llm>[] = [];
  const cachedModel: Llm = async (...request) => {
    cachedRequests.push(request);
    return { text: JSON.stringify({ edits: [], summary: {} }), model: "synthetic", tokensIn: 100, tokensOut: 200 };
  };
  await checkWith(cachedModel, "synthetic", input, { check: "Review transcript.", review: "Review edits.", readableSpeech: text });
  assert.equal(cachedRequests.length, 1);
  assert.ok(cachedRequests[0][1][1].content.includes(text));
  const missingReplacement = normalize({
    edits: [{ original: "be outsell", category: "grammar", explanation: "Missing replacement must not delete content." }],
    summary: {},
  }, { ...input, student_text: text }).result;
  assert.equal(missingReplacement.corrected_text, text);
  assert.equal(missingReplacement.edits.length, 0);
  const collision = { original: "be outsell", corrected: "outsell", category: "grammar", explanation: "Check the audio." };
  const audited = normalize({
    edits: [collision], uncertain: [collision], summary: { comment_to_student: "Good pronunciation and fluency." },
    scores: { overall: "7", criteria: [{ name: "Pronunciation", score: "7" }, { name: "Fluency", score: "8", justification: "Spoke at a good pace." },
      { name: "Grammar", score: "8", justification: "Excellent pronunciation." },
      { name: "Fluency and Coherence", score: "6", justification: "The idea concludes with an example." }] },
  }, { ...input, student_text: text }).result;
  assert.equal(audited.edits.length, 0);
  assert.equal(audited.speech?.uncertain.length, 1);
  assert.equal(audited.corrected_text, text);
  assert.equal(audited.summary.comment_to_student, "");
  assert.deepEqual(audited.scores?.criteria.map(({ name }) => name), ["Fluency and Coherence"]);
  assert.equal(audited.scores?.overall, null);
  let badReplies = 0;
  const malformed: Llm = async () => ({ text: ++badReplies === 1 ? JSON.stringify({ text }) : "{}", model: "synthetic", tokensIn: 100, tokensOut: 200 });
  await assert.rejects(checkWith(malformed, "synthetic", input, { check: "Review transcript.", review: "Review edits." }), /invalid JSON/);
  assert.equal(badReplies, 3);

  const recording = "/api/class/synthetic/recording/012345678901234567890123.webm";
  const payload = { recording, rec: { recording, transcript: original } };
  const same = speechAnswerSource({ ...payload, rec: { ...payload.rec, speech: selfCheck.speech } });
  assert.equal(speechAnswerSource(payload)?.fingerprint, same?.fingerprint);
  assert.notEqual(speechAnswerSource(payload)?.fingerprint, speechAnswerSource({ ...payload, rec: { ...payload.rec, transcript: text } })?.fingerprint);
  assert.equal(speechAnswerSource({ recording: recording + "2", rec: payload.rec }), null);
  assert.equal(speechAnswerSource({ recording, rec: { recording, transcript: "" } }), null);
  const typed = "I would choose the first photo because it is calmer.";
  assert.equal(speechAnswerSource({ rec: { transcript: typed } })?.transcript, typed);
  assert.equal(speechAnswerSource({ rec: { transcript: typed } })?.recording, null);
  assert.equal(speechAnswerSource(payload)?.recording, recording);
  assert.notEqual(speechAnswerSource({ rec: { transcript: typed } })?.fingerprint,
    speechAnswerSource({ recording, rec: { recording, transcript: typed } })?.fingerprint);
  assert.equal(speechAnswerSource({ recording: null, rec: { recording: null, transcript: "  " } }), null);
  assert.equal(speechSubmissionValue({ rec: { transcript: typed } }), typed);
  assert.equal(speechSubmissionValue({ recording, rec: { recording, transcript: typed } }), recording);
  assert.equal(speechSubmissionValue({ recording, rec: { transcript: typed } }), recording);

  // Legacy homework: keep every spoken word even when the formatter turned I into a.
  const unpunctuated = "have you tried I new exercise how did it go well i enjoyed it what did you learn i learned a lot";
  const polished = homeworkDisplay(unpunctuated,
    "Have you tried a new exercise? How did it go? Well, I enjoyed it. What did you learn? I learned a lot.",
    "How did it go?\nWhat did you learn?");
  assert.ok(sameSpeechWords(polished, unpunctuated));
  assert.match(polished, /I new exercise\?/);
  assert.match(polished, /What did you learn\?\n\nI learned a lot/);
  assert.ok(needsSpeechFormatting("words ".repeat(80) + "."));
  assert.equal(needsSpeechFormatting(polished), false);
  assert.deepEqual(alignSpeechTimes("a word", "A word.", [{ start:2,end:6,fromMs:200,toMs:450 }]),
    [{start:2,end:6,fromMs:200,toMs:450}]);

  const voice = "We do a mistake. I new idea.";
  const check = await checkWith(async () => ({text:JSON.stringify({
    edits: [{original:"do a mistake",corrected:"make a mistake",category:"collocation",explanation:"Word combination."}],
    uncertain:[{original:"I new",corrected:"a new",explanation:"Check the recording."}],
  }),tokensIn:1,tokensOut:1,model:"fixture"}),"fixture",{...input,student_text:voice},
    {check:"",review:"",speechGrammarOnly:true,homeworkLanguage:true,readableSpeech:voice});
  const editable = editableSpeech(check.result);
  assert.deepEqual(editable.edits.map(e=>e.category),["collocation","transcription"]);
  const correction = {...editable.edits[0], type:"improvement" as const,accepted:true as const};
  const removed = cleanFinal({...editable,edits:[correction]},voice,editable.speech)!;
  assert.equal(removed.edits.length,1);
  assert.equal(editableSpeech(removed).speech?.uncertain.length,0);
  assert.equal(removed.edits[0].type,"improvement");
  assert.equal(removed.edits[0].accepted,true);
  assert.equal(moveRemarks(voice,"Actually, "+voice,[correction]).placed[0].start,correction.start+10);
  assert.equal(moveRemarks(voice,voice+" "+voice,[correction]).unplaced.length,1);

  console.log("Homework Speaking: raw and formatted text, exact quotes, surface changes, ASR uncertainty, review budget and source binding passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
