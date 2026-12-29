import { z } from "zod";
import { writingField } from "./homework-writing";
import { egeSourceId } from "./ege-source";

export const profile = "EGE.EN.W37.2027";
const nonempty = z.string().trim().min(1).max(1000);
const sign = z.enum(["+", "±", "−"]);
export type Sign = z.infer<typeof sign>;
const occurrence = z.number().int().positive().max(20000).optional();
const statement = z.object({
  occurrence,
  alternative: z.string().max(800).optional(),
  resolution: z.string().max(800).optional(),
  quote: z.string().max(1400),
  why: nonempty,
  fix: z.string().max(800),
});
export const facts37 = z.object({
  aspects: z.array(statement.extend({ sign })).length(5),
  questions: z
    .array(
      statement.extend({
        accepted: z.boolean(),
        intent: nonempty,
        languageFix: z.string().max(800).optional(),
        duplicateOf: z.number().int().positive().optional(),
        boundaryDecision: z.enum(["ends", "continues"]).optional(),
      }),
    )
    .max(40),
  components: z
    .array(z.object({ met: z.boolean(), quote: z.string().max(1400), occurrence }))
    .length(5)
    .optional(),
  descriptor: z.enum(["basic", "review"]).optional(),
  descriptorReason: z.string().max(800).optional(),
  word141: z.enum(["include", "exclude"]).optional(),
  organisation: z.array(statement.extend({ group: nonempty })).max(40),
});
export type Facts37 = z.infer<typeof facts37>;
export const prompt37 = z
  .object({
    sourceId: egeSourceId,
    sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
    original: z.string().trim().min(1).max(12000),
    recipient: nonempty,
    incoming: z.array(nonempty).length(3),
    parts: z.array(z.array(nonempty).min(1).max(10)).length(3),
    checked: z.boolean().optional(),
    instruction: nonempty,
    focus: nonempty,
    volume: nonempty,
  })
  .superRefine((p, ctx) => {
    const fail = () =>
      ctx.addIssue({
        code: "custom",
        message: "Проверьте имя, три запроса, инструкцию после письма, тему вопросов и объём.",
      });
    if (p.parts.some((parts, i) => parts.some((part) => !p.incoming[i].includes(part)))) return fail();
    if (ambiguous37(p.original, p.incoming) && !p.checked) return fail();
    let at = p.original.indexOf(p.recipient);
    if (at < 0) return fail();
    for (const part of [...p.incoming, p.instruction]) {
      const index = p.original.indexOf(part, at);
      if (index < 0) return fail();
      at = index + part.length;
    }
    if (
      !p.instruction.includes(p.focus) ||
      !/\b(?:three|3)\s+questions\b/i.test(p.instruction) ||
      !p.original.includes(p.volume) ||
      !/\b100\s*[-–—]\s*140\b/.test(p.volume)
    )
      fail();
  });
