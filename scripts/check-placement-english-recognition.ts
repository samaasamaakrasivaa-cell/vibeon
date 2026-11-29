import assert from "node:assert/strict";
import { yandexPlacementStt } from "../src/lib/ai/providers";
import { recognitionEvidence, speechKitRecognition, timingForSpan } from "../src/lib/ai/speechkit-transcript";

const requestAudio = Buffer.alloc(32000 * 31, 0x01);
const nativeFetch = globalThis.fetch;
let calls = 0;
const event = (text: string) => ({ result: { final: { alternatives: [{ text }] } } });
globalThis.fetch = async (input, options) => {
  calls++;
  const url = new URL(String(input));
  if (calls === 1) {
    assert.equal(url.pathname, "/stt/v3/recognizeFileAsync");
    const body = JSON.parse(String(options?.body));
    assert.deepStrictEqual(Buffer.from(body.content, "base64"), requestAudio);
    assert.deepEqual(body.recognitionModel.languageRestriction.languageCode, ["en-US"]);
    assert.equal(body.recognitionModel.audioFormat.rawAudio.audioEncoding, "LINEAR16_PCM");
    return Response.json({ id: "fixture-asr" });
  }
  if (calls === 2) {
    assert.equal(url.pathname, "/operations/fixture-asr");
    return Response.json({ done: true });
  }
  assert.equal(url.searchParams.get("operation_id"), "fixture-asr");
  return new Response([
    JSON.stringify({ result: { partial: { alternatives: [{ text: "ignore draft" }] } } }),
    JSON.stringify(event("I go there yesterday")),
    JSON.stringify(event("we work in a team")),
  ].join("\n"));
};
async function verify() {
  try {
    assert.equal((await yandexPlacementStt(requestAudio)).text, "I go there yesterday.\nWe work in a team.");
    assert.equal(calls, 3);
    console.log("SpeechKit v3 contract passed: complete clip, English language, final sentences, no grammar rewrites.");
  } finally {
    globalThis.fetch = nativeFetch;
  }
}
void verify();

const recordedWords = speechKitRecognition(JSON.stringify({ result: { final: { alternatives: [{
  text: "we go home", confidence: "0.84", words: [{ text: "we", startTimeMs: "250", endTimeMs: "460" },
    { text: "go", startTimeMs: "480", endTimeMs: "620" }, { text: "home", startTimeMs: "680", endTimeMs: "930" }],
}] } } }));
assert.equal(recordedWords.text, "We go home.");
assert.deepEqual(timingForSpan(recordedWords.text, recordedWords.words, 3, 11), { fromMs: 480, toMs: 930, confidence: .84 });
assert.deepEqual(recognitionEvidence(recordedWords.text, recordedWords.words), [{ quote: "We go home", confidence: .84 }]);
assert.equal(timingForSpan(recordedWords.text, [], 3, 11), undefined);
const mismatch = speechKitRecognition(JSON.stringify({ result: { final: { alternatives: [{
  text: "we go home", words: [{ text: "go", startTimeMs: "480", endTimeMs: "620" }],
}] } } }));
assert.equal(mismatch.text, "We go home.");
assert.deepEqual(mismatch.words, []);
