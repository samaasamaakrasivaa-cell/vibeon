import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { earnedOf, oneScheduledSlot } from "../teacher/data";
import { addDaysIso, dayStart, isoDay, mondayOf } from "../time";
import { payable } from "./lesson-pay";
import { financeStudentScope, isFinanceStudent } from "./students";

export type Range = "week" | "month" | "all";

const FIRST_MONTH = "1970-01";

function shiftMonth(month: string, offset: number) {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7);
}

export async function financeData(teacherId: string, tz: string, range: Range, requestedMonth?: string, includePaymentQueue = false) {
  const now = new Date();
  const today = isoDay(now, tz);
  const currentMonth = today.slice(0, 7);
  const month = range === "month" && typeof requestedMonth === "string" &&
    /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth) && requestedMonth >= FIRST_MONTH && requestedMonth <= currentMonth
    ? requestedMonth : currentMonth;
  const previousMonth = month > FIRST_MONTH ? shiftMonth(month, -1) : null;
  const nextMonth = month < currentMonth ? shiftMonth(month, 1) : null;
  const historical = nextMonth !== null;
  const firstDay = `${month}-01`;
  const monthEnd = `${shiftMonth(month, 1)}-01`;
  const monday = mondayOf(today);
  const from = range === "week" ? dayStart(monday, tz) : range === "month" ? dayStart(firstDay, tz) : new Date(0);
  // Переносы и отмены учитываются до конца календарного периода.
  const periodEnd = range === "week" ? dayStart(addDaysIso(monday, 7), tz) : range === "month" ? dayStart(monthEnd, tz) : new Date(now.getTime() + 366 * 864e5);
  const period = { gte: from, lt: periodEnd };
  const lessonPeriod = { OR: [{ startsAt: period }, { movedFrom: period }] };

  const paymentStudent = { select: { id: true, name: true, lastName: true, price: true, avatar: true } } as const;
  const paymentGroup = { select: { title: true } } as const;
  const financeStudent = financeStudentScope(teacherId);
  const postpaidStudent = { ...financeStudent, payType: "POSTPAID" } as const;
  const [lessons, invoices, students, unbilledRaw] = await db.$transaction([
    db.lessonInstance.findMany({ where: { teacherId, ...lessonPeriod }, select: { id: true, status: true, charged: true, isTrial: true, price: true, startsAt: true, movedFrom: true, studentId: true, slotId: true, groupId: true, student: { select: { name: true, lastName: true } }, group: { select: { title: true } } } }),
    db.invoice.findMany({ where: { student: { teacherId } }, include: { student: true }, orderBy: { createdAt: "desc" } }),
    db.student.findMany({ where: historical ? { teacherId, lessons: { some: { teacherId, ...lessonPeriod } } } : financeStudent, include: { packs: { where: { lessonsLeft: { gt: 0 } } } }, orderBy: { name: "asc" } }),
    // проведённые уроки без счёта и без списания из абонемента — тоже долг ученика («Ждём оплаты»), пока учитель не отметит «Оплачено»
    db.lessonInstance.findMany({
      where: { teacherId, billedAt: null, deductedAt: null, startsAt: { lte: now }, studentId: { not: null }, student: postpaidStudent, OR: [{ status: "DONE" }, { status: "MISSED", charged: true }] },
      include: { student: paymentStudent, group: paymentGroup }, orderBy: { startsAt: "desc" },
    }),
  ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  const lessonInvoice = new Map<string, (typeof invoices)[number]>();
  for (const invoice of invoices) {
    if (invoice.kind !== "lessons" || invoice.status === "CANCELLED") continue;
    for (const id of invoice.lessonIds) {
      const key = `${invoice.studentId}:${id}`;
      if (!lessonInvoice.has(key) || invoice.status !== "SENT") lessonInvoice.set(key, invoice);
    }
  }
  const owed = unbilledRaw.filter((l) => payable(l) && !lessonInvoice.has(`${l.studentId}:${l.id}`)).map((l) => ({ id: l.id, startsAt: l.startsAt, student: l.student!, group: l.group, amount: l.price ?? l.student!.price ?? 0, later: l.payLaterAt })).filter((l) => l.amount > 0);
  // «Оплатит позже» — отдельным списком: не висят в «без счёта», но долг остаётся
  const unbilled = owed.filter((l) => !l.later), later = owed.filter((l) => l.later);
  const unbilledSum = owed.reduce((a, l) => a + l.amount, 0);
  const laterSum = later.reduce((a, l) => a + l.amount, 0);

  const paidOk = (l: (typeof lessons)[number]) => !l.isTrial || (l.price ?? 0) > 0;
  const inPeriodDate = (date: Date) => date >= from && date < periodEnd;
  const movedInPeriod = (l: (typeof lessons)[number]) => l.movedFrom && inPeriodDate(l.movedFrom);
  const inRange = lessons.filter((l) => inPeriodDate(l.startsAt) && l.startsAt <= now && paidOk(l));
  const inPeriod = lessons.filter(paidOk);
  const earned = inRange.reduce((a, l) => a + earnedOf(l), 0);
  const paidIn = invoices.filter((i) => i.status === "PAID" && i.paidAt && i.paidAt >= from && (range === "all" || i.paidAt < periodEnd));
  const received = paidIn.reduce((a, i) => a + i.amount, 0);
  const waiting = invoices.filter((i) => i.status === "SENT" || i.status === "PROOF_SENT").reduce((a, i) => a + i.amount, 0) + unbilledSum;
  const prepaid = students.reduce((a, s) => a + s.packs.reduce((b, p) => b + Math.round((p.price / Math.max(1, p.lessonsTotal)) * p.lessonsLeft), 0), 0);
  // отмены и переносы: групповое занятие — одно (у каждого ученика группы свой урок, но переносила группа)
  const pUnits = oneScheduledSlot(inPeriod);
  const who = (l: (typeof lessons)[number]) => (l.groupId ? `«${l.group?.title ?? ""}»` : `${l.student?.name ?? ""} ${l.student?.lastName ?? ""}`.trim());
  const total = pUnits.length;
  const cancelledList = pUnits.filter((l) => l.status === "CANCELLED" && inPeriodDate(l.startsAt)).map((l) => ({ id: l.id, who: who(l), group: !!l.groupId, at: l.startsAt, charged: l.charged })).sort((a, b) => a.at.getTime() - b.at.getTime());
  const movedList = pUnits.filter(movedInPeriod).map((l) => ({ id: l.id, who: who(l), group: !!l.groupId, from: l.movedFrom!, to: l.startsAt, cancelled: l.status === "CANCELLED" })).sort((a, b) => a.from.getTime() - b.from.getTime());
  const cancelled = cancelledList.length;
  const moved = movedList.length;

  // график доходов — по выбранному периоду: неделя — по дням, месяц — по неделям, всё время — по месяцам (12)
  type Bucket = { key: string; start: Date; end: Date; kind: "day" | "week" | "month" };
  const buckets: Bucket[] = range === "week"
    ? Array.from({ length: 7 }, (_, i) => { const iso = addDaysIso(monday, i); return { key: iso, start: dayStart(iso, tz), end: dayStart(addDaysIso(iso, 1), tz), kind: "day" as const }; })
    : range === "month"
      ? (() => {
          const out: Bucket[] = [];
          for (let start = firstDay; start < monthEnd; ) {
            const nextMonday = addDaysIso(mondayOf(start), 7);
            const end = nextMonday < monthEnd ? nextMonday : monthEnd;
            out.push({ key: start, start: dayStart(start, tz), end: dayStart(end, tz), kind: "week" });
            start = end;
          }
          return out;
        })()
      : Array.from({ length: 12 }, (_, i) => {
          const key = shiftMonth(currentMonth, i - 11);
          return { key, start: dayStart(`${key}-01`, tz), end: dayStart(`${shiftMonth(key, 1)}-01`, tz), kind: "month" as const };
        });
  const months = buckets.map((b) => ({
    ...b,
    endIso: addDaysIso(isoDay(b.end, tz), -1),
    earned: lessons.filter((l) => l.startsAt >= b.start && l.startsAt < b.end && l.startsAt <= now && paidOk(l)).reduce((a, l) => a + earnedOf(l), 0),
    received: paidIn.filter((i) => i.paidAt! >= b.start && i.paidAt! < b.end).reduce((a, x) => a + x.amount, 0),
  }));

  const openInv = invoices.filter((i) => i.status === "SENT" || i.status === "PROOF_SENT");
  // даты уроков в неоплаченных счетах — для расшифровки «за какие уроки долг»
  const invDates = new Map((await db.lessonInstance.findMany({ where: { id: { in: openInv.flatMap((i) => i.lessonIds) } }, select: { id: true, startsAt: true } })).map((l) => [l.id, l.startsAt]));
  const datesOf = (i: { lessonIds: string[] }) => i.lessonIds.map((id) => invDates.get(id)).filter((x): x is Date => !!x).sort((a, b) => a.getTime() - b.getTime());
  const perStudent = students.map((s) => {
    const open = openInv.filter((i) => i.studentId === s.id);
    const debts = open.filter((i) => i.kind !== "pack");
    const ls = inRange.filter((l) => l.studentId === s.id);
    const lp = inPeriod.filter((l) => l.studentId === s.id);
    return {
      s, earned: ls.reduce((a, l) => a + earnedOf(l), 0), lessons: ls.filter((l) => earnedOf(l) > 0).length,
      cancelRate: lp.length ? lp.filter((l) => l.status === "CANCELLED" && inPeriodDate(l.startsAt)).length / lp.length : 0,
      moveRate: lp.length ? lp.filter(movedInPeriod).length / lp.length : 0,
      debtLessons: owed.filter((l) => l.student.id === s.id).map((l) => l.startsAt).sort((a, b) => a.getTime() - b.getTime()),
      debtInvoices: debts.map((i) => ({ title: i.title ?? "", amount: i.amount, dates: datesOf(i) })),
      debt: debts.reduce((a, i) => a + i.amount, 0) + owed.filter((l) => l.student.id === s.id).reduce((a, l) => a + l.amount, 0),
      packDue: open.filter((i) => i.kind === "pack").reduce((sum, i) => sum + i.amount, 0),
      left: s.payType === "PACK" ? s.packs.reduce((a, p) => a + p.lessonsLeft, 0) : null,
    };
  }).sort((a, b) => b.earned - a.earned);

  // расшифровка плиток: кто сколько
  const nm = (x: { name: string; lastName: string | null }) => `${x.name} ${x.lastName ?? ""}`.trim();
  const group = <T,>(xs: T[], key: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]); return [...m.values()]; };
  const receivedBy = group(paidIn, (i) => i.studentId).map((xs) => ({ id: xs[0].studentId, name: nm(xs[0].student), avatar: xs[0].student.avatar, sum: xs.reduce((a, i) => a + i.amount, 0), n: xs.length, last: xs.reduce((m, i) => (i.paidAt! > m ? i.paidAt! : m), xs[0].paidAt!) })).sort((a, b) => b.sum - a.sum);
  const waitIds = [...new Set([...openInv.map((i) => i.studentId), ...owed.map((l) => l.student.id)])];
  const waitingBy = waitIds.map((id) => {
    const inv = openInv.filter((i) => i.studentId === id), ls = owed.filter((l) => l.student.id === id);
    const st = inv[0]?.student ?? ls[0].student;
    return { id, name: nm(st), avatar: st.avatar, sum: inv.reduce((a, i) => a + i.amount, 0) + ls.reduce((a, l) => a + l.amount, 0), lessons: ls.map((l) => l.startsAt).sort((a, b) => a.getTime() - b.getTime()), later: ls.some((l) => l.later), invoices: inv.map((i) => ({ title: i.title ?? "", amount: i.amount, proof: i.status === "PROOF_SENT", dates: datesOf(i) })) };
  }).sort((a, b) => b.sum - a.sum);
  const prepaidBy = students.filter((s) => s.packs.length).map((s) => ({ id: s.id, name: nm(s), avatar: s.avatar, sum: s.packs.reduce((b, p) => b + Math.round((p.price / Math.max(1, p.lessonsTotal)) * p.lessonsLeft), 0), left: s.packs.reduce((a, p) => a + p.lessonsLeft, 0), totalN: s.packs.reduce((a, p) => a + p.lessonsTotal, 0) })).filter((x) => x.sum > 0).sort((a, b) => b.sum - a.sum);

  const check = {
    waiting: invoices.filter((i) => i.status === "SENT"),
    toCheck: invoices.filter((i) => i.status === "PROOF_SENT"),
    auto: invoices.filter((i) => i.status === "PAID" && i.autoAccepted && !i.closedAt),
  };
  const reviewLessons = includePaymentQueue ? await (async () => {
    const waitingIds = check.waiting.filter((invoice) => invoice.kind === "lessons").flatMap((invoice) => invoice.lessonIds);
    const billed = waitingIds.length ? await db.lessonInstance.findMany({
      where: {
        id: { in: waitingIds }, teacherId, deductedAt: null, payLaterAt: null, startsAt: { lte: now },
        student: postpaidStudent,
        OR: [{ status: "DONE" }, { status: "MISSED", charged: true }],
      },
      include: { student: paymentStudent, group: paymentGroup },
    }) : [];
    const ready = unbilled.map((lesson) => ({ ...lesson, invoiceId: null as string | null }));
    for (const lesson of billed) {
      if (!lesson.student || !payable(lesson)) continue;
      const invoice = lessonInvoice.get(`${lesson.student.id}:${lesson.id}`);
      const price = lesson.price ?? lesson.student.price ?? 0;
      if (invoice?.status !== "SENT" || price <= 0) continue;
      const amount = invoice.lessonIds.length === 1 ? invoice.amount : price;
      if (amount > 0) ready.push({ id: lesson.id, startsAt: lesson.startsAt, student: lesson.student, group: lesson.group, amount, later: null, invoiceId: invoice.id });
    }
    return ready.sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime());
  })() : [];
  const oldestProof = check.toCheck.reduce<Date | null>((mn, i) => (!mn || (i.proofAt && i.proofAt < mn) ? i.proofAt : mn), null);

  // «Стоит взглянуть» — по последним 30 дням, а не по выбранному периоду: вывод по одному-двум урокам недели ничего не значит.
  // Групповое занятие считается один раз и за группу (переносит группа, а не один ученик); вывод — только если переносов
  // или отмен хотя бы 2, уроков хотя бы 4 и доля заметно выше средней.
  const since = new Date(now.getTime() - 30 * 864e5);
  const recent = await db.lessonInstance.findMany({
    where: { teacherId, studentId: { not: null }, OR: [{ startsAt: { gte: since, lte: now } }, { movedFrom: { gte: since, lte: now } }] },
    select: { slotId: true, groupId: true, studentId: true, status: true, movedFrom: true, isTrial: true, price: true, student: { select: { name: true, lastName: true, status: true, invites: { where: { teacherId }, take: 1, select: { id: true } } } }, group: { select: { title: true } } },
  });
  type Unit = { name: string; total: number; moved: number; cancelled: number };
  const units = new Map<string, Unit>();
  const cancelledSlots = new Set(oneScheduledSlot(recent).filter((l) => l.status === "CANCELLED").map((l) => l.slotId));
  const recentFinanceLessons = recent.filter((l) => (!l.isTrial || (l.price ?? 0) > 0) && l.student && isFinanceStudent(l.student.status, l.student.invites.length > 0));
  for (const l of oneScheduledSlot(recentFinanceLessons)) {
    const key = l.groupId ? `g:${l.groupId}` : `s:${l.studentId}`;
    const u = units.get(key) ?? { name: l.groupId ? `«${l.group?.title ?? ""}»` : `${l.student?.name ?? ""} ${l.student?.lastName ?? ""}`.trim(), total: 0, moved: 0, cancelled: 0 };
    u.total++; if (l.movedFrom) u.moved++; if (l.slotId ? cancelledSlots.has(l.slotId) : l.status === "CANCELLED") u.cancelled++;
    units.set(key, u);
  }
  const all = [...units.entries()];
  const sumT = all.reduce((a, [, u]) => a + u.total, 0);
  const avgOf = (k: "moved" | "cancelled") => (sumT ? all.reduce((a, [, u]) => a + u[k], 0) / sumT : 0);
  const insights: { kind: string; vars: Record<string, string | number> }[] = [];
  for (const [k, kind] of [["cancelled", "cancels"], ["moved", "moves"]] as const) {
    const avg = avgOf(k);
    const top = all.filter(([, u]) => u[k] >= 2 && u.total >= 4 && u[k] / u.total > Math.max(0.2, avg * 2)).sort((a, b) => b[1][k] / b[1].total - a[1][k] / a[1].total)[0];
    if (top) insights.push({ kind: top[0].startsWith("g:") ? `${kind}G` : kind, vars: { name: top[1].name, n: top[1][k], total: top[1].total, p: Math.round((top[1][k] / top[1].total) * 100), avg: Math.round(avg * 100) } });
  }
  const debt = [...perStudent].sort((a, b) => b.debt - a.debt)[0];
  if (debt?.debt) insights.push({ kind: "debt", vars: { name: `${debt.s.name} ${debt.s.lastName ?? ""}`.trim(), sum: debt.debt } });
  const ending = perStudent.filter((p) => p.left !== null && p.left <= 1).map((p) => p.s.name);
  if (ending.length) insights.push({ kind: "ending", vars: { names: ending.join(", ") } });

  return { month, currentMonth, previousMonth, nextMonth, historical, unbilled, reviewLessons, later, laterSum, unbilledSum, receivedBy, waitingBy, prepaidBy, cancelledList, movedList, earned, received, waiting, prepaid, total, cancelled, moved, months, perStudent, check, oldestProof, insights };
}
