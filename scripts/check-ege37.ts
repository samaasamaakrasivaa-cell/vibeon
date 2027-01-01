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
  assert.equal(
    score,
    matrix[signs.filter((s) => s === "−").length]?.[signs.filter((s) => s === "±").length] ?? 0,
  );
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

// Methodology audit: each decision below is tested independently of provider output.
import { language37, locate37, unresolved37, signs37 } from "../src/lib/ege37";
const indirect = extract37(
  "From: Emma\nTell me about your hobby. Do you play tennis, and why? What is your favourite sport?\nAsk three questions about the concert. Write 100–140 words.",
  "ege:manual",
  "a".repeat(64),
);
assert.equal(indirect.incoming[0], "Tell me about your hobby.");
assert.equal(indirect.parts[1].length, 2);
assert(!prompt37.safeParse(indirect).success);
assert(prompt37.safeParse({ ...indirect, checked: true }).success);
const extra = extract37(
  indirect.original.replace("Tell me", "Who knows? Tell me"),
  indirect.sourceId,
  indirect.sourceRevision,
);
assert(!prompt37.safeParse(extra).success);
const mixed = lang("🙂 Yes. What is it? I like it. think think think");
mixed.exclusions = [
  { ...locate37(mixed.field.text, "What is it?"), reason: "quote" },
  { ...locate37(mixed.field.text, "think think think"), reason: "padding" },
];
const scope = scope37(mixed);
assert(scope.valid);
assert.equal(scope.n, 5);
assert.equal(scope.raw, 10);
assert.equal(scope.words[0].start, 2);
assert.equal(scope.words.filter((w) => w.n && w.quote === "think").length, 1);
const head = lang("Moscow\n" + sample(89).field.text);
head.exclusions = [{ line: 1, reason: "address" }];
assert.throws(() => assess37(head, facts()));
assert.equal(scope37(head).branchN, 90);
assert.equal(assess37({ ...head, header: "count" }, facts()).k2, 2);
assert.equal(assess37({ ...head, header: "exclude" }, facts()).reason, "SHORT");
const twice = lang(sample(99).field.text + " Where?");
const repeated = facts();
repeated.questions[1].occurrence = 1;
repeated.questions.push({ ...repeated.questions[1], occurrence: 2, intent: "another key" });
const result = assess37(twice, repeated);
assert("evidenceQ" in result && result.evidenceQ[1].start !== result.evidenceQ[3].start);
assert.equal(result.count, 3);
const broken = lang(cut.field.text.replace("came?", "came\nto the library?"));
const truncated = facts();
truncated.questions[0].quote = "Who came";
assert.throws(() => assess37(broken, truncated));
assert.throws(() => assess37(lang(cut.field.text.replace("came?", "came early?")), truncated));
const tail = scope37(cut).boundary!;
cut.field.spans.push({ kind: "grammar", start: tail.start, end: tail.end });
cut.groups.push({ group: "boundary", route: "LG" });
const q = facts();
assert(unresolved37(q, assess37(cut, q)).some((issue) => issue.includes("141")));
q.word141 = "exclude";
const excluded = assess37(cut, q);
assert("lg" in excluded && excluded.lg === 0);
q.word141 = "include";
const included = assess37(cut, q);
assert("lg" in included && included.lg === 1);
const branches = facts();
branches.components = [true, false, true, true, false].map((met) => ({ met, quote: met ? "Emma" : "" }));
assert.deepEqual(signs37(branches).slice(3), ["±", "±"]);
branches.aspects[0].alternative = "Another defensible meaning";
assert(unresolved37(branches).length === 2);
branches.descriptor = "basic";
branches.aspects[0].resolution = "Teacher confirmed";
assert.deepEqual(unresolved37(branches), []);
const linked = sample(100);
linked.field.spans = [
  { start: 0, end: 4, kind: "grammar" },
  { start: 5, end: 8, kind: "grammar" },
];
linked.groups = [
  { group: "A", route: "LG" },
  { group: "A", route: "LG" },
];
assert(!language37.safeParse(linked).success);
linked.groups[1].dependsOn = 1;
linked.groups[1].cause = "dependent agreement";
assert(language37.safeParse(linked).success);
const related = assess37(linked, facts());
assert("lg" in related && related.lg === 1);
console.log(
  "PASS semantic coverage guards, partial-line exclusions, branch decisions, repeated evidence, question cutoff and cause dependencies",
);

