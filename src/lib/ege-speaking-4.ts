import { egeSourceId, type SourceCard } from "./ege-source";
import { z } from "zod";

const id = z.string().trim().min(1).max(100);
const revision = z.string().regex(/^[a-f0-9]{64}$/u);
const photo = z.object({
  who: z.string().trim().min(1).max(240),
  action: z.string().trim().min(1).max(400),
  place: z.string().trim().max(240),
  details: z.string().trim().max(400),
}).strict();

export const speaking4Condition = z.object({
  topic: z.string().trim().min(1).max(400),
  situation: z.string().trim().min(1).max(1700),
  plan: z.string().trim().min(1).max(2500).refine(plan=>plan.split(/\n/u).filter(line=>line.trim()).length===4),
  question: z.string().trim().min(1).max(600),
  photos: z.tuple([photo, photo]),
}).strict();
export type Speaking4Condition = z.infer<typeof speaking4Condition>;
export const speaking4Confirmation = z.object({
  binding: z.string().uuid(), sourceId: egeSourceId, sourceRevision: revision, condition: speaking4Condition,
});
export type Speaking4Confirmation = z.infer<typeof speaking4Confirmation>;
const base = z.object({ taskId: id, batchId: id.optional(), sourceId: egeSourceId });
export const speaking4Command = z.discriminatedUnion("action", [
  base.extend({ action: z.literal("read") }).strict(),
  base.extend({ action: z.literal("confirm"), sourceRevision: revision, expectedBinding: z.string().uuid().optional(),
    condition: speaking4Condition }).strict(),
]);
export type Speaking4State = {
  cards?: SourceCard[];
  sources: { id: string; title: string }[];
  recommended?: string;
  confirmed?: Speaking4Confirmation;
  previousBinding?: string;
};
export type Speaking4Preview = {
  sourceRevision: string; originalImages: string[]; originalText?: string; text: string; draft: Speaking4Condition;
};

// Keep the original instructions for comparison. Missing facts are for the teacher to verify.
export function speaking4Draft(text: string, captions: string[] = []): Speaking4Condition {
  const clean = text.replace(/\*\*|__|==/gu, "").replace(/\r/g, "").trim();
  const topic = clean.match(/\bproject\s*(?:on\s+|about\s+|entitled\s+|called\s+|[:–—]\s*)?["“«]([^"”»]{1,400})["”»]/iu)?.[1]
    ?? clean.match(/\bproject\s+(?:on|about)\s+([^.!?\n]{1,400})/iu)?.[1];
  const body = clean.split(/\b(?:you (?:will )?have \d|you have [a-z]+ minutes?|you will (?:have to )?speak for|remember to speak for)/iu)[0];
  const lines = body.replace(/\s*[•●▪]\s*/gu, "\n• ");
  const start = lines.search(/(?:^|\n)\s*(?:[•·●▪*–—-]|\d[.)])\s*(?:explain|describe|mention|say|give|express|compare|state|talk|justify|comment)\b/imu);
  const items = start < 0 ? [] : lines.slice(start).split(/(?:^|\n)\s*(?:[•·●▪*–—-]|\d[.)])\s*/u)
    .map((item) => item.replace(/\s+/gu, " ").trim()).filter(Boolean);
  const situation = (start < 0 ? body : lines.slice(0, start)).replace(/^task\s*4[.:]?\s*/iu, "").trim();
  const last = items.at(-1) ?? "";
  const picture = (index: number) => ({ who: "", action: "", place: "", details: captions.length === 2 ? captions[index] : "" });
  return { topic: topic?.replace(/\s+/gu, " ").trim() ?? "", situation, plan: items.join("\n"),
    question: /\b(?:opinion|prefer|would|think|choose|whether|why|which)\b/iu.test(last) ? last : "",
    photos: [picture(0), picture(1)] };
}
