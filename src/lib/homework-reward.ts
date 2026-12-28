/** Student homework reward after a finished exercise. */
export type HomeworkRewardKind = "great" | "good" | "weak" | "sent";

/** All correct on the first try → flames. A few mistakes → applause. More mistakes → a calm smile. */
export function homeworkRewardFromScore(ok: number, total: number, wrongTry: boolean): HomeworkRewardKind {
  if (total <= 0) return "sent";
  if (ok >= total && !wrongTry) return "great";
  if (ok / total > 0.5) return "good";
  return "weak";
}

export function homeworkRewardFromSteps(
  steps: Array<"ok" | "bad" | "todo" | "done"> | null | undefined,
  wrongTry: boolean,
): HomeworkRewardKind {
  if (!steps?.length) return "sent";
  const scored = steps.filter((step) => step === "ok" || step === "bad");
  if (!scored.length) return "sent";
  return homeworkRewardFromScore(scored.filter((step) => step === "ok").length, scored.length, wrongTry);
}
