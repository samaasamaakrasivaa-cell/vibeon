import "server-only";
import { packageRates } from "../billing/earnings";
import { db } from "../db";
import { oneScheduledSlot } from "../teacher/data";
import { dayStart } from "../time";

const timezone = "Europe/Moscow";
const minute = 60_000;
const day = 1440 * minute;
const week = 7 * day;
type Interval = { start: string; end: string; type: "personal" | "lesson"; label: string };

export async function readRoadmap(teacherId: string, from: string, toExclusive: string, asOf: Date) {
  const start = dayStart(from, timezone).getTime();
  const end = dayStart(toExclusive, timezone).getTime();
  const now = asOf.getTime();
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const owner = await tx.teacherProfile.findFirst({
      where: { userId: teacherId, blockedAt: null, user: { role: "TEACHER", timezone } },
      select: { userId: true },
    });
    if (!owner) return null;

    // Include the previous day for a lesson crossing midnight. Totals follow startsAt.
    const rows = await tx.lessonInstance.findMany({
      where: { teacherId, startsAt: { gte: new Date(start - day), lt: new Date(end) } },
      select: { id: true, slotId: true, startsAt: true, durationMin: true, status: true,
        studentId: true, price: true, deductedAt: true },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    });
    const off = await tx.timeOff.findMany({
      where: { teacherId, startsAt: { lt: new Date(end) }, OR: [{ weekly: true }, { endsAt: { gt: new Date(start) } }] },
      select: { startsAt: true, endsAt: true, weekly: true },
    });
    const paid = await tx.invoice.aggregate({
      where: { student: { teacherId }, status: "PAID", paidAt: { gte: new Date(start), lt: new Date(end), lte: asOf } },
      _sum: { amount: true },
    });

    // A confirmed payment without a date cannot be attributed to any particular period.
    const undated = await tx.invoice.findFirst({
      where: { student: { teacherId }, status: "PAID", paidAt: null },
      select: { id: true },
    });
    const received = undated ? null : paid._sum.amount ?? 0;
    const intervals: Interval[] = [];
    function add(a: number, b: number, type: Interval["type"]) {
      if (b <= start || a >= end || b <= a) return;
      intervals.push({ start: new Date(Math.max(a, start)).toISOString(), end: new Date(Math.min(b, end)).toISOString(),
        type, label: type === "lesson" ? "Урок" : "Занято" });
    }
    for (const block of off) {
      const a = block.startsAt.getTime(), b = block.endsAt.getTime();
      if (!block.weekly) add(a, b, "personal");
      else {
        const first = Math.max(0, Math.floor((start - b) / week) + 1);
        for (let n = first; a + n * week < end; n++) add(a + n * week, b + n * week, "personal");
      }
    }

    let done = 0, minutes = 0, cancelled = 0, plannedCount = 0, plannedMinutes = 0;
    let unresolved = false;
    for (const slot of oneScheduledSlot(rows)) {
      const a = slot.startsAt.getTime(), b = a + slot.durationMin * minute;
      if (slot.status === "CANCELLED") {
        if (a >= start) cancelled++;
        continue;
      }
      if (slot.status === "MISSED") continue;
      add(a, b, "lesson");
      if (a < start) continue;
      if (slot.status === "DONE" && a <= now) {
        done++;
        minutes += slot.durationMin;
      } else if (b > now) {
        plannedCount++;
        plannedMinutes += slot.durationMin;
      } else {
        // An expired PLANNED lesson is unresolved. Never trigger schedule writes here.
        unresolved = true;
      }
    }
    intervals.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));

    // Group members contribute their own prices, never extra teaching time.
    const held = rows.filter(l => l.status === "DONE" && l.startsAt.getTime() >= start && l.startsAt <= asOf);
    const rates = await packageRates(tx, teacherId, held);
    let earned: number | null = unresolved ? null : 0;
    for (const lesson of held) {
      const price = lesson.deductedAt ? rates.get(lesson.id) : lesson.price;
      if (price == null || price < 0) { earned = null; break; }
      if (earned !== null) earned += price;
    }
    return {
      from, toExclusive, timezone, updatedAt: asOf.toISOString(),
      coverage: received === null || earned === null ? "partial" : "complete",
      intervals,
      aggregates: { currency: "RUB", received, earned,
        done: unresolved ? null : done, minutes: unresolved ? null : minutes,
        cancelled, plannedCount, plannedMinutes },
    };
  }, { isolationLevel: "RepeatableRead" });
}
