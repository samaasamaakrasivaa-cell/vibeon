export const CLASS_TABS = ["lesson", "homework", "words", "board"] as const;
export type ClassTab = (typeof CLASS_TABS)[number];
export type ClassLocation = { tab: ClassTab; rubricId: string | null };
export type ClassNavigation = ClassLocation & { at: number; templateId: string | null; pinnedAt?: number };
type NavigationState = { spotlight?: { at: number; pinnedAt?: number } | null; classNavigation?: ClassNavigation };

export function classLocation(value: unknown): ClassLocation | null {
  if (!value || typeof value !== "object") return null;
  const { tab, rubricId } = value as { tab?: ClassTab; rubricId?: unknown };
  if (!tab || !CLASS_TABS.includes(tab)) return null;
  if (tab !== "lesson") return { tab, rubricId: null };
  if (rubricId === null || (typeof rubricId === "string" && /^[A-Za-z0-9_-]{1,60}$/.test(rubricId)))
    return { tab, rubricId };
  return null;
}

export function navigationTime(live: NavigationState | undefined) {
  const validTime = (at: unknown) => typeof at === "number" && Number.isSafeInteger(at) && at > 0 ? at : 0;
  return Math.max(validTime(live?.spotlight?.at), validTime(live?.classNavigation?.at));
}

export function navigationPin(live: NavigationState | undefined) {
  const command = live?.classNavigation?.at === navigationTime(live) ? live?.classNavigation : live?.spotlight;
  return command?.pinnedAt;
}
