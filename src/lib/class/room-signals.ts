// Fixed wire vocabulary. Never accept arbitrary diagnostic objects or strings.
export const signals = [
  "open", "reopen", "close", "error", "offline", "online", "resume",
  "heartbeat", "silent", "channel-change", "reconcile", "read-error",
  "repair-note", "repair-navigation", "receive-note", "receive-navigation",
  "answer", "note", "snote", "show", "here", "notepoint", "other-room", "delivered", "waiting", "applied",
] as const;
export type Signal = typeof signals[number];
export function actionSignal(type: unknown, patch?: unknown): Signal | undefined {
  switch (type) {
    case "answer": case "snote": case "note": case "notepoint": return type;
    case "classNavigate": return "here";
    case "live": return (patch as { spotlight?: unknown } | null)?.spotlight ? "show" : undefined;
  }
}

export function moscow(ms: number) {
  return new Date(ms + 3 * 3600000).toISOString().slice(0, 19).replace("T", " ");
}
export function range(day: string, start: string, end: string, now = Date.now()) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || ![start, end].every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return;
  const local = (time: string) => Date.parse(day + "T" + time + ":00+03:00");
  const from = local(start);
  const until = local(end) + (end < start ? 86400000 : 0);
  if (!Number.isFinite(from) || moscow(from).slice(0, 10) !== day || until <= from || until - from > 2 * 3600000 ||
      until < now - 14 * 86400000 || from > now) return;
  return { from, until };
}

export function decodeReport(raw: string | null) {
  if (!raw || raw.length > 1600) return;
  try {
    const report: unknown = JSON.parse(raw);
    if (!Array.isArray(report) || report.length !== 3) return;
    const [version, connection, rows] = report;
    const code = (v: unknown) => typeof v === "string" && /^[a-f0-9]{12}$/.test(v);
    if (!code(version) || !(connection === "" || code(connection)) ||
        !Array.isArray(rows) || rows.length > 16) return;
    const events = [];
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 4 || !row.every(Number.isSafeInteger)) return;
      const [index, status, delay, age] = row;
      if (!signals[index] || index < 0 || status < 0 || status > 599 || delay < 0 || delay > 300000 || age < 0 || age > 300000) return;
      events.push({ event: signals[index], status, delay, age });
    }
    return { version, connection, events };
  } catch { return; }
}
