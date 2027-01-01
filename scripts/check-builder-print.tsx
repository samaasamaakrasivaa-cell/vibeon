import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PrintTask } from "../src/components/tasks/PrintTask";
import type { TaskData } from "../src/components/tasks/TaskView";

const html = (type: TaskData["type"], content: string, options: TaskData["options"] = {}, keys = false) =>
  renderToStaticMarkup(<PrintTask task={{ id: "fixture-print", type, title: "Synthetic print fixture", content, options }} n={1} keys={keys} />);

const test = "*The shop opens at nine.*\n\nWhen does the shop open?\nNine*\nTen";
const studentTest = html("test", test, { nonum: true, teacherKey: "PRIVATE KEY MARKER", help: { hidden: true, vocab: "PRIVATE HELP MARKER" } });
assert.match(studentTest, /The shop opens at nine\./);
assert.ok(studentTest.indexOf("The shop opens at nine.") < studentTest.indexOf("When does the shop open?"));
assert.match(studentTest, /class="p-nonum"/);
assert.doesNotMatch(studentTest, /PRIVATE KEY MARKER|PRIVATE HELP MARKER|class="pkey"/);
assert.match(html("test", test, { teacherKey: "PRIVATE KEY MARKER" }, true), /PRIVATE KEY MARKER/);
assert.match(html("test", test, {}, true), /Key:<\/b> 1\. a/);
assert.match(html("tf", "A — T\nB — F", { ns: true }), /T \/ F \/ NS/);
assert.match(html("tf", "A — NS\nB — T"), /T \/ F \/ NS/);
assert.doesNotMatch(html("tf", "A — T\nB — F"), /\/ NS/);

const media = { src: "/api/files/fixture.mp3", script: "TRANSCRIPT SENTINEL\nSecond line", showScript: false };
for (const type of ["audio", "video"] as const) {
  const student = html(type, "", media);
  assert.match(student, /fixture\.mp3/);
  assert.doesNotMatch(student, /TRANSCRIPT SENTINEL/);
  assert.doesNotMatch(html(type, "", { ...media, showScript: undefined }), /TRANSCRIPT SENTINEL/);
  assert.match(html(type, "", { ...media, showScript: true }), /TRANSCRIPT SENTINEL/);
  assert.match(html(type, "", media, true), /TRANSCRIPT SENTINEL/);
}
assert.match(html("video", "", { ...media, clipStart: 10, clipEnd: 65 }), /0:10 – 1:05/);
assert.equal(html("note", "PRIVATE NOTE", { teacherOnly: true }), "");
assert.equal(html("note", "PRIVATE NOTE", { teacherOnly: true }, true), "");
assert.equal(html("text", "HIDDEN TASK", { hidden: true }), "");
assert.match(html("test", test, { help: { vocab: "Visible assistance" } }), /Visible assistance/);

const images = [{ src: "/api/files/one.png", caption: "One" }, { src: "/api/files/two.png", caption: "Two", size: "s" as const }];
const image = html("image", "", { images, answer: true, limitWords: 120 });
assert.match(image, /one\.png/); assert.match(image, /two\.png/);
assert.match(image, /<figcaption>One<\/figcaption>/);
assert.match(image, /class="pimg-small"/);
assert.match(image, /Word limit: 120/);
assert.equal((image.match(/_{60}/g) ?? []).length, 12);
assert.match(html("text", "**bold** and <script>unsafe</script>", { images }), /<b>bold<\/b>/);
assert.doesNotMatch(html("text", "<script>unsafe</script>"), /<script>/);
assert.match(html("text", "Sample", { images }), /one\.png/);
assert.doesNotMatch(html("text", "Sample", { images }), /two\.png/);
const order = html("textorder", "First\nSecond", { images });
assert.match(order, /one\.png/); assert.match(order, /two\.png/);
const pictures = html("picture", "Apple\nPear", { pics: images.map(x => x.src) });
assert.match(pictures, /one\.png/); assert.match(pictures, /two\.png/);
assert.match(pictures, /Apple/); assert.match(pictures, /Pear/);
assert.doesNotMatch(pictures, /class="pkey"|alt="Apple"|alt="Pear"/);
assert.match(html("picture", "Apple\nPear", { pics: images.map(x => x.src) }, true), /Key:<\/b> 1\. Apple; 2\. Pear/);
assert.match(html("essay", "Write an essay.\n\nCompare the options.", { limitWords: 200 }), /Word limit: 200/);
console.log("builder print rendering passed: context, NS, transcript, privacy, keys, images, limits and escaped markup");

const bilingual=html("wordset",'@wordset/v1 {"translation":true,"definition":true,"examples":true,"entries":[{"word":"join","translation":"присоединиться","definition":"to take part","examples":["Join us.","We join in."]}]}');
assert.match(bilingual,/to take part<\/div><div>присоединиться/);
assert.match(bilingual,/Join us\.<\/i><\/div><div><i>We join in\./);
assert.doesNotMatch(bilingual,/@wordset/);

for (const type of ["freecolumns", "freerank"] as const) {
  const content = (type === "freecolumns" ? "Keep\nDitch\n---\n" : "") + "One, two\nThree";
  const printed = html(type, content, { teacherKey: "PRIVATE" }, true);
  assert.match(printed, /One, two/);
  assert.match(printed, /Three/);
  assert.doesNotMatch(printed, /PRIVATE|---/);
}
