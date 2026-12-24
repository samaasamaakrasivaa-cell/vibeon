/** What the open student page should do after reading the pinned lesson. */
export type PinnedLessonDecision = "refresh" | "current" | "ignore";

/**
 * A different lesson is shown immediately, even when the pin clock moved backwards.
 * An older clock for the same lesson is a stale read and must not replace the page.
 */
export function pinnedLessonDecision(
  view: { templateId: string | null; pinnedAt: number; materialRevision?: string },
  result: { templateId: unknown; pinnedAt: unknown; materialRevision?: unknown },
): PinnedLessonDecision {
  if (result.templateId !== null && typeof result.templateId !== "string") return "ignore";
  if (result.templateId !== view.templateId) return "refresh";
  if (typeof result.pinnedAt !== "number" || !Number.isSafeInteger(result.pinnedAt) || result.pinnedAt < view.pinnedAt) return "ignore";
  if (result.pinnedAt !== view.pinnedAt) return "refresh";
  if (view.materialRevision && typeof result.materialRevision === "string" &&
      /^[0-9a-f]{64}$/.test(result.materialRevision) && result.materialRevision !== view.materialRevision) return "refresh";
  return "current";
}