export type Prompt37 = z.infer<typeof prompt37>;
export function subrequests37(q: string) {
  return q
    .split(
      /(?:\s*[,;]\s*|\s+(?:and|or)\s+)(?=(?:and\s+)?(?:why|how|what|who|when|where|which|whether|do|does|did|would|can|are|is|will)\b)|(?<=\?)\s+/iu,
    )
    .map((x) => x.trim())
    .filter(Boolean);
}
function candidates(original: string) {
  const body = original.split(/[^.!?\n]*\b(?:3|three)\s+questions\b/iu)[0];
  return Array.from(body.matchAll(/[^.!?\n]+(?:[.!?]|$)/gmu), (m) => m[0].trim()).filter(
    (line) =>
      line.endsWith("?") ||
      /\b(?:tell me|let me know|wonder|would like to know|want to know|describe|explain|write (?:to me )?about|interested in knowing)\b/iu.test(
        line,
      ),
  );
}
export function ambiguous37(original: string, incoming: string[]) {
  const all = candidates(original);
  return (
    all.length !== 3 || all.some((q, i) => q !== incoming[i] || !q.endsWith("?") || subrequests37(q).length > 1)
  );
}
export function extract37(original: string, sourceId: string, sourceRevision: string): Prompt37 {
  const instruction = original.match(/[^.!?\n]*\b(?:3|three)\s+questions\b[^.!?\n]*/i)?.[0].trim() ?? "";
  const qs = candidates(original);
  const incoming = qs.length === 3 ? qs : ["", "", ""];
  return {
    original,
    sourceId,
    sourceRevision,
    instruction,
    focus: instruction.split(/\babout\s+/i)[1] ?? "",
    recipient: original.match(/(?:pen[- ]friend[, ]+|From:\s*)([A-Z][a-z]+)/i)?.[1] ?? "",
    incoming,
    parts: incoming.map(subrequests37),
    volume: original.match(/\b100\s*[-–—]\s*140\b/)?.[0] ?? "",
  };
}
const reason = z.enum(["service", "address", "quote", "padding"]);
const interval = z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive(), reason });
const languageBase = z.object({
  field: writingField,
  groups: z
    .array(
      z.object({
        route: z.enum(["LG", "OP", "ignore"]),
        group: nonempty,
        cause: z.string().max(300).optional(),
        dependsOn: z.number().int().positive().optional(),
      }),
    )
    .max(400),
  exclusions: z.array(z.union([interval, z.object({ line: z.number().int().positive(), reason })])).max(100),
  header: z.enum(["count", "exclude"]).optional(),
});
export const language37 = languageBase.refine(
  (x) => x.groups.length === x.field.spans.length && validGroups37(x) && scope37(x).valid,
);
export type Language37 = z.infer<typeof languageBase>;
const norm = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
export function validGroups37(x: Language37) {
  const roots = new Map<string, string>();
  return x.groups.every((g, i) => {
    const s = x.field.spans[i];
    if (g.dependsOn) {
      const parent = x.groups[g.dependsOn - 1];
      if (!parent || g.dependsOn > i || parent.dependsOn || parent.route === "ignore" || !g.cause?.trim())
        return false;
    }
    if (g.route === "ignore" || g.dependsOn || s.countsAsError === false) return true;
    const signature =
      s.kind +
      "|" +
      (g.cause?.trim().toLowerCase() ||
        JSON.stringify([x.field.text.slice(s.start, s.end).toLowerCase(), s.replacement?.toLowerCase()]));
    const key = g.route + ":" + g.group;
    if (roots.has(key) && (roots.get(key) !== signature || (s.kind === "punctuation" && !g.cause?.trim())))
      return false;
    roots.set(key, signature);
    return true;
  });
}
export function scope37({ field: { text }, exclusions, header }: Language37) {
  const chars = Array.from(text);
  const words: { quote: string; start: number; end: number; n: number; reason?: string }[] = [];
  const lines: { start: number; end: number }[] = [];
  let offset = 0,
    valid = true;
  for (const line of text.split("\n")) {
    let position = 0,
      units = 0;
    for (const m of line.matchAll(
      /(?:\d{1,3}(?:[ \u00a0]\d{3})+(?!\d)|[\p{L}\p{N}]+(?:[-’'‑][\p{L}\p{N}]+)*)(?:[ \t]*\/[ \t]*[\p{L}\p{N}]+)*(?:[ \t]*%)?/gu,
    )) {
      units += Array.from(line.slice(position, m.index)).length;
      position = m.index;
      const start = offset + units;
      words.push({ quote: m[0], start, end: start + Array.from(m[0]).length, n: 0 });
    }
    lines.push({ start: offset, end: offset + Array.from(line).length });
    offset += Array.from(line).length + 1;
  }
  const marked = new Set<number>();
  for (const e of exclusions) {
    const r = "line" in e ? lines[e.line - 1] : e;
    if (!r || r.end <= r.start || r.end > chars.length) {
      valid = false;
      continue;
    }
    const matches = words.filter((w) => w.start < r.end && w.end > r.start);
    if (
      !matches.length ||
      matches[0].start < r.start ||
      matches.at(-1)!.end > r.end ||
      matches.some((w) => marked.has(w.start))
    ) {
      valid = false;
      continue;
    }
    if (
      e.reason === "padding" &&
      (matches.length < 2 || matches.some((w) => norm(w.quote) !== norm(matches[0].quote)))
    ) {
      valid = false;
      continue;
    }
    matches.forEach((w, i) => {
      marked.add(w.start);
      if (i || e.reason !== "padding") w.reason = e.reason;
    });
  }
  const address = words.filter((w) => w.reason === "address").length;
  if (address && !header) valid = false;
  let n = 0;
  for (const w of words) if (!w.reason || (w.reason === "address" && header === "count")) w.n = ++n;
  const end = n >= 155 ? words.find((w) => w.n === 141)!.start : chars.length;
  const boundary = n >= 155 ? words.find((w) => w.n === 141) : undefined;
  const suffix = boundary ? chars.slice(boundary.end).join("") : "";
  const questionEnd = boundary && /^\s*\?/u.test(suffix);
  const ambiguousEnd = boundary && !questionEnd && /^[ \t]*(?:[.!]|\r?\n)/u.test(suffix);
  const branchN = n + (header === "count" ? -address : address);
  return {
    words,
    raw: words.length,
    n,
    valid,
    branchN,
    address,
    end,
    boundary,
    questionEnd,
    ambiguousEnd,
    suffix: suffix.match(/^\s*[?!.]?/u)?.[0] ?? "",
    body: chars.slice(0, end).join(""),
    tail: chars.slice(end).join(""),
  };
}
export function locate37(text: string, quote: string, occurrence = 1) {
  if (!quote.trim() || occurrence < 1) throw Error("quote");
  let at = -1;
  for (let i = 0; i < occurrence; i++) {
    at = text.indexOf(quote, at + 1);
    if (at < 0) throw Error("quote");
  }
  const start = Array.from(text.slice(0, at)).length;
  return { quote, start, end: start + Array.from(quote).length };
}
export function signs37(f: Facts37) {
  const signs = f.aspects.map((a) => a.sign);
  if (f.components) {
    const n = f.components.slice(0, 2).filter((x) => x.met).length;
    const m = f.components.slice(2).filter((x) => x.met).length;
    signs[3] = n === 2 ? "+" : n === 1 ? "±" : "−";
    signs[4] = m === 3 ? "+" : m === 2 ? "±" : "−";
  }
  return signs;
}
export function unresolved37(f: Facts37, report?: Report37) {
  const issues: string[] = [];
  if (!f.components) issues.push("Подтвердите элементы А5 и А6.");
  if (report?.k1 !== 0 && (!f.descriptor || (f.descriptor === "review" && !f.descriptorReason?.trim())))
    issues.push("Сверьте базовый уровень К3 и обоснуйте спорное решение.");
  if (
    [...f.aspects, ...f.questions, ...f.organisation].some((a) => a.alternative?.trim() && !a.resolution?.trim())
  )
    issues.push("Укажите решение по каждой спорной трактовке.");
  if (report && "findings" in report && report.findings.some((x) => x.conditional) && !f.word141)
    issues.push("Уточните К3 для слова 141.");
  return issues;
}
export function k1For(signs: Sign[]) {
  if (signs.length !== 6) throw Error("six aspects");
  const m = signs.filter((s) => s === "−").length,
    h = signs.filter((s) => s === "±").length;
  return m >= 3 || (m === 2 && h >= 2) || (m === 1 && h >= 4) || h === 6 ? 0 : !m && h <= 1 ? 2 : 1;
}
export function assess37(lang: Language37, facts?: Facts37) {
  const {
    field: { text, spans },
    groups,
    exclusions,
  } = lang;
  const { n, end, words, valid, boundary, questionEnd, ambiguousEnd, raw } = scope37(lang);
  if (!valid) throw Error("unresolved volume");
  if (n < 90) return { n, raw, total: 0, k1: 0, k2: 0, k3: 0, reason: "SHORT" as const };
  if (!facts) throw Error("missing assessment");
  const evidence = (a: { quote: string; occurrence?: number }, question = false, manual = false) => {
    const ev = locate37(text, a.quote, a.occurrence);
    const overlap = words.filter((w) => w.start < ev.end && w.end > ev.start);
    const last = overlap.at(-1);
    const exception = !!(
      n >= 155 &&
      question &&
      last?.n === 141 &&
      overlap[0].n <= 140 &&
      ev.end >= last.end &&
      (questionEnd || (ambiguousEnd && manual))
    );
    if (!last?.n || overlap.some((w) => !w.n) || ev.start >= end || (n >= 155 && last.n > 140 && !exception))
      throw Error("scope");
    return { ...ev, exception };
  };
  const signs = signs37(facts);
  const components = facts.components?.map((c) => (c.met ? evidence(c) : null));
  const evidenceA = facts.aspects.map((a, i) =>
    !a.quote && ((i > 2 && components) || signs[i] === "−") ? null : evidence(a),
  );
  const evidenceQ = facts.questions.map((q) =>
    evidence(q, true, q.boundaryDecision === "ends" && !!q.resolution?.trim()),
  );
  const intents = new Set<string>(),
    quotes = new Set<string>(),
    positions = new Set<string>();
  let count = 0;
  const counted = facts.questions.map(() => false);
  facts.questions.forEach((q, i) => {
    const pos = evidenceQ[i].start + ":" + evidenceQ[i].end;
    if ((positions.has(pos) && q.accepted) || (q.duplicateOf && q.duplicateOf > i)) throw Error("duplicate");
    if (!q.accepted || q.duplicateOf) return;
    positions.add(pos);
    const intent = norm(q.intent),
      quote = norm(q.quote);
    if (!intent || !quote) throw Error("meaning");
    if (!intents.has(intent) && !quotes.has(quote)) {
      count++;
      counted[i] = true;
    }
    intents.add(intent);
    quotes.add(quote);
  });
  signs.splice(3, 0, count >= 3 ? "+" : count === 2 ? "±" : "−");
  const k1 = k1For(signs);
  const common = { n, raw, signs, count, counted, evidenceA, evidenceQ, components, k1 };
  if (!k1) return { ...common, k2: 0, k3: 0, total: 0, reason: "COMM_ZERO" as const };
  const org = new Set(
    facts.organisation.map((o) => {
      evidence(o);
      return o.group;
    }),
  );
  if (exclusions.some((e) => e.reason === "address")) org.add("address");
  const lg = new Set<string>(),
    op = new Set<string>();
  const allowance = boundary && evidenceQ.some((q) => q.exception);
  const activeRoots = new Set<number>();
  const findings = spans.map((s, i) => {
    const start = Array.from(text.slice(0, s.start)).length,
      stop = Array.from(text.slice(0, s.end)).length;
    const { route, group } = groups[i];
    const conditional = !!(
      allowance &&
      boundary &&
      start < boundary.end &&
      stop > boundary.start &&
      stop <= boundary.end
    );
    const active =
      (stop <= end || (conditional && facts.word141 === "include")) &&
      !words.some((w) => !w.n && start < w.end && stop > w.start);
    const root = groups[i].dependsOn;
    const dependent = !!root && activeRoots.has(root);
    if (active && !dependent && route !== "ignore" && s.countsAsError !== false) {
      activeRoots.add(i + 1);
      (route === "LG" ? lg : op).add(group);
    }
    return { quote: text.slice(s.start, s.end), start, end: stop, active, conditional, root, route, group };
  });
  const k2 = org.size <= 1 ? 2 : org.size <= 3 ? 1 : 0;
  const worst = Math.max(lg.size, op.size),
    k3 = worst <= 2 ? 2 : worst <= 4 ? 1 : 0;
  return { ...common, findings, org: org.size, lg: lg.size, op: op.size, k2, k3, total: k1 + k2 + k3 };
}
export type Report37 = ReturnType<typeof assess37>;
