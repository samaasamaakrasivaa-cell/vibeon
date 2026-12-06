import "server-only";
import { chatDeliveryPosition, deliveryForViewer } from "./delivery";
import { db } from "../db";
import { CHAT_PAGE_SIZE, personalMessage, type ChatPage, type SupportMessage } from "./messages";

const orderBy: ({ createdAt: "desc" } | { id: "desc" })[] = [{ createdAt: "desc" }, { id: "desc" }];

function previousRows(cursor: { id: string; createdAt: Date } | null) {
  return cursor ? { OR: [
    { createdAt: { lt: cursor.createdAt } },
    { createdAt: cursor.createdAt, id: { lt: cursor.id } },
  ] } : {};
}

function chatPage<T extends { id: string }, M>(rows: T[], present: (row: T) => M): ChatPage<M> {
  const page = rows.slice(0, CHAT_PAGE_SIZE);
  return { before: rows.length > CHAT_PAGE_SIZE ? (page.at(-1)?.id ?? null) : null, messages: page.reverse().map(present) };
}

export async function personalHistory(studentId: string, before?: string, viewer?: { id: string; notify: unknown }) {
  const cursor = before ? await db.message.findFirst({
    where: { id: before, studentId }, select: { id: true, createdAt: true },
  }) : null;
  if (before && !cursor) return { before: null, messages: [] };
  const rows = await db.message.findMany({ where: { studentId, ...previousRows(cursor) }, orderBy, take: CHAT_PAGE_SIZE + 1 });
  const watermark = viewer && chatDeliveryPosition(viewer.notify, `personal:${studentId}`);
  return chatPage(rows, (row) => {
    const message = personalMessage(row);
    return viewer ? deliveryForViewer(message, viewer.id, watermark) : message;
  });
}

export async function supportHistory(userId: string, before?: string) {
  const cursor = before ? await db.supportMessage.findFirst({
    where: { id: before, userId }, select: { id: true, createdAt: true },
  }) : null;
  if (before && !cursor) return { before: null, messages: [] };
  const rows = await db.supportMessage.findMany({ where: { userId, ...previousRows(cursor) }, orderBy, take: CHAT_PAGE_SIZE + 1 });
  return chatPage(rows, (row): SupportMessage => ({
    id: row.id, fromAdmin: row.fromAdmin, text: row.text, at: row.createdAt.toISOString(), read: !!row.readAt,
  }));
}

/** A read mark belongs to the displayed incoming rows of this conversation. */
export async function readPersonal(studentId: string, readerId: string, ids: string[]) {
  return db.message.updateMany({
    where: { studentId, id: { in: Array.isArray(ids) ? ids.slice(0, CHAT_PAGE_SIZE).filter((id) => typeof id === "string") : [] }, senderId: { not: readerId }, deletedAt: null, readAt: null },
    data: { readAt: new Date() },
  });
}

export async function readSupport(userId: string, fromAdmin: boolean, ids: string[]) {
  return db.supportMessage.updateMany({
    where: { userId, fromAdmin, id: { in: Array.isArray(ids) ? ids.slice(0, CHAT_PAGE_SIZE).filter((id) => typeof id === "string") : [] }, readAt: null }, data: { readAt: new Date() },
  });
}
