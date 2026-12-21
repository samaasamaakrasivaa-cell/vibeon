import "server-only";
import { db } from "../db";
import { deliverChecked, dueId, dueLesson, SENDING } from "./checked-delivery";
import { AWARD_PENDING } from "./award";
import { supportPrefix } from "../teacher/homework-support-rules";
export { notifyAward } from "./award";
import { currentPaymentReminder } from "../billing/reminders";
import { env } from "../env";
import { mailNotice } from "../mail";
import { settingsOf } from "./settings";
import { allowedAt, deliveryRoutes } from "./routes";
import { deliverPlan } from "./plan-delivery";
import { PLAN_SENDING, PLAN_PENDING } from "../study/plan-reminders";
import { tgEnabled, tgSend } from "./telegram";

// Единая точка уведомлений: колокольчик в кабинете + Telegram и почта по настройкам пользователя.

export type Notice = { userId: string; kind: string; title: string; action?: string | null; link?: string | null; dedupe?: string; /** свои тихие часы поверх настроек ученика (статусы: 22–9) */ quiet?: [number, number] };

export async function notify(n: Notice) {
  if (!(await currentPaymentReminder(n.dedupe, n.userId))) return null;
  if (n.dedupe && (await db.notification.findUnique({ where: { dedupe: n.dedupe } }))) return null;
  const user = await db.user.findUnique({ where: { id: n.userId } });
  if (!user) return null;
  const row = await db.notification.create({ data: { userId: n.userId, kind: n.kind, title: n.title.slice(0, 300), action: n.action ?? null, link: n.link ?? null, dedupe: n.dedupe ?? null } }).catch(() => null);
  if (!row) return null; // тот же dedupe создан параллельно
  const url = n.link ? `${env.appUrl}${n.link}` : `${env.appUrl}/${user.role === "TEACHER" ? "teacher" : "student"}`;
  // Old clients never proved an explicit Telegram choice. Personal support has its own contract.
  if (n.kind === "award" && !n.dedupe?.startsWith(supportPrefix)) return row;
  const visit = n.kind === "hw_due" ? await dueLesson(n.dedupe, user.id) : null;
  if (n.kind === "hw_due" && !visit?.teacherId) return row;
  const now = new Date();
  const rows = deliveryRoutes(user, n.kind, now, n.quiet);
  const dueAt = visit ? allowedAt(now, user.timezone, settingsOf(user.role, user.notify).quiet, false) : undefined;
  if (visit && (!dueAt || dueAt >= visit.startsAt)) return row;
  if (rows.length) {
    await db.delivery.createMany({ data: rows.map((r) => ({
      ...r, notificationId: row.id, userId: user.id, text: n.title, link: url,
      ...(visit?.teacherId ? {id:dueId(row.id,r.channel,visit.startsAt,visit.teacherId), notBefore:dueAt} : {}),
    })) });
    void deliverPending().catch((e) => console.error("[notify]", e));
  }
  return row;
}

let busy = false;
/** Отправка накопленного: сразу после уведомления и раз в минуту (повторы — до 5 раз, с паузой). */
export async function deliverPending(now = new Date()) {
  if (busy) return;
  busy = true;
  const started = Date.now();
  try {
    // After a crash the provider may already have accepted the message.
    await db.delivery.updateMany({ where: { status: {in:[PLAN_SENDING,SENDING]}, notBefore: { lte: now } },
      data: { status: "unknown", error: "interrupted" } });
    // Legacy ordinary awards have no proof of opt-in. Keep them intact outside
    // the dispatch batch, without starving unrelated deliveries or touching support.
    const list = await db.delivery.findMany({ where: {
      status:{in:["pending", PLAN_PENDING, AWARD_PENDING]}, notBefore:{lte:now}, attempts:{lt:5},
      OR:[{notificationId:null},{notification:{kind:{not:"award"}}},{status:AWARD_PENDING},
        {notification:{dedupe:{startsWith:supportPrefix}}}],
    }, orderBy:{createdAt:"asc"}, take:50, include:{notification:{select:{userId:true,dedupe:true,kind:true,link:true}}} });
    for (const d of list) {
      if (d.status === PLAN_PENDING) {
        await deliverPlan(d, () => new Date(+now + Date.now() - started))
          .catch(() => console.error("[study] Plan delivery state unavailable"));
        continue;
      }
      if (d.status === AWARD_PENDING || d.notification?.kind === "hw_due" ||
          (d.notification?.kind === "hw_retired" && d.notification.dedupe?.startsWith("hw:"))) {
        await deliverChecked(d, () => new Date(+now + Date.now() - started))
          .catch(() => console.error("[notify] checked_delivery_unavailable"));
        continue;
      }
      try {
        if (!(await currentPaymentReminder(d.notification?.dedupe, d.userId))) {
          await db.delivery.update({ where: { id: d.id }, data: { status: "cancelled" } });
          continue;
        }
        if (d.channel === "telegram") await tgSend(d.to, d.text, d.link ?? undefined);
        else {
          const u = await db.user.findUnique({ where: { id: d.userId }, select: { lang: true, role: true } });
          await mailNotice(d.to, d.text, d.link ?? env.appUrl, `${env.appUrl}/${u?.role === "TEACHER" ? "teacher" : "student"}/profile#notify`, u?.lang === "EN" ? "en" : "ru");
        }
        await db.delivery.update({ where: { id: d.id }, data: { status: "sent", sentAt: new Date(), attempts: { increment: 1 } } });
      } catch (e) {
        const attempts = d.attempts + 1;
        const msg = String((e as Error).message).slice(0, 300);
        // бот заблокирован или чат удалён — отвязываем Telegram, чтобы не слать впустую
        if (d.channel === "telegram" && /blocked|chat not found|deactivated/i.test(msg)) await db.user.updateMany({ where: { id: d.userId, telegramChatId: d.to }, data: { telegramChatId: null } });
        await db.delivery.updateMany({ where: { id: d.id, status: d.status }, data: { attempts, error: msg, status: attempts >= 5 || /blocked|chat not found/i.test(msg) ? "failed" : d.status, notBefore: new Date(Date.now() + attempts * attempts * 60e3) } });
      }
    }
  } finally { busy = false; }
}

/**
 * Галочка «сделано» ставится сама, когда выполнено действие из уведомления:
 * ответили в чате, ответили на вопрос, проверили домашку, подтвердили оплату.
 */
export async function completeNotes(userId: string, where: { link?: string; linkStarts?: string; kind?: string[] }) {
  await db.notification.updateMany({
    where: {
      userId, doneAt: null,
      ...(where.link ? { link: where.link } : {}),
      ...(where.linkStarts ? { link: { startsWith: where.linkStarts } } : {}),
      ...(where.kind ? { kind: { in: where.kind } } : {}),
    },
    data: { doneAt: new Date(), readAt: new Date() },
  }).catch(() => undefined);
}

/** Сообщение плательщику (мама, папа) в Telegram — если он подключил бота по ссылке от учителя. */
export async function notifyPayer(studentId: string, text: string, link?: string) {
  const s = await db.student.findUnique({ where: { id: studentId }, select: { payerChatId: true } });
  if (!s?.payerChatId || !tgEnabled()) return;
  await tgSend(s.payerChatId, text, link).catch((e) => console.error("[payer tg]", (e as Error).message));
}
