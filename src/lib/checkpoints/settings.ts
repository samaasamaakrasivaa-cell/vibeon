import { z } from "zod";

export const checkpointPassPercent = 70;

export const checkpointAssignmentSettings = z.object({
  dueDate: z.string().date().nullable(),
  passPercent: z.number().int().min(1).max(100).nullable(),
}).strict();

export type CheckpointAssignmentSettings = z.infer<typeof checkpointAssignmentSettings>;

export function formatCheckpointDueDate(day: string, lang: string) {
  return new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : "en-GB", { dateStyle: "long", timeZone: "UTC" })
    .format(new Date(`${day}T00:00:00Z`));
}
