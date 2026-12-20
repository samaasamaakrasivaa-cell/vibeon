import type { LiveState } from "../live/access";

// The group host's JSON also holds personal work. New storage keys must stay private.
const shared = [
  "templatePinnedAt", "contextTranslation", "classNavigation", "rubricId", "spotlight",
  "hidden", "follow", "lockBoard", "page", "timer", "tab", "scriptOpen", "marks",
  "marksShown", "hwErr", "hwErrAt",
] satisfies (keyof LiveState)[];

export function publicClassState(raw: unknown): LiveState {
  const live = (raw ?? {}) as LiveState;
  return Object.fromEntries(shared.filter(k => Object.hasOwn(live, k)).map(k => [k, live[k]]));
}
