import { EDIT_CATEGORIES, EDIT_KINDS, answerPassages } from "./ai-feedback";
import type { WritingFeedbackInput } from "./production-feedback";

const string = { type: "string" };
const integer = { type: "integer" };
const array = (items: object) => ({ type: "array", items });
const enumeration = (values: readonly string[]) => ({ type: "string", enum: values });
const fields = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties) });

export function writingOutputSchema(input: WritingFeedbackInput) {
  if (!input.pilot) return;
  const source = enumeration(answerPassages(input.answers).flat().map(({ id }) => id));
  const evidence = fields({ source, comment: string });
  const criterion = fields({
    mark: integer, teacher: string, student: string,
    strengths: array(evidence), growth: array(evidence),
    recommendations: array(fields({ problem: string, action: string, example: string })),
  });
  const keys = input.criteria.map(({ id }) => id);
  const profile = fields({ accuracy: string, range: string, examples: array(evidence) });
  return fields({
    coverage: array(fields({ status: enumeration(["full", "partial", "missing"]), reason: string })),
    criteria: fields(Object.fromEntries(keys.map((id) => [id, criterion]))),
    language: fields({ vocabulary: profile, grammar: profile }),
    studentSummary: string,
    edits: array(fields({
      part: integer, original: string, occurrence: integer, corrected: string,
      criterion: enumeration(keys), category: enumeration(EDIT_CATEGORIES), kind: enumeration(EDIT_KINDS),
      explanation: string,
    })),
    writingEvidence: fields({
      reviewed: array(source), coverage: array(array(source)),
      criteria: fields(Object.fromEntries(keys.map((id) => [id, fields({ sources: array(source), point: integer, reason: string })]))),
      ...(input.pilot.stage === "resolve" ? { resolution: fields(Object.fromEntries(input.pilot.disputes?.map((_, index) => [`D${index + 1}`, string]) ?? [])) } : {}),
    }),
  });
}
