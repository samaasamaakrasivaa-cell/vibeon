import assert from "node:assert/strict";
import { availableDragWord, occupiedDragTiles, parseGapDragTile, type GapDragTile } from "../src/lib/tasks/drag-bank";

// Persisted values are string-only; verify reload, wrong words, clearing,
// replacement, and cross-series isolation without changing answer storage.
const bank = ["the", "a", "the", "a"];
const otherBank = ["the", "an"];
const tile = (index: number, series = 0, taskId = "drag-fixture"): GapDragTile => ({
  taskId, series, index, word: (series === 0 ? bank : otherBank)[index],
});
let values = ["", "", "", ""];
const occupied = () => occupiedDragTiles(bank, values);
const enabled = () => bank.filter((_, i) => !occupied().has(i));
const resolve = (pick: GapDragTile | null) => availableDragWord(pick, "drag-fixture", 0, bank, occupied());
assert.deepEqual(enabled(), bank);
assert.equal(resolve(tile(2)), "the");
values[0] = resolve(tile(2))!;
assert.deepEqual(enabled(), ["a", "the", "a"]);
assert.equal(resolve(tile(0)), undefined); // consumed tile cannot be reused
values[1] = resolve(tile(2))!;
assert.deepEqual(enabled(), ["a", "a"]);
values[0] = "";
assert.deepEqual(enabled(), ["a", "the", "a"]);
values[1] = resolve(tile(3))!; // replace last "the" with "a"
assert.deepEqual(enabled(), ["the", "the", "a"]);
assert.deepEqual(occupiedDragTiles(bank, ["a", "a", "a", "unexpected"]), new Set([1, 3]));
assert.deepEqual(occupiedDragTiles(otherBank, [""]), new Set());
assert.equal(resolve(tile(0, 1)), undefined); // a separate series, same word
assert.equal(resolve(tile(0, 0, "another-task")), undefined);
assert.equal(resolve({ ...tile(0), word: "external" }), undefined);
assert.equal(resolve({ ...tile(0), index: -1 }), undefined);
assert.equal(resolve({ ...tile(0), index: 0.1 }), undefined);
assert.equal(resolve({ ...tile(0), index: 4 }), undefined);
assert.equal(resolve(parseGapDragTile(JSON.stringify(tile(0)))), "the");
assert.equal(resolve(parseGapDragTile("the")), undefined);
assert.equal(parseGapDragTile('{"taskId":"drag-fixture","series":0}'), null);
assert.equal(parseGapDragTile("null"), null);
console.log("gap drag checks passed");
