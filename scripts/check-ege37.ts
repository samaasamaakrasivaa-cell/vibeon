import assert from "node:assert/strict";
import {
  k1For,
  assess37,
  scope37,
  extract37,
  prompt37,
  type Language37,
  type Facts37,
  type Sign,
} from "../src/lib/ege37";
const matrix = [
  [2, 2, 1, 1, 1, 1, 0],
  [1, 1, 1, 1, 0, 0],
  [1, 1, 0, 0, 0],
];
const counts = [0, 0, 0];
for (let i = 0; i < 729; i++) {
  const signs = Array.from({ length: 6 }, (_, j) => ["+", "±", "−"][Math.floor(i / 3 ** j) % 3] as Sign);
  const score = k1For(signs);
  assert.equal(score, matrix[signs.filter((s) => s === "−").length]?.[signs.filter((s) => s === "±").length] ?? 0);
  counts[score]++;
  for (let j = 0; j < 6; j++) {
    assert.equal(k1For([...signs.slice(j), ...signs.slice(0, j)]), score);
    const improved = signs.slice();
    improved[j] = signs[j] === "−" ? "±" : "+";
    assert(k1For(improved) >= score);
  }
}
assert.deepEqual(counts, [435, 287, 7]);
const lang = (text: string): Language37 => ({ field: { text, spans: [] }, groups: [], exclusions: [] });
const facts = (): Facts37 => ({
  aspects: Array.from({ length: 5 }, () => ({ quote: "Emma", sign: "+", why: "test", fix: "" })),
  questions: ["Who came?", "Where?", "When?"].map((quote) => ({
    quote,
    accepted: true,
    intent: quote,
    why: "test",
    fix: "",
  })),
  organisation: [],
});
const sample = (n: number) => lang("Emma Who came? Where? When?" + " word".repeat(n - 5));
for (const n of [89, 90, 99, 100, 139, 140, 141, 154, 155]) {
  const scope = scope37(sample(n));
  assert.equal(scope.n, n);
  assert.equal(scope37(lang(scope.body)).n, n >= 155 ? 140 : n);
  assert.equal(assess37(sample(n), facts()).total, n < 90 ? 0 : 6);
}
assert.equal(scope37(lang("I’m you've friends’ e-mail he / she 126 204 25 % USA TV")).n, 9);
const missing = facts();
missing.aspects.forEach((a) => (a.sign = "−"));
assert.equal(assess37(sample(100), missing).reason, "COMM_ZERO");
const bad = facts();
bad.aspects[0].quote = "fabricated";
assert.throws(() => assess37(sample(100), bad));
const cut = lang("Emma Where? When?" + " x".repeat(136) + " Who came?" + " tail".repeat(14));
const boundary = assess37(cut, facts());
assert("evidenceQ" in boundary && boundary.evidenceQ[0].exception);
assert.throws(() => assess37(lang("x " + cut.field.text), facts()));
const other = facts();
other.questions[0].accepted = false;
const two = assess37(sample(100), other);
assert("signs" in two && two.signs[3] === "±");
other.questions.push({ ...other.questions[1], quote: "Who came?", intent: "Who?" });
const three = assess37(sample(100), other);
assert("signs" in three && three.signs[3] === "+");
for (const lg of [0, 1, 2, 3, 4, 5, 6])
  for (const op of [0, 1, 2, 3, 4, 5, 6]) {
    const work = sample(100);
    for (let i = 0; i < lg + op; i++) {
      work.field.spans.push({ start: i, end: i + 1, kind: "grammar" });
      work.groups.push({ route: i < lg ? "LG" : "OP", group: String(i) });
    }
    const max = Math.max(lg, op);
    for (let org = 0; org <= 5; org++) {
      const evidence = facts();
      evidence.organisation = Array.from({ length: org }, (_, i) => ({
        quote: "Emma",
        why: "test",
        group: String(i),
        fix: "",
      }));
      const r = assess37(work, evidence);
      assert.equal(r.k1, 2);
      assert.equal(r.k2, org < 2 ? 2 : org < 4 ? 1 : 0);
      assert.equal(r.k3, max < 3 ? 2 : max < 5 ? 1 : 0);
    }
    work.groups.forEach((g) => (g.group = "one"));
    assert.equal(assess37(work, facts()).k3, 2);
    work.field.spans.forEach((s) => (s.countsAsError = false));
    const ignored = assess37(work, facts());
    assert("lg" in ignored && ignored.lg === 0);
  }
const p = extract37(
  "From: Emma\nHow are you? Where are you? What do you like?\nAsk three questions about the school. Write 100–140 words.",
  "ege:manual",
  "a".repeat(64),
);
assert(prompt37.safeParse(p).success);
assert(!prompt37.safeParse({ ...p, focus: "the cancellation" }).success);
assert(!prompt37.safeParse({ ...p, original: p.original.split("Ask")[0] }).success);
console.log("PASS W37 matrix", counts, "volume, A4 boundary, K3, groups, evidence and focus");
