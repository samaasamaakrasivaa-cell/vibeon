import assert from "node:assert/strict";
import { checkWith, cleanFinal, restoreSpeechDisplay, scrubWithMap, type CheckInput, type Llm } from "../src/lib/ai/check-core";
import { locateSpeechQuote, readableSpeechText, sameSpeechWords } from "../src/lib/ai/speech-review";
import { SPECS } from "../src/lib/ai/tasks";
import { speechAnswerSource } from "../src/lib/ai/speech-answer-source";

const original = "smart drinks are expected to be outsell legacy watches they fit Daily outfits they they look like come on jewelry it s unnoticable";
const text = "Smart drinks are expected to be outsell legacy watches. They fit daily outfits. They, they look like come on jewelry. It's unnoticable.";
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
for (const fabricated of [text.replace("be outsell", "outsell"), text.replace("come on", "common"), text.replace("They, they", "They"), "I said " + text]) {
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
const personal = "anna visited ben they was happy";
const names = ["Anna", "Ben"];
const masked = scrubWithMap(personal, names);
const privateDisplay = "[имя] visited [имя]. They was happy.";
assert.equal(restoreSpeechDisplay(privateDisplay, personal, masked, names).text, "anna visited ben. They was happy.");
assert.notEqual(readableSpeechText(masked.text, "[Имя] visited [имя]. They was happy."), "[Имя] visited [имя]. They was happy.");

const selfCheck = SPECS.speech.parse(JSON.stringify({ text, remarks: candidates }), { task: "Describe an invention", text: original });
assert.deepEqual(selfCheck.notes.map(({ from }) => from), ["be outsell"]);
assert.deepEqual(selfCheck.speech?.remarks.filter(({ category }) => category === "transcription").map(({ original }) => original),
  ["Smart drinks", "come on", "unnoticable"]);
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
  assert.equal(result.speech?.uncertain.length, 4);
  assert.equal(cleanFinal({ ...result, edits: [...result.edits, { start: text.indexOf("outfits"), end: text.indexOf("outfits") + 7, category: "grammar", corrected: "outfits." }] }, text, result.speech)?.edits.length, 1);
  assert.equal(cleanFinal(result, text, result.speech)?.speech?.uncertain.length, 4);

  const recording = "/api/class/synthetic/recording/012345678901234567890123.webm";
  const payload = { recording, rec: { recording, transcript: original } };
  const same = speechAnswerSource({ ...payload, rec: { ...payload.rec, speech: selfCheck.speech } });
  assert.equal(speechAnswerSource(payload)?.fingerprint, same?.fingerprint);
  assert.notEqual(speechAnswerSource(payload)?.fingerprint, speechAnswerSource({ ...payload, rec: { ...payload.rec, transcript: text } })?.fingerprint);
  assert.equal(speechAnswerSource({ recording: recording + "2", rec: payload.rec }), null);
  assert.equal(speechAnswerSource({ recording, rec: { recording, transcript: "" } }), null);

  console.log("Homework Speaking: raw and formatted text, exact quotes, surface changes, ASR uncertainty, review budget and source binding passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
