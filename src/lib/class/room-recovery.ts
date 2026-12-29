/** Only explicit, recent commands may move a reader. Clock is server time. */
export function expiredRoomCommand(at: number, serverNow: number | null) {
  return serverNow !== null && serverNow - at > 60_000;
}

/** Filter the wire itself. Client-side member selection is not access control. */
export function learnerRoomEvent(event: string, data: unknown, own: string | null) {
  const { sid, who } = (data ?? {}) as { sid?: string | null; who?: string };
  if (event === "answer" && (data as { key?: string } | null)?.key === "corr") return false;
  if (event === "note" && who === "teacher") return true;
  if (event === "notepoint" && sid === null) return true;
  if (["writingPublished", "word", "answer", "review", "retry", "snote", "note", "notepoint"].includes(event))
    return !!own && sid === own;
  return event !== "classPosition";
}
