import { answerPassages } from "./ai-feedback";
import type { WritingFeedbackInput } from "./production-feedback";
import { WRITING_COVERAGE, WRITING_EDIT_CRITERIA, WRITING_EDIT_DECISIONS, WRITING_EDIT_KINDS, writingRequirements, type WritingRepairInput } from "./writing-pilot";

const string = { type: "string" };
const integer = { type: "integer" };
const array = (items: object) => ({ type: "array", items });
const enumeration = (values: readonly string[]) => ({ type: "string", enum: values });
const fields = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties) });
const keyed = (keys: string[], value: object) => fields(Object.fromEntries(keys.map((id) => [id, value])));
const sources = (input: WritingFeedbackInput) => enumeration(answerPassages(input.answers).flat().map(({ id }) => id));
const status = enumeration(WRITING_COVERAGE);

export function writingOutputSchema(input: WritingFeedbackInput) {
  if (!input.pilot) return;
  const source = sources(input);
  return fields({
    ...assessmentFields(source, input.criteria.map(({ id }) => id), writingRequirements(input.points).map(({ id }) => id)),
    studentSummary: string,
  });
}

function assessmentFields(source: object, criteria: string[], requirements: string[]) {
  const example = fields({ source, comment: string });
  const profile = fields({ accuracy: string, range: string, examples: array(example) });
  const criterion = fields({
    mark: integer, teacher: string, student: string,
    strengths: array(example), growth: array(example),
    recommendations: array(fields({ problem: string, action: string, example: string })),
  });
  return {
    ...(requirements.length ? { requirements: keyed(requirements, fields({ status, reason: string, sources: array(source), example: string })) } : {}),
    ...(criteria.length ? {
      criteria: keyed(criteria, criterion),
      writingEvidence: fields({ criteria: keyed(criteria, fields({ sources: array(source), point: integer, reason: string })) }),
    } : {}),
    ...(criteria.includes("language") ? { language: fields({ vocabulary: profile, grammar: profile }) } : {}),
  };
}

export function writingProofreadSchema(input: WritingFeedbackInput) {
  const ids = writingRequirements(input.points).map(({ id }) => id);
  const criteria = input.criteria.map(({ id }) => id);
  const source = sources(input);
  return fields({
    ...(ids.length ? { coverage: keyed(ids, status) } : {}),
    marks: keyed(criteria, integer),
    basis: keyed([...ids, ...criteria], fields({ reason: string, sources: array(source) })),
    passages: array(fields({
      source,
      edits: array(fields({
        original: string, occurrence: integer, corrected: string,
        category: enumeration(Object.keys(WRITING_EDIT_CRITERIA)), kind: enumeration(WRITING_EDIT_KINDS), explanation: string,
      })),
    })),
  });
}

export function writingRepairSchema(input: WritingRepairInput) {
  const edits = Object.keys(input.repair.edits);
  return fields({
    ...assessmentFields(sources(input), input.repair.criteria, input.repair.requirements),
    ...(edits.length ? { edits: keyed(edits, fields({
      decision: enumeration(WRITING_EDIT_DECISIONS),
      category: enumeration(Object.keys(WRITING_EDIT_CRITERIA)), kind: enumeration(WRITING_EDIT_KINDS), reason: string,
    })) } : {}),
    ...(input.repair.criteria.length ? { studentSummary: string } : {}),
  });
}
