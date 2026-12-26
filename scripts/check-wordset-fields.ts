import assert from "node:assert/strict";
import { parseImport, wordCount } from "../src/lib/tasks/import-json";
import { validateBuilderTask } from "../src/lib/tasks/builder-validation";
import { parse } from "../src/lib/tasks/parse";
import {
  convert,
  decodeSet,
  encodeSet,
  importSet,
  pairLists,
  validSet,
  visibleTerms,
} from "../src/lib/tasks/wordset";
import { readWordExample } from "../src/lib/tasks/word-example";
import { revisionSlots } from "../src/lib/tasks/revision-slots";
import { materialContext } from "../src/lib/tasks/image-answer";
const legacy = "1. take part — join in — I take part.\ncat — кошка";
function rows(content: string) {
  const p = parse("wordset", content);
  assert(p.kind === "wordset");
  return p.items;
}
const original = rows(legacy);
assert.deepEqual(original, [
  { word: "take part", tr: "join in", ex: "I take part." },
  { word: "cat", tr: "кошка", ex: "" },
]);
assert.equal(convert(original, "definition").entries[1].definition, "кошка");
const entries = [
  {
    word: "take part",
    definition: "to join in",
    translation: "участвовать",
    examples: ["I take part.", "We take part — every week."],
  },
  { word: "cat", translation: "кошка" },
  { word: "see", definition: "to notice" },
];
const value = importSet(entries, {});
assert(value);
const mixed = decodeSet(value)!;
assert(validSet(mixed));
assert.equal(encodeSet(mixed), value);
assert.equal(rows(value)[0].ex, entries[0].examples!.join("\n"));
const tasks = [
  { type: "wordset", content: legacy },
  { type: "wordset", entries, options: { answer: true } },
  { type: "wordset", content: value },
];
const plan = parseImport(JSON.stringify({ tasks }))!;
assert(!plan.issues?.length);
const saved = plan.units[0].lessons[0].tasks;
assert.equal(wordCount(saved), 8);
assert.equal(saved[0].content, legacy);
assert.equal(saved[1].content, value);
assert.equal(saved[1].options?.answer, true);
assert.equal(saved[2].content, value);
for (const bad of [
  [],
  [{}],
  [{ word: "one" }],
  [{ word: "", translation: "я" }],
  [{ word: "hi", definition: "hello", examples: [""] }],
  [{ word: "hi", definition: "hello", examples: "text" }],
  [{ word: "x", translation: "a".repeat(201) }],
])
  assert.equal(importSet(bad, {}), null);
assert.equal(importSet(entries, { translation: false, definition: false }), null);
assert.equal(validateBuilderTask("wordset", "@wordset/v1 {").ok, false);
const hidden = { ...mixed, translation: false, examples: false, entries: mixed.entries.slice(0, 1) };
assert.deepEqual(visibleTerms(hidden), [{ word: "take part", definition: "to join in", tr: "", ex: "" }]);
assert(!materialContext({ type: "wordset", content: encodeSet(hidden) }).includes("участвовать"));
const pair = pairLists(
  rows("Cat — a pet — This cat sleeps.\nCAT — a feline — This cat sleeps.\nfox — a wild animal"),
  rows("cat — кошка — I see a cat.\nDog — собака"),
);
assert(pair.conflict);
assert.deepEqual(
  pair.entries.map((e) => e.word),
  ["Cat", "fox", "Dog"],
);
assert.deepEqual(pair.entries[0], {
  word: "Cat",
  definition: "a pet; a feline",
  translation: "кошка",
  examples: ["This cat sleeps.", "I see a cat."],
});
const old = { type: "wordset", content: legacy, options: {} };
const answer = { "wordExample:0": { word: "take part", tr: "join in", text: "I take part too." } };
assert.equal(readWordExample(answer["wordExample:0"], original[0]), "I take part too.");
assert.deepEqual(revisionSlots(old, old).carry(answer, []), answer);
assert.deepEqual(revisionSlots(old, { ...old, content: value }).carry(answer, []), {});
console.log(
  "PASS legacy, structured import/export, validation, mixed display, conflict/order and revision isolation",
);
