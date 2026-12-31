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
// Before atomic Check, "checked" and "hist" travelled separately. A saved
// Check could outlive the history request. Every new check persists both
// maps (even when empty), and a new pass has its own server token.
export function legacyGapCheck(task: Pick<Task, "type" | "options">, saved?: Record<string, unknown>) {
  return typedGap(task) && (task.options as TaskOptions | null)?.checkMode !== "instant" &&
    saved?.checked === true && !!saved.val && typeof saved.val === "object" && !Array.isArray(saved.val) &&
    !["hist", "tries", "testPass"].some(key => Object.hasOwn(saved, key));
}

export function typedGapMatches(value: string, answers: string[], last?: { v?: unknown; ok?: boolean }, legacy = false) {
  if (!value.trim()) return false;
  if (!answers.some(article)) return same(value, answers);
  // Keep previously credited attempts intact. Never use this exception for a new check.
  if (legacy || (last?.ok && last.v === value)) return same(value, answers);
  return article(value) || same(value, answers.filter(a => !article(a)));
}

export function finalGap(history: Try[] | undefined, value: string, answers: string[], checked: boolean, legacy = false) {
  return !!value?.trim() && ((history?.length ?? 0) >= 3 ||
    ((checked || history?.at(-1)?.v === value) && typedGapMatches(value, answers, history?.at(-1), legacy)));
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
  const legacy = legacyGapCheck(task, previous);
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
    if (reset && old[k]?.trim() && !hist[k]?.length) {
      hist[k] = [{ v: old[k], ok: typedGapMatches(old[k], choices, undefined, legacy) }];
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
  return { val, hist, tries, checked: key === "checked" ? value === true : checked };
}
