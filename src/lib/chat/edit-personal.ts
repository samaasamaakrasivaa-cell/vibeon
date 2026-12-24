import "server-only";
import { db } from "../db";
import { messageBody } from "./messages";

/** Call only after checking access to the conversation. The write itself is scoped to the author and conversation. */
export async function editPersonalMessage(studentId: string, senderId: string, id: unknown, input: unknown) {
  const value = messageBody(input);
  if (!value.ok) return value;
  if (typeof id !== "string" || !id || id.length > 60) return { ok: false as const, error: "message" };
  const scope = { id, studentId, senderId, deletedAt: null };
  const { count } = await db.message.updateMany({
    where: scope, data: { text: value.text, editedAt: new Date() },
  });
  const row = count ? await db.message.findFirst({ where: scope }) : null;
  return row ? { ok: true as const, row } : { ok: false as const, error: "message" };
}
