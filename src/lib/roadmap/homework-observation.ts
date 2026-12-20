import { z } from "zod";
import type { HomeworkFact, HomeworkIssue } from "./homework-completion";

// Homework stamps these facts at its existing transactional write points.
// Actors and lesson IDs are obtained from the enclosing authorized recipient row.
export const homeworkObservationKey = "homeworkObservationV1";
const integer = z.number().int().safe().nonnegative();
const id = z.string().min(1).max(128);
const targetStep = z.object({
  id, generation: integer, format: id, priority: z.enum(["required", "recommended", "optional"]),
  tracked: z.boolean(), planVersion: integer,
});
const editionSchema = z.object({
  seriesId: id, version: integer, issuedAt: integer, dueAt: integer.nullable().optional(),
  nextLessonAt: integer.optional(), withdrawnAt: integer.optional(),
  reason: z.enum(["issued", "added", "reduced", "changed"]), categoriesEnabled: z.boolean(),
  observed: z.boolean(), exercises: z.array(targetStep),
  comparison: z.object({ variant: id, level: id, frequency: id, calendar: id,
    opportunity: z.enum(["available", "used", "unavailable"]).optional() }).optional(),
});
const factSchema = z.object({
  id, seriesId: id, version: integer, exerciseId: id, generation: integer, attempt: integer, cycle: integer, at: integer,
  action: z.enum(["started", "saved", "checked", "submitted", "completed",
    "returned", "resubmitted", "accepted", "blocked", "unblocked"]), filled: integer.optional(), skipped: integer.optional(),
  accuracy: z.object({ rubric: id, correct: integer, total: integer }).optional(),
});
export type CapturedHomeworkEdition = z.infer<typeof editionSchema>;
export type CapturedHomeworkFact = z.infer<typeof factSchema>;
type Edition = CapturedHomeworkEdition;
type Fact = CapturedHomeworkFact;
export type HomeworkLedger = { editions: Edition[]; facts: Fact[] };
type Scope = { teacherId: string; studentId: string; lessonId: string };
export type ObservedHomeworkIssue = Omit<HomeworkIssue, "exercises"> & Pick<Edition, "exercises">;

export function readHomeworkLedger(value: unknown): HomeworkLedger {
  const ledger = value as Partial<HomeworkLedger> | null;
  const editions = Array.isArray(ledger?.editions) ? ledger.editions : [];
  const facts = Array.isArray(ledger?.facts) ? ledger.facts : [];
  // A malformed writer record removes coverage for that lesson. Reading a
  // partially invalid stream as complete would present false negatives.
  const validEditions = z.array(editionSchema).safeParse(editions);
  const validFacts = z.array(factSchema).safeParse(facts);
  return validEditions.success && validFacts.success
    ? { editions: validEditions.data, facts: validFacts.data }
    : { editions: [], facts: [] };
}

export function projectHomeworkLedger(scope: Scope, value: unknown): { issues: ObservedHomeworkIssue[]; facts: HomeworkFact[] } {
  const { editions, facts } = readHomeworkLedger(value);
  return {
    issues: editions.map(edition => ({ ...edition, ...scope })),
    facts: facts.map(fact => ({ ...fact, ...scope, id: JSON.stringify([scope.studentId, scope.lessonId, fact.id]) })),
  };
}
