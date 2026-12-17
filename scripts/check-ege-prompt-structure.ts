import assert from "node:assert/strict";
import { parseSpeaking4Prompt, normalizeWriting38Prompt, parseWriting38Prompt } from "../src/lib/ege-prompt-structure";
import { speaking4Draft, speaking4Requirements } from "../src/lib/ege-speaking-4";
import { inspectEge38Condition } from "../src/lib/ege-writing-38";
import { inferEgeConditionVariant } from "../src/lib/ege-condition";

const speaking = [
  "Task 4.",
  "Imagine that you and your friend are doing a school project",
  "“Reading outdoors”. Leave a voice message to your friend.",
  "Photo 1: A library courtyard",
  "Photo 2: A balcony",
  "In 2.5 minutes be ready to:",
  "E explain your choice of pictures by describing both places",
  "and noting an important difference;",
  "е",
  "mention the advantages of the two ways of reading;",
  "Q mention the disadvantages of each way;",
  "eexpress your opinion on where you would prefer to read",
  "and why.",
  "You will speak for not more than 3 minutes (12–15 sentences).",
  "You have to talk continuously.",
].join("\r\n");
const oral = speaking4Draft(speaking);
assert.equal(oral.topic, "Reading outdoors");
assert.equal(oral.situation, "Imagine that you and your friend are doing a school project\n“Reading outdoors”. Leave a voice message to your friend.");
assert.equal(oral.plan.split("\n").length, 4);
assert.match(oral.plan.split("\n")[0], /both places and noting/u);
assert.equal(oral.plan.split("\n")[1], "mention the advantages of the two ways of reading;");
assert.equal(oral.plan.split("\n")[2], "mention the disadvantages of each way;");
assert.equal(oral.question, "express your opinion on where you would prefer to read and why.");
assert.deepEqual(oral.photos, [
  { who: "", action: "", place: "", details: "A library courtyard" },
  { who: "", action: "", place: "", details: "A balcony" },
]);
assert.deepEqual(speaking4Requirements(speaking), [
  "In 2.5 minutes be ready to:",
  "You will speak for not more than 3 minutes (12–15 sentences).",
  "You have to talk continuously.",
]);
assert.deepEqual(speaking4Draft(speaking, ["Scene one", "Scene two"]).photos.map(({ details }) => details), ["Scene one", "Scene two"]);
const missing = speaking.replace("Q mention the disadvantages of each way;\r\n", "");
assert.equal(parseSpeaking4Prompt(missing).plan[2], "");
assert.equal(speaking4Draft(missing).plan.split("\n")[2], "");
const noQuestion = speaking.replace("eexpress your opinion on where you would prefer to read\r\nand why.\r\n", "");
assert.equal(speaking4Draft(noQuestion).question, "");
const explicitQuestion = speaking.replace("You will speak", "Question: Which space feels more inviting?\r\nYou will speak");
assert.equal(speaking4Draft(explicitQuestion).question, "Which space feels more inviting?");
const prepared = speaking.replace("In 2.5 minutes be ready to:", "You have 2.5 minutes to prepare.\r\nUse the following plan:");
assert.equal(speaking4Draft(prepared).situation, oral.situation);
assert.equal(speaking4Draft(prepared).plan, oral.plan);
const earlyTime = prepared.replace("You have 2.5 minutes to prepare.", "You have 3 minutes to speak.");
assert.equal(speaking4Draft(earlyTime).situation, oral.situation);
assert.equal(speaking4Draft(earlyTime).plan, oral.plan);
assert.deepEqual(parseSpeaking4Prompt("Photo 1\nPhoto 2").captions, ["", ""]);
assert.equal(speaking4Draft("Photo 1\nPhoto 2").situation, "");
assert.equal(speaking4Draft("Task 4\n[Photo 1]             [Photo 2]").situation, "");

const writing = [
  "38.1 Imagine that you are doing a project on how residents use a local library.",
  "You found data from a survey conducted among Testland students. See the table below.",
  "The survey question",
  "“Which activity do you usually choose",
  "at the library?” Choose",
  "one option.",
  "Write 200-250 words. Use the following",
  "plan: E make an opening statement on the subject of the project;",
  "e select and report two or three facts;",
  "О make one or two comparisons based on the facts and",
  "give comments;",
  "— outline a possible problem and suggest a solution;",
  "5. conclude with your opinion and reasons.",
  "Remember to check your answer.",
].join("\n");
const written = parseWriting38Prompt(writing);
assert.equal(written.question, "Which activity do you usually choose at the library?");
assert.ok(written.validQuestion);
assert.ok(written.validPlan);
assert.equal(written.plan.length, 5);
assert.equal(written.plan[2], "make one or two comparisons based on the facts and give comments;");
const normal = normalizeWriting38Prompt(writing);
assert.equal(normalizeWriting38Prompt(normal), normal);
assert.equal((normal.match(/^– /gmu) ?? []).length, 5);
assert.match(normal, /Remember to check your answer\.$/u);
const data = "Studying — 43%\nBorrowing books — 30%\nListening to music — 12%\nReading — 10%\nMeeting friends — 5%";
assert.equal(inspectEge38Condition({ text: writing, data, variant: "38.1" }).textIssue, undefined);
const incomplete = writing.replace("— outline a possible problem and suggest a solution;\n", "");
assert.equal(normalizeWriting38Prompt(incomplete), incomplete);
assert.equal(inspectEge38Condition({ text: incomplete, data, variant: "38.1" }).textIssue, "plan");
assert.equal(inspectEge38Condition({ text: writing.replace(/\?/, "."), data, variant: "38.1" }).textIssue, "question");
const spread = writing.replace("See the table below.", "See the table below.          38.2 Imagine that you are doing another project.");
assert.equal(inferEgeConditionVariant(spread, false), undefined);
assert.equal(inspectEge38Condition({ text: spread, data, variant: "38.1" }).variantIssue, "conflict");

console.log("Passed Speaking №4 and Writing №38 source structure, OCR markers, photo labels, questions, timing, omissions and wrapped plans.");
