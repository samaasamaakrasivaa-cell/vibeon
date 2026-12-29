import { egeSourceId, type SourceCard } from "./ege-source";
import { comparisonOptionsSchema, visionOptionsSchema } from "./speaking4-options";
import { comparisonSchema, guideSchema } from "./speaking4-comparison";
import { z } from "zod";
import { parseSpeaking4Prompt } from "./ege-prompt-structure";

const id = z.string().trim().min(1).max(100);
const revision = z.string().regex(/^[a-f0-9]{64}$/u);
const photo = z.object({
  who: z.string().trim().min(1).max(240),
  action: z.string().trim().min(1).max(400),
  place: z.string().trim().max(240),
  details: z.string().trim().max(400),
}).strict();

export const speaking4Condition = z.object({
  guide: guideSchema.optional(),
  topic: z.string().trim().min(1).max(400),
  situation: z.string().trim().min(1).max(1700),
  plan: z.string().trim().min(1).max(2500).refine(plan=>plan.split(/\n/u).filter(line=>line.trim()).length===4),
  question: z.string().trim().min(1).max(600),
  photos: z.tuple([photo, photo]),
  differences: z.string().trim().max(1200).optional(),
}).strict();
export type Speaking4Condition = z.infer<typeof speaking4Condition>;

// Only these facts affect the assessment. The optional teacher guide is private.
export function gradingFacts({ topic, situation, plan, question, photos }: Speaking4Condition) {
  return { topic, situation, plan, question, photos: photos.map(({ who, action, place, details }) =>
    ({ who, action, place, details })) };
}

const photoDraft = photo.extend({ who: z.string().trim().max(240), action: z.string().trim().max(400) });
export const speaking4PhotoDescription = z.object({
  comparison: comparisonSchema,
  options: visionOptionsSchema,
  photos: z.tuple([photoDraft, photoDraft]),
  differences: z.string().trim().max(1200).optional(),
});
export const speaking4Confirmation = z.object({
  options: comparisonOptionsSchema.optional().catch(undefined),
  editRevision: z.string().uuid().optional(),
  binding: z.string().uuid(), sourceId: egeSourceId, sourceRevision: revision, condition: speaking4Condition,
});
export type Speaking4Confirmation = z.infer<typeof speaking4Confirmation>;
const base = z.object({ taskId: id, slot: id.optional(), batchId: id.optional(), sourceId: egeSourceId });
export const suggestionFacts = speaking4Condition.pick({ topic: true, plan: true, photos: true });
export const comparisonHintLimit = 300;
export const suggestionCommand = base.extend({
  sourceRevision: revision, expectedBinding: z.string().uuid().optional(),
  // Automatic generation reads the confirmed facts on the server.
  draft: suggestionFacts.optional(),
  hint: z.string().trim().min(1).max(comparisonHintLimit).optional(),
}).strict().refine(input => !input.hint || !!input.draft);
export const speaking4Command = z.discriminatedUnion("action", [
  base.extend({ action: z.literal("read") }).strict(),
  base.extend({ action: z.literal("confirm"), sourceRevision: revision, expectedBinding: z.string().uuid().optional(),
    options: comparisonOptionsSchema.optional(), condition: speaking4Condition }).strict(),
]);
export type Speaking4State = {
  cards?: SourceCard[];
  sources: { id: string; title: string }[];
  linked?: string; recommended?: string;
  confirmed?: Speaking4Confirmation;
  previousBinding?: string;
};
export type Speaking4Preview = {
  sourceRevision: string; originalImages: string[]; originalText?: string; text: string; draft: Speaking4Condition;
};

// Keep the original instructions for comparison. Missing facts are for the teacher to verify.
export function speaking4Draft(text: string, captions: string[] = []): Speaking4Condition {
  const parsed = parseSpeaking4Prompt(text);
  const picture = (index: 0 | 1) => ({
    who: "", action: "", place: "", details: (captions.length === 2 && captions[index].trim()) || parsed.captions[index],
  });
  return { topic: parsed.topic, situation: parsed.situation, plan: parsed.plan.some(Boolean) ? parsed.plan.join("\n") : "",
    question: parsed.question, photos: [picture(0), picture(1)] };
}

export function speaking4Requirements(text: string) {
  return parseSpeaking4Prompt(text).requirements;
}
