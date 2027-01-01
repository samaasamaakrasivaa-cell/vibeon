import { parse, same } from "./parse";
import type { TaskOptions } from "./catalog";

type Task = { type: string; options?: unknown; content: string };
type Try = { v: string; ok: boolean };
type Values = Record<string, string>;
export const typedGap = (task?: Pick<Task, "type" | "options"> | null) =>
  task?.type === "gap" && (task.options as TaskOptions | null)?.mode !== "drag";

// A standalone dash explicitly means "no article". General sentence
// normalization strips it, making any punctuation (even ".") look correct.
const article = (answer: string) => /^[-‐–—]$/.test(answer.trim());
// Button checks on main saved the value, Check and history independently.
// Only the saved Check + value determined the grade. History can be stale.
// New checks carry a server-owned version. Resetting another mistake keeps
// only the exact legacy credits whose grade would otherwise change.
type GapRule = { version: 2; preserved?: Values };
export const currentGapRule: GapRule = { version: 2 };

export function legacyGapCheck(task: Pick<Task, "type" | "options">, saved: Record<string, unknown> | undefined, key: string) {
  if (!typedGap(task) || !saved) return false;
  const value = (saved.val as Values | undefined)?.[key];
  if (typeof value !== "string" || !value.trim()) return false;
  if ((task.options as TaskOptions | null)?.checkMode === "instant") {
    // Instant checks have no button snapshot. Only an explicit matching
    // credit can preserve a previously accepted value.
    const last = (saved.hist as Record<string, Try[]> | undefined)?.[key]?.at(-1);
    return last?.ok === true && last.v === value;
  }
  const rule = saved.gapRule as GapRule | undefined;
  if (rule?.version === 2) return rule.preserved?.[key] === value;
  return !Object.hasOwn(saved, "gapRule") && !Object.hasOwn(saved, "testPass") && saved.checked === true;
}

export function typedGapMatches(value: string, answers: string[], legacy = false) {
  if (!value.trim()) return false;
  if (legacy || !answers.some(article)) return same(value, answers);
  return article(value) || same(value, answers.filter(a => !article(a)));
}

export function finalGap(history: Try[] | undefined, value: string, answers: string[], checked: boolean, legacy = false) {
  return !!value?.trim() && ((history?.length ?? 0) >= 3 ||
    ((legacy || checked || history?.at(-1)?.v === value) && typedGapMatches(value, answers, legacy)));
}

// Only the server records attempts. A blur (instant) or Check (button)
// commits its own snapshot, never the last autosave to reach the server.
export function gapChange(task: Task, previous: Record<string, unknown>, key: string,
  value: unknown, meta: { gapValues?: unknown; gapField?: unknown }, teacher: boolean) {
  const instant = (task.options as TaskOptions | null)?.checkMode === "instant";
  const parsed = parse("gap", task.content);
  if (parsed.kind !== "gaps") return null;
  const answers = new Map<string, string[]>();
  parsed.lines.forEach((line, i) => line.forEach((part, j) => {
    if (part.t === "gap") answers.set(i + ":" + j, part.answers);
  }));
  const old = (previous.val ?? {}) as Values;
  const hist = { ...previous.hist as Record<string, Try[]> };
  const tries = { ...previous.tries as Record<string, number> };
  const checked = previous.checked === true;
  const preserved: Values = {};
  const reset = key === "checked" && value === false;
  if (key === "checked" && (instant || teacher || typeof value !== "boolean")) return null;
  const candidate = key === "val" ? value : meta.gapValues ?? old;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate) ||
      JSON.stringify(candidate).length > 20000 ||
      Object.entries(candidate).some(([k,v]) => !answers.has(k) || typeof v !== "string")) return null;
  const val = { ...candidate as Values };
  let remaining = false;
  for (const [k, choices] of answers) {
    const v = val[k] ?? "";
    const legacy = legacyGapCheck(task, previous, k);
    if (legacy && !instant && typedGapMatches(old[k], choices, true) && !typedGapMatches(old[k], choices))
      preserved[k] = old[k];
    if (reset && old[k]?.trim() && !hist[k]?.length) {
      hist[k] = [{ v: old[k], ok: typedGapMatches(old[k], choices, legacy) }];
      tries[k] = Math.max(1, tries[k] ?? 0);
    }
    const locked = finalGap(hist[k], old[k], choices, checked, legacy);
    if ((locked || checked || reset) && v !== (old[k] ?? "")) return null;
    if (locked) continue;
    remaining = true;
    if (reset) delete val[k];
    else if (!teacher && v.trim() && (instant ? meta.gapField === k : key === "checked" && !checked)) {
      const entries = hist[k] ?? [];
      if (!instant || entries.at(-1)?.v !== v) {
        hist[k] = [...entries, { v, ok: typedGapMatches(v, choices) }];
        tries[k] = hist[k].length;
      }
    }
  }
  if (reset && (!checked || !remaining)) return null;
  const gapRule = Object.keys(preserved).length ? { ...currentGapRule, preserved } : currentGapRule;
  return { val, hist, tries, gapRule, checked: key === "checked" ? value === true : checked };
}
