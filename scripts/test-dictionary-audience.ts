import assert from "node:assert/strict";
import { saveDictionaryForStudents, type DictionaryCard, type DictionarySaveResult } from "../src/lib/class/dictionary-audience";

const card = (id: string, translation: string | null): DictionaryCard => ({ id, word: "apple", translation, example: null, level: 0 });

async function main() {
const run = async (known: Record<string, DictionaryCard | "other">) => {
  const calls: string[] = [];
  const saved: string[] = [];
  const save = async (studentId: string, input: { translation: string; confirmation?: { id: string; translation: string | null } }): Promise<DictionarySaveResult> => {
    calls.push(studentId);
    const current = known[studentId];
    if (!current) {
      const created = card(studentId, input.translation);
      known[studentId] = created;
      return { status: "added", saved: created, savedTranslation: created.translation };
    }
    if (current === "other") return { status: "changed" };
    const same = current.translation?.toLowerCase() === input.translation.toLowerCase();
    if (same) return { status: "existing", saved: current };
    if (!input.confirmation || input.confirmation.id !== current.id || input.confirmation.translation !== current.translation) {
      return { status: "confirm", existing: { id: current.id, word: current.word, translation: current.translation }, value: input.translation };
    }
    const next = { ...current, translation: `${current.translation};\n${input.translation}` };
    known[studentId] = next;
    return { status: "updated", saved: next, savedTranslation: input.translation };
  };
  const targets = [{ studentId: "a", lessonId: "la" }, { studentId: "b", lessonId: "lb" }];
  const first = await saveDictionaryForStudents(targets, { word: " apple ", translation: " яблоко ", example: "", confirmations: [] }, save, (id) => { saved.push(id); });
  return { first, calls, saved, known };
};

const fresh = await run({});
assert.equal(fresh.first.ok && fresh.first.status, "added");
assert.deepEqual(fresh.saved, ["a", "b"]);
assert.deepEqual(fresh.calls, ["a", "b"]);

const again = await saveDictionaryForStudents(
  [{ studentId: "a", lessonId: "la" }, { studentId: "b", lessonId: "lb" }],
  { word: "apple", translation: "яблоко", example: "", confirmations: [] },
  async (studentId) => ({ status: "existing", saved: card(studentId, "яблоко") }),
  () => {},
);
assert.equal(again.ok && again.status, "existing");

const mixed = await run({ a: card("card-a", "яблоко") });
assert.equal(mixed.first.ok && mixed.first.status, "added");
assert.equal(mixed.known.a && mixed.known.a !== "other" && mixed.known.a.translation, "яблоко");

const needsConfirm = await run({ b: card("card-b", "яблоня") });
assert.equal(needsConfirm.first.ok && needsConfirm.first.status, "confirm");
if (!needsConfirm.first.ok || needsConfirm.first.status !== "confirm") throw new Error("confirm");
assert.equal(needsConfirm.first.savedCount, 1);
assert.equal(needsConfirm.first.savedChange, "added");
assert.equal(needsConfirm.first.savedTranslation, "яблоко");
const unchangedWithPending = await run({ a: card("card-a", "яблоко"), b: card("card-b", "яблоня") });
assert.equal(unchangedWithPending.first.ok && unchangedWithPending.first.status, "confirm");
if (!unchangedWithPending.first.ok || unchangedWithPending.first.status !== "confirm") throw new Error("confirm");
assert.equal(unchangedWithPending.first.savedChange, undefined);
assert.equal(unchangedWithPending.first.savedTranslation, undefined);
assert.deepEqual(needsConfirm.first.pending.map((item) => item.studentId), ["b"]);
assert.equal(needsConfirm.known.b && needsConfirm.known.b !== "other" && needsConfirm.known.b.translation, "яблоня");

const confirmed = await saveDictionaryForStudents(
  [{ studentId: "a", lessonId: "la" }, { studentId: "b", lessonId: "lb" }],
  {
    word: "apple", translation: "яблоко", example: "",
    confirmations: [{ studentId: "b", id: "card-b", translation: "яблоня" }],
  },
  async (studentId, input) => {
    if (studentId === "a") return { status: "existing", saved: card("a", "яблоко") };
    assert.equal(input.confirmation?.id, "card-b");
    return { status: "updated", saved: card("card-b", "яблоня;\nяблоко"), savedTranslation: input.translation };
  },
  () => {},
);
assert.equal(confirmed.ok && confirmed.status, "updated");
assert.equal(confirmed.ok && confirmed.status !== "confirm" && confirmed.savedTranslation, "яблоко");

const ignored = await saveDictionaryForStudents(
  [{ studentId: "a", lessonId: "la" }],
  { word: "apple", translation: "яблоко", example: "", confirmations: [{ studentId: "b", id: "card-b", translation: "яблоня" }] },
  async (_studentId, input) => {
    assert.equal(input.confirmation, undefined);
    return { status: "added", saved: card("a", "яблоко"), savedTranslation: "яблоко" };
  },
  () => {},
);
assert.equal(ignored.ok && ignored.status, "added");

const nobody = await saveDictionaryForStudents([], { word: "apple", translation: "яблоко", example: "", confirmations: [] }, async () => ({ status: "empty" }), () => {});
assert.equal(nobody.ok, false);

console.log("dictionary audience: ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

