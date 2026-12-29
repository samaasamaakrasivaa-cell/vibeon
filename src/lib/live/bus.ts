import "server-only";
import { createHash } from "node:crypto";

// Шина событий класса в памяти процесса. Один контейнер приложения — одна шина.
// Для нескольких экземпляров приложения шину переводят на Redis pub/sub (REDIS_URL) без изменения интерфейса.
type Listener = (event: string, data: unknown) => void;
type Bus = { epoch: string; subs: Map<string, Set<Listener>>; presence: Map<string, Map<string, Set<string>>> };
const g = globalThis as unknown as { __bus?: Bus };
const bus = (g.__bus ??= { epoch: crypto.randomUUID(), subs: new Map(), presence: new Map() });

export function subscribe(channel: string, fn: Listener) {
  let set = bus.subs.get(channel);
  if (!set) bus.subs.set(channel, (set = new Set()));
  set.add(fn);
  return () => { set!.delete(fn); if (!set!.size) bus.subs.delete(channel); };
}

export function publish(channel: string, event: string, data: unknown) {
  bus.subs.get(channel)?.forEach((fn: Listener) => { try { fn(event, data); } catch { /* закрытое соединение */ } });
}

// присутствие — по соединениям, а не счётчиком: при переподключении новое соединение открывается раньше,
// чем сервер заметит обрыв старого; закрытие старого убирает только его, человек остаётся «в классе»
export function join(channel: string, userId: string, conn: string) {
  let m = bus.presence.get(channel);
  if (!m) bus.presence.set(channel, (m = new Map()));
  let set = m.get(userId);
  if (!set) m.set(userId, (set = new Set()));
  set.add(conn);
}
export function leave(channel: string, userId: string, conn: string) {
  const m = bus.presence.get(channel);
  const set = m?.get(userId);
  if (!m || !set) return;
  leases.delete(conn);
  set.delete(conn);
  if (!set.size) m.delete(userId);
  if (!m.size) bus.presence.delete(channel);
}
export const online = (channel: string) => [...(bus.presence.get(channel)?.keys() ?? [])];

/** Очередь операций по ключу внутри одного процесса приложения. */
const g2 = globalThis as unknown as { __locks?: Map<string, Promise<unknown>> };
const locks = (g2.__locks ??= new Map());
export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const settled = next.catch(() => undefined);
  locks.set(key, settled);
  void settled.then(() => { if (locks.get(key) === settled) locks.delete(key); });
  return next;
}

// Compare the stream and HTTP read without exposing the group identifier.
// A surviving stream on a draining process can still emit presence.
export function roomChannel(host: string) {
  return createHash("sha256").update(bus.epoch + ":" + host).digest("hex");
}

// Foreground verification is independent of the open socket. A hidden tab
// stops its normal template requests. Disconnected traces cannot be renewed.
const globals = globalThis as typeof globalThis & { __classLeases?: Map<string, number> };
const leases = globals.__classLeases ??= new Map<string, number>();
export function confirmed(channel: string, now = Date.now()) {
  return online(channel).filter(user => [...bus.presence.get(channel)!.get(user)!]
    .some(trace => (leases.get(trace) ?? 0) > now));
}
export function activeElsewhere(host: string, user: string) {
  for (const [channel, members] of bus.presence) {
    if (channel === "class:" + host || !channel.startsWith("class:")) continue;
    for (const trace of members.get(user) ?? []) if ((leases.get(trace) ?? 0) > Date.now()) return true;
  }
  return false;
}
export function confirmStream(channel: string, user: string, trace: string | null) {
  if (!trace || !bus.presence.get(channel)?.get(user)?.has(trace)) return false;
  const fresh = !confirmed(channel).includes(user);
  leases.set(trace, Date.now() + 14_000);
  if (fresh) publish(channel, "presence", {online: confirmed(channel)});
  return true;
}
