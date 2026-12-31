import { typedGap, typedGapMatches } from "./gap-result";
import { parse, same } from "./parse";
import type { TaskType } from "./catalog";

type Card = { type: string; content: string; options: unknown };
type Values = Record<string, unknown>;
type Slot = { id: string; label: string; key: string[]; options?: string[]; field: "val" | "fix" | "ans" };
const signature = (x: unknown) => JSON.stringify(x);
const norm = (s: string) => s.trim().replace(/\s+/g, " ");
const list = (values: unknown) => (values ?? {}) as Values;

// Identify a row by its prompt, not its ordinal. Within a gap row the
// complete sequence of surrounding words and hints must stay the same.
function slots(task: Card): Slot[] {
  const p = parse(task.type as TaskType, task.content);
  switch (p.kind) {
    case "gaps":
      return p.lines.flatMap((row, i) => {
        const errors = task.type === "errors";
        const pattern = row.map((s) =>
          s.t === "text"
            ? ["text", norm(s.v)]
            : ["gap", s.hint, errors ? s.options?.find((o) => !s.answers.includes(o)) : null],
        );
        return row.flatMap((s, j): Slot[] =>
          s.t !== "gap"
            ? []
            : [
                {
                  id: errors ? String(i) : i + ":" + j,
                  field: errors ? "fix" : "val",
                  label: signature([pattern, j]),
                  key: s.answers,
                  options: errors ? undefined : s.options,
                },
              ],
        );
      });
    case "test":
      return p.qs.map((q, i) => ({
        id: String(i),
        field: "ans",
        label: signature([p.context, norm(q.q)]),
        key: q.correct.map((j) => q.options[j]).sort(),
        options: q.options,
      }));
    case "tf":
      return p.items.map((q, i) => ({ id: String(i), field: "ans", label: norm(q.s), key: [q.a] }));
    case "pairsArrow":
      return p.items.map((q, i) => ({ id: String(i), field: "val", label: norm(q.q), key: q.answers }));
    case "lines":
      return task.type === "open"
        ? p.items.map((q, i) => ({ id: String(i), field: "val", label: norm(q), key: [] }))
        : [];
    default:
      return [];
  }
}

function unique(rows: Slot[]) {
  const out = new Map<string, Slot | null>();
  for (const row of rows) out.set(row.label, out.has(row.label) ? null : row);
  return out;
}

export function revisionSlots(old: Card, next: Card) {
  const a = slots(old),
    b = slots(next);
  const from = unique(a),
    to = unique(b);
  const comparable = old.type === next.type;
  // File replacement or reordering changes what a numbered media answer
  // refers to, even if the accompanying plain text remains identical.
  const identity = (card: Card) => {
    const o = list(card.options);
    return signature([
      o.src,
      o.url,
      o.clipStart,
      o.clipEnd,
      !!o.aiTalk,
      !!o.answer,
      o.script,
      (Array.isArray(o.images) ? o.images : []).map((img) => [img.src, img.caption]),
      o.pics ?? [],
    ]);
  };
  const unchanged = comparable && old.content === next.content && identity(old) === identity(next);
  const links = b.flatMap((target, index) => {
    if (!comparable) return [];
    const source = unchanged ? a[index] : to.get(target.label) && from.get(target.label);
    if (!source) return [];
    const changed = signature(source.key) !== signature(target.key);
    return [{ source, target, changed, number: index + 1 }];
  });
  const changed = links.filter((l) => l.changed).map((l) => l.number);
  const uncertain =
    !comparable || (!unchanged && (!links.length || links.length !== a.length || links.length !== b.length));
  function carry(payload: Values, clear: number[]) {
    const out: Values = {};
    const matched: Values = {};
    if (unchanged && !a.length) {
      // Preserve response fields only for cosmetic edits. No grading or
      // discussion keys, prior rounds or published decisions move across.
      for (const [key, v] of Object.entries(payload))
        if (
          ["val", "ans", "sel", "place", "link", "built", "cell", "ord", "text", "rec", "recording", "talk"].includes(
            key,
          ) ||
          /^wordExample:\d+$/.test(key)
        )
          out[key] = v;
    }
    for (const { source: s, target: t, changed, number } of links) {
      const value = list(payload[s.field])[s.id];
      if (value == null || value === "") continue;
      let result = value,
        correct = false;
      if (next.type === "test") {
        if (!Array.isArray(value) || !value.length || !t.options || !s.options) continue;
        const selected = value.map((i) => s.options![i]);
        if (
          selected.some(
            (v) =>
              typeof v !== "string" ||
              s.options!.filter((o) => o === v).length !== 1 ||
              t.options!.filter((o) => o === v).length !== 1,
          )
        )
          continue;
        result = selected.map((v) => t.options!.indexOf(v));
        correct = signature(selected.sort()) === signature(t.key);
      } else {
        if (typeof value !== "string" || (t.options && !t.options.includes(value))) continue;
        correct = typedGap(next) ? typedGapMatches(value, t.key) : same(value, t.key);
      }
      if (changed && !correct && clear.includes(number)) continue;
      out[t.field] ??= {};
      (out[t.field] as Values)[t.id] = result;
      if (t.field === "fix" && list(payload.found)[s.id]) out.found = { ...list(out.found), [t.id]: true };
      if (changed && correct) matched[t.id] = result;
    }
    if (Object.keys(matched).length) out.revisionMatches = matched;
    if (Object.keys(out).length && payload.hwDraft) out.hwDraft = true;
    return out;
  }
  return {
    changed,
    uncertain,
    carry,
    targetFor: (id: string) => links.find((link) => link.source.id === id)?.target.id,
  };
}
