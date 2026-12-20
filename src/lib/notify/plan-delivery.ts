import "server-only";
import { db } from "../db";
import { env } from "../env";
import { mailNotice } from "../mail";
import { claimPlanDelivery, PLAN_PENDING, PLAN_SENDING } from "../study/plan-reminders";
import { tgSend } from "./telegram";

type Row = Parameters<typeof claimPlanDelivery>[0];
type Message = NonNullable<Awaited<ReturnType<typeof claimPlanDelivery>>>;

async function send(row: Row, message: Message) {
  const en = message.lang === "EN";
  if (row.channel === "telegram") {
    return tgSend(row.to, message.text, message.link, en ? "Open VibeOn" : "Открыть в VibeOn");
  }
  await mailNotice(row.to, message.text, message.link, env.appUrl + "/student/profile#notify", en ? "en" : "ru");
}

export async function deliverPlan(row: Row, clock: () => Date, dispatch = send) {
  let message: Message | undefined;
  try {
    message = await claimPlanDelivery(row, clock());
  } catch {
    // No provider call on a read failure. A competing claim or cancellation wins.
    await db.delivery.updateMany({
      where: { id: row.id, notificationId: row.notificationId, status: PLAN_PENDING, attempts: row.attempts, notBefore: row.notBefore },
      data: { error: "read_failed", attempts: { increment: 1 }, status: row.attempts >= 4 ? "failed" : PLAN_PENDING,
        notBefore: new Date(+clock() + 60_000) },
    });
    return;
  }
  if (!message) return;
  const where = { id: row.id, status: PLAN_SENDING };
  if (clock() >= message.at) {
    await db.delivery.updateMany({ where, data: { status: "cancelled", error: "expired" } });
    return;
  }
  try {
    await dispatch(row, message);
  } catch (error) {
    // Only an explicit rejection is safe to retry. A timeout may follow acceptance.
    const rejected = /^Telegram sendMessage: (Bad Request|Forbidden|Too Many Requests)/i.test((error as Error)?.message ?? "") ||
      Number((error as { responseCode?: number })?.responseCode) >= 400;
    const status = !rejected ? "unknown" : row.attempts >= 4 ? "failed" : PLAN_PENDING;
    await db.delivery.updateMany({ where, data: {
      status, error: rejected ? "rejected" : "unconfirmed", notBefore: new Date(+clock() + 60_000),
    } });
    return;
  }
  await db.delivery.updateMany({ where, data: { status: "sent", sentAt: clock() } });
}
