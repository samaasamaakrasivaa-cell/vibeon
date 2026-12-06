import "server-only";
import { db } from "@/lib/db";
import { compareMessages, type MessagePosition, type PersonalMessage } from "./messages";

/** One outgoing watermark per conversation, stored separately from read marks. */
export type ChatScope = `personal:${string}` | `group:${string}`;

export function chatDeliveryPosition(notify: unknown, scope: ChatScope): string | undefined {
  const value = (notify as { chatDelivery?: Record<string, unknown> } | null)?.chatDelivery?.[scope];
  return typeof value === "string" ? value : undefined;
}

const positionKey = ({ at, id }: MessagePosition) => `${at}/${id}`;

export function deliveryForViewer(message: PersonalMessage, viewer: string, watermark?: string): PersonalMessage {
  return watermark && message.by === viewer && positionKey(message) <= watermark
    ? { ...message, delivered: true }
    : message;
}

/** The caller first checks the learner/teacher or classroom membership. */
export async function acknowledgeChatDelivery(
  scope: ChatScope, reader: string, requested: unknown,
  publishReceipt: (sender: string, through: MessagePosition) => void,
) {
  const ids = Array.isArray(requested) ? requested.slice(0, 60).filter((id): id is string => typeof id === "string" && id.length <= 60) : [];
  if (!ids.length) return;
  const [kind, id] = scope.split(":", 2);
  const where = { id: { in: ids }, senderId: { not: reader }, deletedAt: null };
  const select = { id: true, senderId: true, createdAt: true } as const;
  const messages = kind === "group"
    ? await db.groupMessage.findMany({ where: { ...where, groupId: id }, select })
    : await db.message.findMany({ where: { ...where, studentId: id }, select });
  const bySender = new Map<string, MessagePosition>();
  for (const message of messages) {
    const position = { id: message.id, at: message.createdAt.toISOString() };
    const previous = bySender.get(message.senderId);
    if (!previous || compareMessages(previous, position) < 0) bySender.set(message.senderId, position);
  }
  await Promise.all([...bySender].map(async ([sender, through]) => {
    const key = positionKey(through);
    const changed = await db.$executeRaw`
      UPDATE "User"
      SET "notify" = jsonb_set("notify", '{chatDelivery}',
        COALESCE("notify"->'chatDelivery', '{}'::jsonb) || jsonb_build_object(${scope}::text, ${key}::text))
      WHERE "id" = ${sender}
        AND COALESCE("notify"->'chatDelivery'->>${scope}, '') COLLATE "C" < ${key}
    `;
    if (changed) publishReceipt(sender, through);
  }));
}
