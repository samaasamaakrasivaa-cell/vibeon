import "server-only";
import { db } from "../db";
import { earnings, packageRates } from "./earnings";
import { outstanding, paymentLesson, receivables } from "./receivables";
import { oneScheduledSlot, rub } from "../teacher/data";
import { addDaysIso, dayStart, isoDay, mondayOf } from "../time";
import { notify } from "../notify";

/** Итоги прошлой недели (пн–вс) для учителя: деньги, уроки, отмены, кто должен — и сравнение с неделей до неё. */
export async function weekReport(teacherId: string, tz: string, now = new Date(), waitingNow?: number) {
  const thisMon = mondayOf(isoDay(now, tz));
  const mon = addDaysIso(thisMon, -7), prevMon = addDaysIso(thisMon, -14);
  const [from, to, pFrom] = [dayStart(mon, tz), dayStart(thisMon, tz), dayStart(prevMon, tz)];
  const { lessons, paid, rates, waiting } = await db.$transaction(async tx => {
    const lessons = await tx.lessonInstance.findMany({
      where: { teacherId, OR: [{ startsAt: { gte: pFrom, lt: to } }, { movedFrom: { gte: pFrom, lt: to } }] },
      select: { id: true, studentId: true, payLaterAt: true, deductedAt: true, student: { select: { price: true } }, startsAt: true,
        status: true, charged: true, isTrial: true, price: true, movedFrom: true, groupId: true, slotId: true },
    });
    const paid = await tx.invoice.findMany({ where: { student: { teacherId }, status: "PAID", paidAt: { gte: pFrom, lt: to } }, select: { amount: true, paidAt: true } });
    const waiting = waitingNow ?? receivables(
      await tx.invoice.findMany({ where: { student: { teacherId }, status: { not: "CANCELLED" } },
        select: { status: true, lessonIds: true, studentId: true, amount: true, kind: true } }),
      await tx.lessonInstance.findMany({ where: outstanding(teacherId, now), select: paymentLesson }),
    ).waiting;
    return { lessons, paid, waiting, rates: await packageRates(tx, teacherId, lessons) };
  }, { isolationLevel: "RepeatableRead" });
  const earnedOf = earnings(rates);
  const inWeek = (d: Date, a: Date, b: Date) => d >= a && d < b;
  const stat = (a: Date, b: Date) => {
    const ls = lessons.filter((l) => inWeek(l.startsAt, a, b));
    // групповое занятие считаем одним уроком
    const units = oneScheduledSlot(ls);
    return {
      earned: ls.reduce((s, l) => s + earnedOf(l), 0),
      received: paid.filter((p) => p.paidAt && inWeek(p.paidAt, a, b)).reduce((s, p) => s + p.amount, 0),
      done: units.filter((l) => l.status === "DONE").length,
      cancelled: units.filter((l) => l.status === "CANCELLED").length,
      moved: oneScheduledSlot(lessons.filter((l) => l.movedFrom && inWeek(l.movedFrom, a, b))).length,
    };
  };
  const cur = stat(from, to), prev = stat(pFrom, from);
  return { mon, sun: addDaysIso(thisMon, -1), cur, prev, waiting };
}

export type WeekReport = Awaited<ReturnType<typeof weekReport>>;

const fmtRange = (mon: string, sun: string) => {
  const d = (s: string, o: Intl.DateTimeFormatOptions) => new Date(`${s}T12:00:00Z`).toLocaleDateString("ru-RU", { ...o, timeZone: "UTC" });
  return mon.slice(5, 7) === sun.slice(5, 7) ? `${d(mon, { day: "numeric" })}–${d(sun, { day: "numeric", month: "long" })}` : `${d(mon, { day: "numeric", month: "long" })} – ${d(sun, { day: "numeric", month: "long" })}`;
};

/** Понедельник, 9:00 по времени учителя (и до конца дня): уведомление с итогами прошлой недели — один раз. */
export async function weeklyFinanceReports(now = new Date()) {
  const teachers = await db.user.findMany({ where: { role: "TEACHER", teacherProfile: { blockedAt: null } }, select: { id: true, timezone: true } });
  for (const u of teachers) {
    const local = new Date(now.toLocaleString("en-US", { timeZone: u.timezone }));
    if (local.getDay() !== 1 || local.getHours() < 9) continue;
    const mon = addDaysIso(mondayOf(isoDay(now, u.timezone)), -7);
    if (await db.notification.findUnique({ where: { dedupe: `finweek:${u.id}:${mon}` }, select: { id: true } })) continue; // уже отправлен
    const r = await weekReport(u.id, u.timezone, now);
    // учеников и уроков не было — отчёт не нужен
    if (!r.cur.done && !r.cur.received && !r.cur.earned && !r.cur.cancelled && !r.cur.moved && !r.waiting) continue;
    const parts = [`получено ${rub(r.cur.received)}`, `заработано ${rub(r.cur.earned)}`, `уроков ${r.cur.done}`];
    if (r.cur.cancelled) parts.push(`отмен ${r.cur.cancelled}`);
    if (r.cur.moved) parts.push(`переносов ${r.cur.moved}`);
    if (r.waiting) parts.push(`ждём оплаты ${rub(r.waiting)}`);
    await notify({
      userId: u.id, kind: "report", link: "/teacher/finance?tab=updates#week",
      title: `Финансы за неделю ${fmtRange(r.mon, r.sun)}: ${parts.join(", ")}`,
      dedupe: `finweek:${u.id}:${r.mon}`,
    }).catch((e) => console.error("[finweek]", e));
  }
}
