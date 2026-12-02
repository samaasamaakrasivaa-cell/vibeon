// Ответы занятия живут в базе по занятию и заданию. Смена урока в классе меняет только шаблон,
// поэтому при возврате нужно снова показать сохранённое, а не пустую пробу и не черновик другого урока.

export type AnswerMap = Record<string, Record<string, unknown>>;

const META = new Set(["gnotes", "corr", "corrSent", "worked", "rounds", "checked", "tries", "hist"]);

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
