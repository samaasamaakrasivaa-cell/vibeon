import assert from "node:assert/strict";
import { TYPES } from "../src/lib/tasks/catalog";
import { difficultyItems, hasFeedbackMenu, wholeDifficulty } from "../src/lib/class/difficulties";

const menus = ["gap", "drag", "dropdown", "errors", "transform", "translate", "test"];
const header = ["freecolumns", "freerank", "essay", "record", "open", "speak", "dictation", "textorder", "tf", "pairs", "columns", "letters",
  "sentence", "picture", "crossword", "mark"];
const optional = ["text", "image", "audio", "video", "link", "wordset", "vocab"];
const display = ["info", "note", "divider"];
assert.deepEqual([...menus, ...header, ...optional, ...display].sort(), Object.keys(TYPES).sort());
for (const type of Object.keys(TYPES)) {
  const task = { type, content: "Tea — T: tea, milk [cup]", options: {} };
  assert.equal(hasFeedbackMenu(type), menus.includes(type), type);
  assert.equal(wholeDifficulty(task), header.includes(type), type);
  if (optional.includes(type)) assert.ok(wholeDifficulty({ ...task, options: { answer: true, images: [{ src: "/local" }] } }), type);
}
assert.ok(wholeDifficulty({ type: "text", content: "Read", options: { markable: true } }));
assert.equal(difficultyItems({ type: "gap", content: "I [am] [here].", options: {} }).length, 2);
assert.equal(difficultyItems({ type: "open", content: "Why?\nWhere?", options: {} }).length, 2);
console.log("Feedback placement and legacy item identities", Object.keys(TYPES).length);
