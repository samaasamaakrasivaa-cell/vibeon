"use server";
import { z } from "zod";
import { getSessionUser } from "../auth/session";
import { recordSupportComparison } from "./support-comparison";

export async function comparedAnswers(input: unknown) {
  const key = z.string().regex(/^[\w-]{1,100}$/);
  const target = z.object({ lessonId: key, taskId: key, generation: z.number().int().nonnegative() }).safeParse(input);
  if (!target.success) return;
  const user = await getSessionUser();
  if (user?.role === "STUDENT") await recordSupportComparison(user, target.data);
}
