import type { TaskOptions, TaskType } from "./catalog";
import { parse, same } from "./parse";

// The choice test and typed gaps have dedicated snapshot / retry protocols.
// Free translations and transformations use the row review workflow.
const keys: Partial<Record<TaskType, readonly string[]>> = {
  gap: ["val"], drag: ["val"], dropdown: ["val"], tf: ["ans"], pairs: ["link"],
  columns: ["place"], picture: ["place"], sentence: ["built"], letters: ["built"],
  textorder: ["ord"], errors: ["found", "miss", "fix"], dictation: ["val"], crossword: ["cell"],
};
type Task = { type: string; options?: unknown };
export function closedKeys(task?: Task | null) {
  const options = task?.options as TaskOptions | null;
  if (!task || options?.checkMode === "instant" || (task.type === "gap" && options?.mode !== "drag")) return;
  return Object.hasOwn(keys, task.type) ? keys[task.type as TaskType] : undefined;
}

export function closedSnapshot(task: Task, answer: Record<string, unknown> = {}) {
  const fields = closedKeys(task);
  if (!fields) return;
  return Object.fromEntries(fields.filter(k => Object.hasOwn(answer, k)).map(k => [k, answer[k]]));
}

const index = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
function validField(key: string, value: unknown) {
  if (key === "ord") return Array.isArray(value) && value.every(index);
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every(v => {
    switch (key) {
      case "val": case "fix": case "cell": return typeof v === "string";
      case "found": case "miss": return typeof v === "boolean";
      case "ans": return v === "T" || v === "F" || v === "NS";
      case "place": case "link": return index(v);
      case "built": return Array.isArray(v) && v.every(index);
      default: return false;
    }
  });
}

export function checkedSnapshot(task: Task & { content: string }, previous: Record<string, unknown>, raw: unknown) {
  const fields = closedKeys(task);
  if (!fields || !raw || typeof raw !== "object" || Array.isArray(raw) || JSON.stringify(raw).length > 20000 ||
      Object.entries(raw).some(([k, v]) => !fields.includes(k) || !validField(k, v))) return null;
  const snapshot = raw as Record<string, unknown>;
  const hist = { ...previous.hist as Record<string, { v: string; ok: boolean }[]> };
  if (["gap","drag","dropdown","errors"].includes(task.type)) {
    const p = parse(task.type as TaskType, task.content);
    if (p.kind === "gaps") p.lines.forEach((line, i) => line.forEach((part, j) => {
      if (part.t !== "gap") return;
      const errors = task.type === "errors";
      const k = errors ? String(i) : i + ":" + j;
      const v = ((errors ? snapshot.fix : snapshot.val) as Record<string, string>)?.[k];
      if (!v?.trim() || (errors && !(snapshot.found as Record<string, boolean>)?.[k])) return;
      const old = hist[k] ?? [];
      if (old.at(-1)?.v !== v) hist[k] = [...old, { v, ok: same(v, part.answers) }];
    }));
  }
  return { ...snapshot, ...(Object.keys(hist).length ? { hist } : {}) };
}
