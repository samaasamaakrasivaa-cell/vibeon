import { readHomeworkLedger, type CapturedHomeworkEdition, type CapturedHomeworkFact, type HomeworkLedger } from "./homework-observation";

type Composition = Omit<CapturedHomeworkEdition, "version" | "reason" | "withdrawnAt">;

function sameComposition(left: CapturedHomeworkEdition, right: Composition) {
  return left.dueAt === right.dueAt && left.categoriesEnabled === right.categoriesEnabled &&
    left.exercises.length === right.exercises.length && left.exercises.every(exercise =>
      right.exercises.some(item => item.id === exercise.id && item.generation === exercise.generation &&
        item.planVersion === exercise.planVersion && item.format === exercise.format &&
        item.tracked === exercise.tracked && item.priority === exercise.priority));
}

// This helper belongs at a verified mutation, while the recipient's lesson is
// locked. Only first issuance can establish a known original composition.
export function captureHomeworkEdition(value: unknown, composition: Composition, firstIssue: boolean): HomeworkLedger | null {
  const ledger = readHomeworkLedger(value);
  if (!ledger) return null;
  const versions = ledger.editions.filter(item => item.seriesId === composition.seriesId);
  const previous = versions.at(-1);
  if (!previous && !firstIssue || previous && sameComposition(previous, composition)) return ledger;
  const previousCount = previous?.exercises.filter(exercise => exercise.tracked && exercise.priority === "required").length ?? 0;
  const nextCount = composition.exercises.filter(exercise => exercise.tracked && exercise.priority === "required").length;
  const reason = !previous ? "issued" : nextCount < previousCount ? "reduced" :
    composition.exercises.length > previous.exercises.length ? "added" : "changed";
  const revision = { ...composition, version: (previous?.version ?? 0) + 1, reason } satisfies CapturedHomeworkEdition;
  const editions = !composition.exercises.length
    ? ledger.editions.map(edition => edition.seriesId === composition.seriesId && edition.withdrawnAt === undefined
      ? { ...edition, withdrawnAt: composition.issuedAt } : edition)
    : ledger.editions;
  return { ...ledger, editions: [...editions, revision] };
}

type Action = {
  seriesId: string; exerciseId: string; generation: number; at: number;
  action: CapturedHomeworkFact["action"];
  filled?: number; skipped?: number; shortSessionId?: string;
};

// Meaningful saves may repeat over time. Singleton facts are idempotent within
// the relevant cycle. The first completion and its fullness never get rewritten.
export function captureHomeworkAction(value: unknown, event: Action): HomeworkLedger | null {
  const ledger = readHomeworkLedger(value);
  if (!ledger) return null;
  const edition = ledger.editions.findLast(item => item.seriesId === event.seriesId && item.issuedAt <= event.at);
  if (!edition || !edition.exercises.some(item => item.id === event.exerciseId && item.generation === event.generation && item.tracked)) return ledger;
  const history = ledger.facts.filter(item => item.seriesId === event.seriesId && item.exerciseId === event.exerciseId && item.generation === event.generation);
  const review = history.findLast(item => item.action === "returned" || item.action === "resubmitted" || item.action === "accepted");
  const cycle = !review ? 1 : review.action === "returned" && event.action === "resubmitted" ? review.cycle + 1 : review.cycle;
  const recurring = event.action === "saved" || event.action === "checked" || event.action === "blocked" || event.action === "unblocked";
  const singleton = event.action === "completed" || event.action === "started" || event.action === "submitted";
  const isReplay = history.some(item => item.action === event.action &&
    (singleton || item.cycle === cycle && (!recurring || item.at === event.at)));
  if (isReplay) return ledger;
  const id = (ledger.facts.length + 1).toString(36);
  const fact = { ...event, id, cycle, version: edition.version, attempt: event.generation + 1 };
  return { ...ledger, facts: [...ledger.facts, fact] };
}
