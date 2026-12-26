import type { TaskOptions } from "./catalog";
import { parse } from "./parse";

export type TestSelections = Record<number, number[]>;

/** Validate the snapshot without guessing or grading a selection. The task's
 * current options decide whether it permits multiple answers. Old saved
 * payloads are not rewritten on load. */
export function validTestSelections(task: { content: string; options?: unknown }, value: unknown): value is TestSelections {
  const parsed = parse("test", task.content);
  if (parsed.kind !== "test" || !value || typeof value !== "object" || Array.isArray(value)) return false;
  const options = (task.options ?? {}) as TaskOptions;
  return Object.entries(value).every(([key, choices]) => {
    const i = Number(key), question = parsed.qs[i];
    if (!Number.isSafeInteger(i) || i < 0 || String(i) !== key || !question || !Array.isArray(choices)) return false;
    if (!(options.multi || question.correct.length > 1) && choices.length > 1) return false;
    return new Set(choices).size === choices.length && choices.every((c) => Number.isSafeInteger(c) && c >= 0 && c < question.options.length);
  });
}

/** New retries provide an opaque pass token. Legacy rounds continue to be
 * readable without rewriting them; the previous round identifies their pass. */
export function testRoundToken(payload?: Record<string, unknown> | null): string {
  if (typeof payload?.testPass === "string") return `pass:${payload.testPass}`;
  const rounds = Array.isArray(payload?.rounds) ? payload.rounds : [];
  const last = rounds.at(-1) as { at?: unknown } | undefined;
  return typeof last?.at === "string" ? `${rounds.length}:${last.at}` : "0";
}

export const buttonTest = (task?: { type: string; options?: unknown } | null) =>
  task?.type === "test" && (task.options as TaskOptions | null)?.checkMode !== "instant";

/** Authoritative test state includes the pass identity, not just the choices.
 * Absence of the token and history is explicit so a legacy pass can be restored. */
export function testRecoveryFields(payload: Record<string, unknown>, teacher: boolean) {
  const rounds = Array.isArray(payload.rounds) ? payload.rounds : [];
  return {
    ans: payload.ans ?? {}, checked: payload.checked === true,
    testPass: typeof payload.testPass === "string" ? payload.testPass : null,
    rounds: teacher ? rounds : rounds.map(round => ({ at: round?.at, by: round?.by })),
    hist: payload.hist ?? {}, tries: payload.tries ?? {},
  };
}

export function applyTestRecovery(current: Record<string, unknown> | undefined, expected: string | undefined, saved: Record<string, unknown>) {
  if (testRoundToken(current) !== expected) return current;
  return { ...current, ...saved };
}

/** Retries can arrive twice (HTTP and SSE), or after a later attempt. Applying
 * duplicate reset events would erase the first selection of the new attempt.
 * Non-test retries share legacy round identities but cap the history at ten. */
export function isNewRetry(current: Record<string, unknown> | undefined, incoming: Record<string, unknown>) {
  if (testRoundToken(current) === testRoundToken(incoming)) return false;
  const previous = Array.isArray(current?.rounds) ? current.rounds : [];
  const next = Array.isArray(incoming.rounds) ? incoming.rounds : [];
  if (next.length < previous.length) return false;
  const a = previous.at(-1)?.at, b = next.at(-1)?.at;
  return !(typeof a === "string" && typeof b === "string" && b < a);
}
