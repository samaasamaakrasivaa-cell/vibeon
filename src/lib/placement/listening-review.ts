import "server-only";

import { createHash } from "node:crypto";
import type { PState } from "./engine";

type Decision = { source: string; teacherId: string; at: string };

export function listeningReviewSource(state: PState): string | null {
  if (!state.ldone?.length) return null;
  const completed = state.ldone.flatMap((id) => {
    const item = state.items?.[id];
    return item?.type === "listening"
      ? [[item, item.questions.map((q) => state.answers?.[q.id])]]
      : [];
  });
  if (completed.length !== state.ldone.length) return null;
  return createHash("sha256").update(JSON.stringify([state.sdates?.listening, completed])).digest("hex");
}

export function listeningDecisions(review: unknown): Decision[] {
  const history = (review as { listeningDecisions?: unknown } | null)?.listeningDecisions;
  return Array.isArray(history) ? history : [];
}
