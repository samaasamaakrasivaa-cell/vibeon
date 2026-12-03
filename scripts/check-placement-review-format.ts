import assert from "node:assert/strict";
import { recordingRange } from "../src/lib/placement/recording-range";
import { formattedNoteRun, noteRuns, plainReviewNote } from "../src/lib/placement/review-format";
import { missingTeacherExample } from "../src/lib/placement/ai-feedback";

assert.deepEqual(recordingRange("bytes=2-4", 10), { start: 2, end: 4 });
assert.deepEqual(recordingRange("bytes=8-", 10), { start: 8, end: 9 });
assert.deepEqual(recordingRange("bytes=-2", 10), { start: 8, end: 9 });
assert.deepEqual(recordingRange("bytes=8-20", 10), { start: 8, end: 9 });
for (const value of ["bytes=10-", "bytes=-0", "bytes=-", "bytes=3-1"]) assert.equal(recordingRange(value, 10), false);
assert.equal(recordingRange("bytes=1-2,5-8", 10), null);
assert.equal(recordingRange(null, 10), null);

assert.equal(plainReviewNote("**Strong** and *slight*\n"), "Strong and slight\n");
const note = { text: 'Example <img src=x onerror=alert(1)>', bold: true, italic: true, color: "red" } as const;
assert.deepEqual(noteRuns(formattedNoteRun(note)), [note]);
assert.deepEqual(noteRuns("**Plain historical summary**", false), [{ text: "**Plain historical summary**" }]);
assert.equal(plainReviewNote(formattedNoteRun(note)), note.text);
assert.equal(noteRuns("[[fmt:yellow]]hello[[/fmt]]")[0].color, undefined);
const ai = { scores: { grammar: 3 }, why: { grammar: "Use the past tense." }, summary: "", needsExamples: ["grammar"] };
assert.equal(missingTeacherExample(ai, "grammar", 3, formattedNoteRun({ text: "Use the past tense.", bold: true, color: "blue" })), true);
assert.equal(missingTeacherExample(ai, "grammar", 3, "I travelled to Paris yesterday."), false);
console.log("PASS Placement recording ranges, backward compatible formats, and teacher example validation");
