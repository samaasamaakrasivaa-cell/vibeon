export const MESSAGE_LIMIT = 4000;
export const CHAT_PAGE_SIZE = 50;

export type MessagePosition = { id: string; at: string };
export type ChatPage<T> = { messages: T[]; before: string | null };

export type PersonalMessage = MessagePosition & {
  by: string; text: string; replyTo: string | null; edited: boolean; deleted: boolean;
  revisedAt: string | null; read: boolean; delivered?: boolean;
};

export type SupportMessage = MessagePosition & { fromAdmin: boolean; text: string; read: boolean };

export function personalMessage(row: {
  id: string; senderId: string; text: string; createdAt: Date; replyTo: string | null;
  editedAt: Date | null; deletedAt: Date | null; readAt?: Date | null;
}): PersonalMessage {
  return {
    id: row.id, by: row.senderId, text: row.deletedAt ? "" : row.text, at: row.createdAt.toISOString(),
    replyTo: row.deletedAt ? null : row.replyTo, edited: !!row.editedAt, deleted: !!row.deletedAt,
    revisedAt: (row.deletedAt ?? row.editedAt)?.toISOString() ?? null, read: !!row.readAt,
  };
}

export function messageBody(input: unknown, limit = MESSAGE_LIMIT) {
  const text = typeof input === "string" ? input.trim() : "";
  if (!text) return { ok: false as const, error: "empty" };
  if (text.length > limit) return { ok: false as const, error: "tooLong" };
  return { ok: true as const, text };
}

export function messageRequestId(input: unknown) {
  return typeof input === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(input) ? input : undefined;
}

export function compareMessages(a: MessagePosition, b: MessagePosition) {
  return a.at.localeCompare(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function mergeMessages<T extends MessagePosition>(current: T[], incoming: T[], merge = (_previous: T, next: T) => next) {
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) {
    const previous = byId.get(item.id);
    byId.set(item.id, previous ? merge(previous, item) : item);
  }
  return [...byId.values()].sort(compareMessages);
}

export function mergePersonal(previous: PersonalMessage, next: PersonalMessage): PersonalMessage {
  const message = previous.deleted || (!next.deleted && (previous.revisedAt ?? "") > (next.revisedAt ?? "")) ? previous : next;
  return { ...message, read: previous.read || next.read, delivered: previous.delivered || next.delivered };
}

export function latestMessagePosition(current: MessagePosition | null, incoming: MessagePosition) {
  return !current || compareMessages(current, incoming) < 0 ? incoming : current;
}
