import { signals, type Signal } from "@/lib/class/room-signals";

export type Report = ReturnType<typeof roomReport>;

/** Bounded in-memory outbox, carried by the existing foreground pin check. */
export function roomReport() {
  let connection = "";
  let heard = 0;
  const queue: { event: Signal; at: number; delay: number; status: number; connection: string }[] = [];
  const sampled = new Map<Signal, number>();
  const version = process.env.NEXT_PUBLIC_BUILD?.slice(0, 12);
  return {
    hearing() { heard = Date.now(); },
    drop() { heard = 0; },
    trace() { return Date.now() - heard < 27_000 ? connection : ""; },
    bind(id: unknown) {
      if (typeof id === "string" && /^[a-f0-9]{12}$/.test(id)) {
        connection = id; heard = Date.now();
        for (const item of queue) if (!item.connection) item.connection = id; heard = Date.now();
      }
    },
    mark(event: Signal, delay = 0, status = 0) {
      const at = Date.now();
      if (["answer", "snote", "receive-note", "heartbeat", "reconcile"].includes(event) &&
          (status >= 200 && status < 300 || event === "heartbeat" || event === "receive-note") && delay < (event === "heartbeat" ? 26000 : 1500)) {
        if (at - (sampled.get(event) ?? 0) < (event === "heartbeat" || event === "reconcile" ? 60000 : 10000)) return;
        sampled.set(event, at);
      }
      queue.push({ event, at, status, delay: Math.min(300000, Math.max(0, Math.round(delay))), connection });
      if (queue.length > 32) queue.shift();
    },
    packet() {
      const now = Date.now();
      while (queue.length && now - queue[0].at > 300000) queue.shift();
      const batch = queue.slice(0, 16).filter(item => item.connection === queue[0].connection);
      const header = batch.length && version && /^[a-f0-9]{12}$/.test(version)
        ? JSON.stringify([version, batch[0].connection, batch.map(i => [signals.indexOf(i.event), i.status, i.delay, Math.max(0, now - i.at)])])
        : undefined;
      return { header, ack() {
        for (const item of batch) {
          const index = queue.indexOf(item);
          if (index >= 0) queue.splice(index, 1);
        }
      } };
    },
  };
}
