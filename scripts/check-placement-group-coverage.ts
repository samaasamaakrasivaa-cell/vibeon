import assert from "node:assert/strict";
import { V6, emptyState, nextCore, type Bank, type CoreItem, type Group, type Ph } from "../src/lib/placement/engine";

const group: Group = {
  id: "comparisons", level: "B1", kind: "grammar", anchor: false,
  name_ru: "Сравнения", what_ru: "", topics: ["comparison", "degree"],
};
const first: CoreItem = {
  id: "first", level: "B1", band: 1, skill: "grammar", group: group.id, topic_id: "comparison",
  type: "brackets", q: "This book is ___ than that one. (good)", accept: ["better"],
  topic_ru: "Сравнение", topic_en: "Comparison", explain_ru: "",
};
const second: CoreItem = { ...first, id: "second", q: "This book is ___ than the last. (bad)", accept: ["worse"] };
const third: CoreItem = { ...first, id: "third", topic_id: "degree", q: "The sooner, the ___. (good)", accept: ["better"] };
const bank: Bank = { groups: [group], core: [first, second, third], reading: [], listening: [], writing: [], speaking: [] };
const state = emptyState("B1");
state.diag = 2;
const add = (item: CoreItem, ph: Ph) => {
  state.core.push({ id: item.id, ph, step: 4 });
  state.items[item.id] = item;
  state.answers[item.id] = { v: "better", ok: true, cf: 1 };
};
for (let i = 0; i < V6.CAP; i++) add({ ...first, id: `earlier-${i}`, level: "A2" }, "q");
add(first, "q");
add(third, "t");
add({ ...first, id: "F-first", type: "fix" }, "c");
add({ ...second, id: "additional" }, "z");
assert.deepEqual(nextCore(state, bank, () => 0), { item: second, ph: "t" });
add(second, "t");
assert.equal(nextCore(state, bank, () => 0), null);
console.log("PASS Adult grammar group minimum beyond the optional cap, without counting Fix duplicates or extra assignments");
