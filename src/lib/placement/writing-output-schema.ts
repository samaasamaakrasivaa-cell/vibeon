import { EDIT_CATEGORIES, EDIT_KINDS } from "./ai-feedback";
import type { WritingFeedbackInput } from "./production-feedback";

const string = { type: "string" };
const integer = { type: "integer" };
const array = (items: object) => ({ type: "array", items });
const enumeration = (values: readonly string[]) => ({ type: "string", enum: values });
const fields = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties) });

export function writingOutputSchema(input: WritingFeedbackInput) {
  if (!input.pilot) return;
  const evidence = fields({ source: string, quote: string, comment: string });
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
      reviewed: array(string), coverage: array(array(string)),
      criteria: fields(Object.fromEntries(keys.map((id) => [id, fields({ source: string, quote: string, point: integer, reason: string })]))),
      ...(input.pilot.stage === "resolve" ? { resolution: array(string) } : {}),
    }),
  });
}
