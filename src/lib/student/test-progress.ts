import { checkpointCards, type Answers, type Definition } from "../checkpoints/definition";
import { studentRevision, type RevisionData } from "../checkpoints/revisions";

export type StudyProgress = { done: number; total: number; unit: "sections" | "questions" | "exercises" };

/** Count responses, not points. Reading material and teacher marks never advance the bar. */
export function checkpointProgress(data: RevisionData & { definition: Definition }, answers: Answers, submitted: boolean) {
  let total = 0, done = 0, open = 0, pending = 0;
  for (const card of checkpointCards(data.definition)) {
    for (const item of card.items) {
      total++;
      const phase = submitted && studentRevision(data, item.id)?.phase;
      if (phase === "open") { open++; continue; }
      if (phase === "submitted") pending++;
      const answer = answers[item.id];
      if (submitted || answer?.unknown || (card.type === "record" ? answer?.recording : answer?.value?.trim())) done++;
    }
  }
  return {
    revision: open ? "open" as const : pending ? "submitted" as const : undefined,
    progress: { done, total, unit: "questions" as const },
  };
}