// Public recheck fixture, independent of the sealed semantic benchmark.
const parade = lang(`Dear Maya,

Thanks for your email.

You asked me about sewing. I make bags out of old curtains. My sister often helps me with the handles. I work in the kitchen because the table is large enough to spread the fabric out and there is plenty of light by the window. Last winter we made matching bags for our neighbours and filled them with homemade biscuits. They loved the surprise and asked us to make another pair for their grandchildren. We spent a lovely afternoon choosing ribbons and buttons together. One boy picked a bright yellow button shaped like a sunflower, while his brother insisted on a green ribbon to match his new woollen winter coat.

You mentioned the costume you made for the parade. How long did it take to make? Which materials did you use? What colour was it originally?

I must go now because the bell has just rung. Write back soon.

Best wishes,
Kim`);
const sewing = facts();
sewing.descriptor = "basic";
sewing.aspects = ["I make bags", "My sister", "in the kitchen", "Thanks", "Dear Maya"].map((quote, i) => ({
  quote,
  sign: i < 2 ? "±" : "+",
  why: "example",
  fix: "",
}));
sewing.components = ["Thanks", "", "Dear Maya", "", ""].map((quote) => ({ quote, met: !!quote }));
sewing.questions = ["How long did it take to make?", "Which materials did you use?", "What colour was"].map(
  (quote) => ({ quote, intent: quote, accepted: true, why: "test", fix: "" }),
);
assert.equal(scope37(parade).n, 158);
assert.throws(() => assess37(parade, sewing));
import { revised37 } from "../src/lib/ege37";
import { mask37 } from "../src/lib/ege37-mask";
const third = sewing.questions[2];
third.quote = "What colour was it originally?";
third.accepted = false;
const rejected = assess37(parade, sewing);
assert("evidenceQ" in rejected && rejected.evidenceQ[2].quote === third.quote);
assert.equal(rejected.total, 0);
assert.equal(rejected.count, 2);
const absent = { ...sewing, questions: sewing.questions.slice(0, 2) };
assert(unresolved37(absent, assess37(parade, absent)).some((s) => s.includes("границе")));
const lineBreak = lang(parade.field.text.replace("it originally", "it\noriginally"));
Object.assign(third, {
  quote: "What colour was it",
  boundaryDecision: "continues",
  resolution: "Continuation in the next line",
});
const split = assess37(lineBreak, sewing);
assert("evidenceQ" in split && split.evidenceQ[2].quote.endsWith("originally?"));
assert.equal(split.total, 0);
assert.deepEqual(unresolved37(sewing, split), []);
assert.equal(revised37(third, { quote: "What" }).boundaryDecision, undefined);
assert.equal(revised37(third, { accepted: true }).resolution, undefined);
assert.equal(revised37({ ...sewing.aspects[0], resolution: "prior" }, { sign: "+" }).resolution, undefined);
const allowed = lang(parade.field.text.replace("it originally?", "itt?"));
sewing.questions[2] = { ...sewing.questions[0], quote: "What colour was itt?", intent: "colour" };
assert.equal(assess37(allowed, sewing).total, 5);
const itt = allowed.field.text.indexOf("itt?");
for (const width of [3, 4]) {
  allowed.field.spans = [{ kind: "spelling", start: itt, end: itt + width }];
  allowed.groups = [{ group: "typo", route: "OP" }];
  assert(unresolved37(sewing, assess37(allowed, sewing)).some((x) => x.includes("141")));
  const typo = assess37(allowed, { ...sewing, word141: "include" });
  assert("op" in typo && typo.op === 1);
}
allowed.field.spans = [{ kind: "punctuation", start: itt + 3, end: itt + 4 }];
const punctuation = assess37(allowed, { ...sewing, word141: "include" });
assert("op" in punctuation && punctuation.op === 0);
delete repeated.questions[3].occurrence;
repeated.questions[3].accepted = false;
assert.throws(() => assess37(twice, repeated), /occurrence/);
const reduced = { ...p, parts: [["How"], ["Where"], ["What"]] };
assert(!prompt37.safeParse(reduced).success);
assert(prompt37.safeParse({ ...reduced, checked: true }).success);
const curious = extract37(
  p.original.replace(
    "Where are you? What do you like?",
    "I am curious about your favourite crops. Where do you live? When do you plant them?",
  ),
  p.sourceId,
  p.sourceRevision,
);
assert(curious.incoming[0].includes("curious"));
assert(!prompt37.safeParse(curious).success);
const masked = lang("🙂 Alexandra loves apples. Where? Where?");
masked.exclusions = [{ ...locate37(masked.field.text, "apples"), reason: "quote" }];
const map = mask37(masked.field.text, ["Alexandra"], scope37(masked));
assert(!map.text.includes("Alexandra"));
const range = map.excluded[0];
assert.equal(Array.from(map.text).slice(range.start, range.end).join(""), "apples");
assert.throws(() => map.restore({ quote: "Where?" }), /occurrence/);
const found = { quote: "Where?", occurrence: 2 };
map.restore(found);
assert.equal(
  locate37(masked.field.text, found.quote, found.occurrence).start,
  Array.from(masked.field.text).length - 6,
);
console.log(
  "PASS public recheck 158 words, full spans, 140/141/142, manual decisions, repeated quotes, masked offsets",
);
