import { z } from "zod";
import { writingField } from "./homework-writing";
import { egeSourceId } from "./ege-source";

export const profile = "EGE.EN.W37.2027";
const nonempty = z.string().trim().min(1).max(1000);
const sign = z.enum(["+", "±", "−"]);
export type Sign = z.infer<typeof sign>;
const statement = z.object({ quote: z.string().max(1400), why: nonempty, fix: z.string().max(800) });
export const facts37 = z.object({
  aspects: z.array(statement.extend({ sign })).length(5),
  questions: z.array(statement.extend({ accepted: z.boolean(), intent: nonempty })).max(40),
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
export function extract37(original: string, sourceId: string, sourceRevision: string): Prompt37 {
  const instruction = original.match(/[^.!?\n]*\b(?:3|three)\s+questions\b[^.!?\n]*/i)?.[0].trim() ?? "";
  const letter = instruction ? original.slice(0, original.lastIndexOf(instruction)) : original;
  const qs = Array.from(letter.matchAll(/[^.!?\n]+\?/g), (m) => m[0].trim());
  return {
    original,
    sourceId,
    sourceRevision,
    instruction,
    focus: instruction.split(/\babout\s+/i)[1] ?? "",
    recipient: original.match(/(?:pen[- ]friend[, ]+|From:\s*)([A-Z][a-z]+)/i)?.[1] ?? "",
    incoming: [0, 1, 2].map((i) => qs[i] ?? ""),
    volume: original.match(/\b100\s*[-–—]\s*140\b/)?.[0] ?? "",
  };
}
export const language37 = z
  .object({
    field: writingField,
    groups: z.array(z.object({ route: z.enum(["LG", "OP", "ignore"]), group: nonempty })).max(400),
    exclusions: z
      .array(
        z.object({
          line: z.number().int().positive(),
          reason: z.enum(["service", "address", "quote", "padding"]),
        }),
      )
      .max(100),
  })
  .refine(
    (x) =>
      x.groups.length === x.field.spans.length &&
      new Set(x.exclusions.map((e) => e.line)).size === x.exclusions.length &&
      x.exclusions.every((e) => e.line <= x.field.text.split("\n").length),
  );
export type Language37 = z.infer<typeof language37>;
export function scope37({ field: { text }, exclusions }: Language37) {
  const words: { quote: string; start: number; end: number; n: number; reason?: string }[] = [];
  let offset = 0,
    n = 0;
  for (const [i, line] of text.split("\n").entries()) {
    const reason = exclusions.find((e) => e.line === i + 1)?.reason;
    let position = 0,
      units = 0;
    for (const m of line.matchAll(
      /(?:\d{1,3}(?:[ \u00a0]\d{3})+(?!\d)|[\p{L}\p{N}]+(?:[-’'‑][\p{L}\p{N}]+)*)(?:[ \t]*\/[ \t]*[\p{L}\p{N}]+)*(?:[ \t]*%)?/gu,
    )) {
      units += Array.from(line.slice(position, m.index)).length;
      position = m.index;
      const start = offset + units;
      words.push({ quote: m[0], start, end: start + Array.from(m[0]).length, n: reason ? 0 : ++n, reason });
    }
    offset += Array.from(line).length + 1;
  }
  const chars = Array.from(text);
  const end = n >= 155 ? words.find((w) => w.n === 141)!.start : chars.length;
  return { words, n, end, body: chars.slice(0, end).join(""), tail: chars.slice(end).join("") };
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
  const { n, end, words } = scope37(lang);
  if (n < 90) return { n, total: 0, k1: 0, k2: 0, k3: 0, reason: "SHORT" as const };
  if (!facts) throw Error("missing assessment");
  const evidence = (quote: string, question = false) => {
    const at = text.indexOf(quote);
    if (!quote.trim() || at < 0 || text.lastIndexOf(quote) !== at) throw Error("quote");
    const start = Array.from(text.slice(0, at)).length,
      stop = start + Array.from(quote).length;
    const overlap = words.filter((w) => w.start < stop && w.end > start);
    const last = overlap.at(-1)?.n;
    const finalWord = overlap.at(-1);
    const rest = finalWord && last === 141 ? Array.from(text).slice(finalWord.end).join("") : "";
    const exception =
      n >= 155 &&
      question &&
      last === 141 &&
      overlap[0].n <= 140 &&
      finalWord &&
      stop >= finalWord.end &&
      /^[ \t]*(?:[?!.]|\r?\n|$)/u.test(rest);
    if (!last || overlap.some((w) => !w.n) || start >= end || (n >= 155 && last > 140 && !exception))
      throw Error("scope");
    return { quote, start, end: stop, exception: n >= 155 && last === 141 };
  };
  const evidenceA = facts.aspects.map((a) => (a.sign === "−" && !a.quote ? null : evidence(a.quote)));
  const evidenceQ = facts.questions.map((q) => evidence(q.quote, true));
  const accepted = facts.questions.filter((q) => q.accepted);
  const count = new Set(accepted.map((q) => q.intent.trim().toLowerCase())).size;
  if (new Set(accepted.map((q) => q.quote)).size !== accepted.length) throw Error("duplicate");
  const signs = facts.aspects.map((a) => a.sign);
  signs.splice(3, 0, count >= 3 ? "+" : count === 2 ? "±" : "−");
  const k1 = k1For(signs);
  const common = { n, signs, count, evidenceA, evidenceQ, k1 };
  if (!k1) return { ...common, k2: 0, k3: 0, total: 0, reason: "COMM_ZERO" as const };
  const org = new Set(
    facts.organisation.map((o) => {
      evidence(o.quote);
      return o.group;
    }),
  );
  if (exclusions.some((e) => e.reason === "address")) org.add("address");
  const lg = new Set<string>(),
    op = new Set<string>();
  const findings = spans.map((s, i) => {
    const start = Array.from(text.slice(0, s.start)).length,
      stop = Array.from(text.slice(0, s.end)).length;
    const { route, group } = groups[i];
    const active = stop <= end && !words.some((w) => !w.n && start < w.end && stop > w.start);
    if (active && route !== "ignore" && s.countsAsError !== false) (route === "LG" ? lg : op).add(group);
    return { quote: text.slice(s.start, s.end), start, end: stop, active, route, group };
  });
  const k2 = org.size <= 1 ? 2 : org.size <= 3 ? 1 : 0;
  const worst = Math.max(lg.size, op.size),
    k3 = worst <= 2 ? 2 : worst <= 4 ? 1 : 0;
  return { ...common, findings, org: org.size, lg: lg.size, op: op.size, k2, k3, total: k1 + k2 + k3 };
}
export type Report37 = ReturnType<typeof assess37>;
