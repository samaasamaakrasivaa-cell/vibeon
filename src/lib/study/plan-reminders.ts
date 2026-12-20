import "server-only";
import type { Delivery, Prisma } from "@prisma/client";
import { db } from "../db";
import { env } from "../env";
import { legacyHomeworkBatch } from "../class/homework-batches";
import type { StepInfo } from "../homework-progress";
import { homeworkPolicy } from "../tasks/homework-shape";
import { homeworkFor } from "../homework";
import { settingsOf } from "../notify/settings";
import { deliveryRoutes } from "../notify/routes";
import { addDaysIso, hhmm, isoDay, partsIn } from "../time";
import { resolveHomeworkTarget } from "./homework-target";
import { planFlags } from "./plan-flags";
import { readPlans } from "./plan-store";
import { freeTime } from "./plan-time";
import { localInterval } from "./weekly-plan";

// Older workers only handle "pending". They must never send a plan without checking its target.
export const PLAN_SENDING = "homework-plan-sending";
export const PLAN_PENDING = "homework-plan-v1";
const lead = 15 * 60_000;
type Tx = Prisma.TransactionClient;
type SlotTime = { date: string | null; startMin: number; durMin: number };

function starts(slot: SlotTime, tz: string, now: Date) {
  if (!slot.date || !freeTime({ date: slot.date, startMin: slot.startMin, durMin: slot.durMin }, tz, +now, [])) return;
  return new Date(localInterval(slot.date, slot.startMin, slot.durMin, tz).start);
}

function due(slot: SlotTime, tz: string, now: Date) {
  const at = starts(slot, tz, now);
  if (at && +at - +now <= lead) return at;
}

// Explicit opt-ins replace automatic prompts only for the same live steps.
export async function plannedSteps(rows: Awaited<ReturnType<typeof homeworkFor>>, studentId: string,
  user: { timezone: string; notify: unknown }, now: Date) {
  const plans = readPlans(user.notify);
  const skipped = new Set<StepInfo>();
  const ids = Object.keys(plans).filter(id => plans[id].optIn && plans[id].studentId === studentId);
  if (!planFlags().reminders || !ids.length) return skipped;
  const cutoff = new Date(+now - homeworkPolicy.interval);
  const slots = await db.studySlot.findMany({ where: {
    date: { gte: isoDay(cutoff, user.timezone) }, studentId, id: { in: ids }, kind: "homework", repeat: false, byTeacher: false, remind: false, logs: { none: {} },
  } });
  for (const slot of slots) {
    const { target, savedAt } = plans[slot.id];
    const row = rows.find(r => r.lesson.id === target.lessonId);
    const at = starts(slot, user.timezone, cutoff);
    if (!at || +at > +now + homeworkPolicy.interval || +at - savedAt < lead || !row || resolveHomeworkTarget(row, target).status !== "open") continue;
    for (const step of row.actions) {
      if (target.taskId ? step.id === target.taskId : (step.batch ?? legacyHomeworkBatch) === target.batch) skipped.add(step);
    }
  }
  return skipped;
}

// Within the 15 minute window use real instants. A DST fold can repeat a local hour.
function nextAllowed(now: Date, start: Date, timezone: string, quiet: [number, number] | null) {
  if (!quiet || quiet[0] === quiet[1]) return now;
  const [from, to] = quiet;
  for (let ms = +now; ms < +start; ms = Math.floor(ms / 60_000) * 60_000 + 60_000) {
    const instant = new Date(ms);
    const hour = partsIn(instant, timezone).h;
    const silent = from < to ? hour >= from && hour < to : hour >= from || hour < to;
    if (!silent) return instant;
  }
}

