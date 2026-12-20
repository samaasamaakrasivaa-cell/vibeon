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
  observed: z.boolean(), shortSessionActionsObserved: z.boolean().optional(), exercises: z.array(targetStep),
  comparison: z.object({ variant: id, level: id, frequency: id, calendar: id,
    opportunity: z.enum(["available", "used", "unavailable"]).optional() }).optional(),
});
const factSchema = z.object({
  id, seriesId: id, version: integer, exerciseId: id, generation: integer, attempt: integer, cycle: integer, at: integer,
  action: z.enum(["started", "saved", "checked", "submitted", "completed",
    "returned", "resubmitted", "accepted", "blocked", "unblocked"]), shortSessionId: id.optional(), filled: integer.optional(), skipped: integer.optional(),
  accuracy: z.object({ rubric: id, correct: integer, total: integer }).optional(),
});
export type CapturedHomeworkEdition = z.infer<typeof editionSchema>;
export type CapturedHomeworkFact = z.infer<typeof factSchema>;
type Edition = CapturedHomeworkEdition;
type Fact = CapturedHomeworkFact;
export type HomeworkLedger = { editions: Edition[]; facts: Fact[] };
const scope = { teacherId: id, studentId: id, lessonId: id };
export type ObservedHomeworkIssue = Omit<HomeworkIssue, "exercises"> & Pick<Edition, "exercises" | "shortSessionActionsObserved">;

const scopedEdition = editionSchema.extend(scope);
const scopedFact = factSchema.extend(scope);

export function validateHomeworkEvidence(projected: { issues: readonly ObservedHomeworkIssue[]; facts: readonly HomeworkFact[] }) {
  const invalid = new Set<string>();
  const issues = projected.issues.flatMap(issue => {
    const parsed = scopedEdition.safeParse(issue);
    if (parsed.success) return [parsed.data];
    invalid.add(issue.lessonId);
    return [];
  });
  const facts = projected.facts.flatMap(fact => {
    const parsed = scopedFact.safeParse(fact);
    if (parsed.success) return [parsed.data];
    invalid.add(fact.lessonId);
    return [];
  });
  return { issues: issues.filter(issue => !invalid.has(issue.lessonId)), facts: facts.filter(fact => !invalid.has(fact.lessonId)) };
}
