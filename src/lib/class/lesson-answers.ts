import { submissionRequired } from "../homework-review";
import { writtenExercise } from "../homework-writing";
import { isHomeworkArrow } from "../homework-arrow";

// Ответы занятия живут в базе по занятию и заданию. Смена урока в классе меняет только шаблон,
// поэтому при возврате нужно снова показать сохранённое, а не пустую пробу и не черновик другого урока.

export type AnswerMap = Record<string, Record<string, unknown>>;

const META = new Set(["gnotes", "corr", "corrSent", "worked", "rounds", "checked", "tries", "hist", "gapRule", "testPass"]);

function scoreValue(v: unknown): number {
  if (typeof v === "string") return v.trim() ? v.trim().length : 0;
  if (typeof v === "number" || typeof v === "boolean") return v ? 1 : 0;
  if (Array.isArray(v)) return v.reduce<number>((sum, item) => sum + scoreValue(item), 0);
  if (v && typeof v === "object") return Object.values(v).reduce<number>((sum, item) => sum + scoreValue(item), 0);
  return 0;
}

/** Сколько в ответе настоящего содержания, без пометок учителя и истории попыток. */
export function answerScore(payload: Record<string, unknown> | undefined): number {
  if (!payload) return 0;
  let score = 0;
  for (const [key, value] of Object.entries(payload)) if (!META.has(key)) score += scoreValue(value);
  return score;
}

/** Берём более полный ответ. Одинаковое содержание оставляет сервер — это то, что уже сохранено. */
export function mergeAnswerMaps(local: AnswerMap | undefined, server: AnswerMap | undefined): AnswerMap {
  const out: AnswerMap = { ...(local ?? {}) };
  for (const [taskId, payload] of Object.entries(server ?? {})) {
    if (answerScore(payload) >= answerScore(out[taskId])) out[taskId] = payload;
  }
  return out;
}

/** Reconcile the saved state without replacing edits or events that arrived during the read. */
export function recoverAnswerMap(
  current: AnswerMap, before: AnswerMap, saved: AnswerMap, taskIds: string[],
): AnswerMap {
  const recovered = { ...current };
  for (const id of taskIds) {
    const now = current[id];
    const previous = before[id];
    const stored = saved[id];
    if (now === previous) {
      if (stored) recovered[id] = stored;
      else delete recovered[id];
    } else if (now) {
      const answer = { ...now };
      for (const key of new Set([...Object.keys(previous ?? {}), ...Object.keys(stored ?? {})])) {
        if (now[key] !== previous?.[key]) continue;
        if (stored && Object.hasOwn(stored, key)) answer[key] = stored[key];
        else delete answer[key];
      }
      recovered[id] = answer;
    }
  }
  return recovered;
}

/** Assigned ordinary cards may still be used during a live lesson, but
 * submitted writing/speech and row discussions have their own lifecycle. */
export function canRecoverLessonAnswer(task: { type: string; options?: unknown }, assigned: boolean) {
  return !assigned || (!submissionRequired(task.type, task.options) &&
    !writtenExercise(task) && !isHomeworkArrow(task.type));
}

export type AnswerScope = { revision: string | null; generation: number; assigned: boolean };
export type LearnerAnswerSnapshot = { answers: AnswerMap; scopes: Record<string, AnswerScope>; pinnedAt: number };

const LEARNER_FIELDS = new Set(["ans", "built", "cell", "checked", "corrSent", "fix", "found", "gnotes", "hist",
  "hwDraft", "link", "miss", "ord", "place", "rec", "recording", "sel", "text", "tries", "val", "talk", "talkFinished",
  "worked", "testPass", "gapRule", "rounds", "revisionMatches"]);
export function publicLearnerAnswer(payload: Record<string, unknown>): Record<string, unknown> {
  const out = Object.fromEntries(Object.entries(payload).filter(([key]) =>
    LEARNER_FIELDS.has(key) || /^wordExample:\d+$/.test(key)));
  // A learner needs round identity, not archived answers or unpublished correction drafts.
  if (Array.isArray(out.rounds)) out.rounds = out.rounds.map(round => ({
    at: round?.at, by: round?.by,
  }));
  return out;
}

export function sameAnswerScope(a?: AnswerScope, b?: AnswerScope): boolean {
  return !!a && !!b && a.revision === b.revision && a.generation === b.generation && a.assigned === b.assigned;
}

/** Do not reconcile even a single field of an answer edited while the snapshot was loading.
 * Its next snapshot after the local write settles will be authoritative. */
export function recoverLearnerAnswerMap(current: AnswerMap, before: AnswerMap, saved: AnswerMap, taskIds: string[]): AnswerMap {
  const result = { ...current };
  for (const id of taskIds) {
    if (current[id] !== before[id]) continue;
    if (saved[id]) result[id] = publicLearnerAnswer(saved[id]);
    else delete result[id];
  }
  return result;
}
