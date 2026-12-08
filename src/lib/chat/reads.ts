import "server-only";
import { db } from "@/lib/db";
import { CHAT_PAGE_SIZE, type PersonalMessage } from "./messages";

export type ChatScope = `personal:${string}` | `group:${string}`;
const RECEIPT_LIMIT = 1000;

type Receipts = Record<string, string>;

export function chatReadReceipts(notify: unknown, scope: ChatScope): Receipts | undefined {
  return (notify as { chatReads?: Record<string, Receipts> } | null)?.chatReads?.[scope];
}

export function messageForViewer(message: PersonalMessage, viewer: string, receipts?: Receipts): PersonalMessage {
  return receipts && message.by === viewer && Object.hasOwn(receipts, message.id)
    ? { ...message, seen: true }
    : message;
}

/** The caller first checks access to the conversation. Receipts cover only incoming messages in it. */
export async function acknowledgeChatReads(
  scope: ChatScope, reader: string, requested: unknown,
  publishReceipt: (sender: string, ids: string[]) => void,
) {
  const ids = Array.isArray(requested) ? requested.slice(0, CHAT_PAGE_SIZE).filter((id): id is string => typeof id === "string" && id.length <= 60) : [];
  if (!ids.length) return;
  const [kind, id] = scope.split(":", 2);
  const where = { id: { in: ids }, senderId: { not: reader }, deletedAt: null };
  const select = { id: true, senderId: true } as const;
  const messages = kind === "group"
    ? await db.groupMessage.findMany({ where: { ...where, groupId: id }, select })
    : await db.message.findMany({ where: { ...where, studentId: id }, select });
  const seenAt = new Date().toISOString();
  const bySender = new Map<string, Receipts>();
  for (const message of messages) {
    const receipts = bySender.get(message.senderId) ?? {};
    receipts[message.id] = seenAt;
    bySender.set(message.senderId, receipts);
  }
  await Promise.all([...bySender].map(async ([sender, receipts]) => {
    const readIds = Object.keys(receipts);
    // Keep the latest receipts without treating a gap in history as read.
    const changed = await db.$executeRaw`
      UPDATE "User"
      SET "notify" = jsonb_set("notify", '{chatReads}',
        COALESCE("notify"->'chatReads', '{}'::jsonb) || jsonb_build_object(${scope}::text, (
          SELECT jsonb_object_agg("key", "value") FROM (
            SELECT "key", "value"
            FROM jsonb_each_text(COALESCE("notify"->'chatReads'->${scope}, '{}'::jsonb) || ${JSON.stringify(receipts)}::jsonb)
            ORDER BY "value" DESC, "key" DESC
            LIMIT ${RECEIPT_LIMIT}
          ) AS recent
        )))
      WHERE "id" = ${sender}
        AND NOT (COALESCE("notify"->'chatReads'->${scope}, '{}'::jsonb) ?& ${readIds}::text[])
    `;
    if (changed) publishReceipt(sender, readIds);
  }));
}
