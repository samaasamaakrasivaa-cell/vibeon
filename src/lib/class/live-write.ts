const MAX_WAIT_MS = 850;

/** Leave room for a typing pause, but send a snapshot even while typing continues. */
export function liveWriteDelay(firstEditAt: number, now: number, idleDelay: number, maxWait = MAX_WAIT_MS) {
  return Math.max(0, Math.min(idleDelay, maxWait - (now - firstEditAt)));
}