async function current(tx: Tx, userId: string, slotId: string, now: Date, version?: number) {
  if (!planFlags().reminders || !slotId.startsWith("hwp_")) return;
  // Same lock as changing the binding. No network calls under the lock.
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
  const slot = await tx.studySlot.findFirst({
    where: { id: slotId, kind: "homework", repeat: false, byTeacher: false, remind: false, logs: { none: {} },
      student: { userId, status: "ACTIVE" } },
    include: { student: { select: { teacherId: true, user: { select: {
      role: true, timezone: true, lang: true, notify: true, email: true, telegramChatId: true,
    } } } } },
  });
  const user = slot?.student.user;
  if (!slot || user?.role !== "STUDENT") return;
  const plan = readPlans(user.notify)[slotId];
  const at = due(slot, user.timezone, now);
  if (!at || !plan?.optIn || +at - plan.savedAt < lead || plan.studentId !== slot.studentId || (version !== undefined && version !== plan.version)) return;
  await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${plan.target.lessonId} AND "studentId" = ${slot.studentId} FOR SHARE`;
  const [row] = await homeworkFor({ studentId: slot.studentId, teacherId: slot.student.teacherId }, [plan.target.lessonId], tx);
  const resolved = resolveHomeworkTarget(row, plan.target);
  if (resolved.status !== "open") return;
  const time = hhmm(at, user.timezone);
  const summary = user.lang === "EN" ? `Homework at ${time} · ${slot.durMin} min` : `Домашка в ${time} · ${slot.durMin} мин`;
  const check = user.lang === "EN" ? " · Tap Check" : " · Нажми «Проверить»";
  const title = resolved.step.action === "check" ? summary + check : summary;
  // Keep the dashboard's slot/version dedupe. Bind the actual event to the instant too.
  const eventId = `plan:${plan.planId ?? slotId}:${plan.version}:${+at}`;
  const link = `/student/return-homework?slot=${encodeURIComponent(slotId)}&v=${plan.version}`;
  const notBefore = nextAllowed(now, at, user.timezone, settingsOf(user.role, user.notify).quiet);
  const routes = notBefore ? deliveryRoutes(user, "homework", now)
    .filter(r => r.channel !== "email" || (env.smtp.host && !r.to.endsWith("@cabinet.vibeon.invalid")))
    .map(r => ({ ...r, notBefore })) : [];
  return { eventId, title, link, lang: user.lang, at, dedupe: `study:${slotId}:${plan.version}`, routes };
}

/** Run in the same transaction as moving, detaching or cancelling the old slot. */
export async function cancelPlanReminders(tx: Tx, userId: string, slotId: string) {
  if (!slotId.startsWith("hwp_")) return;
  const notices = await tx.notification.findMany({
    where: { userId, kind: "homework", link: { not: null }, dedupe: { startsWith: `study:${slotId}:` } },
    select: { id: true, dedupe: true },
  });
  const ids = notices.filter(n => n.dedupe?.split(":")[1] === slotId).map(n => n.id);
  if (!ids.length) return;
  await tx.delivery.updateMany({ where: { userId, notificationId: { in: ids }, status: PLAN_PENDING }, data: { status: "cancelled", error: "plan_changed" } });
  const now = new Date();
  await tx.notification.updateMany({ where: { userId, id: { in: ids } }, data: { doneAt: now, readAt: now, link: null } });
}

export async function queuePlanReminders(now: Date, currentTime = () => now) {
  if (!planFlags().reminders) return;
  const utc = isoDay(now, "UTC");
  const slots = await db.studySlot.findMany({
    where: { kind: "homework", id: { startsWith: "hwp_" }, repeat: false,
      date: { gte: addDaysIso(utc, -1), lte: addDaysIso(utc, 1) }, student: { status: "ACTIVE", userId: { not: null } } },
    select: { id: true, startMin: true, durMin: true, date: true,
      student: { select: { user: { select: { id: true, timezone: true } } } } },
  });
  for (const slot of slots) {
    const user = slot.student.user;
    if (!user || !due(slot, user.timezone, now)) continue;
    await db.$transaction(async tx => {
      const active = await current(tx, user.id, slot.id, currentTime());
      if (!active) return cancelPlanReminders(tx, user.id, slot.id);
      const { title, link, dedupe, routes } = active;
      const existing = await tx.notification.findUnique({ where: { dedupe }, select: {
        id: true, userId: true, title: true, link: true,
        deliveries: { select: { id: true, attempts: true, status: true, channel: true, to: true, error: true } },
      } });
      if (existing) {
        if (existing.userId !== user.id || existing.link !== link) return;
        if (existing.id === active.eventId) {
          if (existing.title !== title) await tx.notification.update({ where: { id: existing.id }, data: { title } });
          return;
        }
        // The same calendar time can move to a later instant after a timezone change.
        // Reuse the unsent event and its routes. Never replay any provider handoff.
        if (existing.deliveries.some(d => d.attempts || d.status === PLAN_SENDING)) return;
        await tx.notification.update({ where: { id: existing.id }, data: { id: active.eventId, title } });
        for (const delivery of existing.deliveries) {
          const route = routes.find(r => r.channel === delivery.channel && r.to === delivery.to);
          if (!route || (delivery.status !== PLAN_PENDING && delivery.error !== "inactive")) continue;
          await tx.delivery.updateMany({
            where: { id: delivery.id, notificationId: active.eventId, attempts: 0 },
            data: { status: PLAN_PENDING, notBefore: route.notBefore, error: null, text: title },
          });
        }
        return;
      }
      await tx.notification.create({ data: {
        id: active.eventId, userId: user.id, kind: "homework", title, link, dedupe,
        deliveries: { create: routes.map(r => ({ ...r, status: PLAN_PENDING, userId: user.id, text: title, link: env.appUrl + link })) },
      } });
    }).catch(() => console.error("[study] Unable to refresh a homework plan reminder"));
  }
}

/** Recheck the assignment, recipient and channel even on a retry after quiet hours. */
export async function claimPlanDelivery(d: Delivery & { notification: { dedupe: string | null } | null }, now: Date) {
  return db.$transaction(async tx => {
    const match = /^study:(hwp_[\w-]+):(\d+)$/.exec(d.notification?.dedupe ?? "");
    const active = match && await current(tx, d.userId, match[1], now, Number(match[2]));
    const route = active?.routes.find(r => r.channel === d.channel && r.to === d.to);
    const where = { id: d.id, notificationId: d.notificationId, userId: d.userId, status: PLAN_PENDING, attempts: d.attempts, notBefore: d.notBefore };
    if (d.notBefore > now) return;
    if (!active || active.eventId !== d.notificationId || !route || active.dedupe !== d.notification?.dedupe) {
      const error = !active ? "inactive" : !route ? "route_unavailable" : "stale_event";
      await tx.delivery.updateMany({ where, data: { status: "cancelled", error } });
      return;
    }
    if (route.notBefore > now) {
      await tx.delivery.updateMany({ where, data: { notBefore: route.notBefore } });
      return;
    }
    const claimed = await tx.delivery.updateMany({ where, data: {
      status: PLAN_SENDING, notBefore: new Date(+now + 5 * 60_000), attempts: { increment: 1 },
      text: active.title, error: null,
    } });
    if (claimed.count) return { text: active.title, link: env.appUrl + active.link, lang: active.lang, at: active.at };
  });
}
