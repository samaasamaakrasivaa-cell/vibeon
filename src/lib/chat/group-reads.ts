import "server-only";
import { db } from "@/lib/db";
import { CHAT_PAGE_SIZE, type PersonalMessage } from "./messages";

const RECEIPT_LIMIT = 1000;

type Receipts = Record<string, string>;

export function groupChatReads(notify: unknown, groupId: string): Receipts | undefined {
  return (notify as { groupChatReads?: Record<string, Receipts> } | null)?.groupChatReads?.[groupId];
}

export function groupMessageForViewer(message: PersonalMessage, viewer: string, receipts?: Receipts): PersonalMessage {
  return receipts && message.by === viewer && Object.hasOwn(receipts, message.id)
    ? { ...message, read: true }
    : message;
}

/** The caller first checks classroom membership. Only read incoming messages of this group. */
export async function acknowledgeGroupReads(
  groupId: string, reader: string, requested: unknown,
  publishReceipt: (sender: string, ids: string[]) => void,
) {
  const ids = Array.isArray(requested) ? requested.slice(0, CHAT_PAGE_SIZE).filter((id): id is string => typeof id === "string" && id.length <= 60) : [];
  if (!ids.length) return;
  const messages = await db.groupMessage.findMany({
    where: { groupId, id: { in: ids }, senderId: { not: reader }, deletedAt: null },
    select: { id: true, senderId: true, createdAt: true },
  });
  const bySender = new Map<string, Receipts>();
  for (const message of messages) {
    const receipts = bySender.get(message.senderId) ?? {};
    receipts[message.id] = message.createdAt.toISOString();
    bySender.set(message.senderId, receipts);
  }
  await Promise.all([...bySender].map(async ([sender, receipts]) => {
    const readIds = Object.keys(receipts);
    // Keep the latest receipts without treating a gap in history as read.
    const changed = await db.$executeRaw`
      UPDATE "User"
      SET "notify" = jsonb_set("notify", '{groupChatReads}',
        COALESCE("notify"->'groupChatReads', '{}'::jsonb) || jsonb_build_object(${groupId}::text, (
          SELECT jsonb_object_agg("key", "value") FROM (
            SELECT "key", "value"
            FROM jsonb_each_text(COALESCE("notify"->'groupChatReads'->${groupId}, '{}'::jsonb) || ${JSON.stringify(receipts)}::jsonb)
            ORDER BY "value" DESC, "key" DESC
            LIMIT ${RECEIPT_LIMIT}
          ) AS recent
        )))
      WHERE "id" = ${sender}
        AND NOT (COALESCE("notify"->'groupChatReads'->${groupId}, '{}'::jsonb) ?& ${readIds}::text[])
    `;
    if (changed) publishReceipt(sender, readIds);
  }));
}
