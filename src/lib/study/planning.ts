import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "../db";
import { homeworkFor } from "../homework";
import { addDaysIso, isoDay, minutesOfDay, mondayOf } from "../time";
import { draftCalendar } from "./draft-data";
import { isHomeworkTarget, resolveHomeworkTarget, type HomeworkTarget } from "./homework-target";
import { isKind } from "./kinds";
import { planFlags } from "./plan-flags";
import { planReturned, recordPlanMetric, recordReturns } from "./plan-metrics";
import { cancelPlanReminders } from "./plan-reminders";
import { readPlans, sameGoal, writePlans } from "./plan-store";
import { firstFree, freeTime, validTime, type PlanTime } from "./plan-time";
import { recordPlanHistory } from "./homework-analytics";
import { localInterval } from "./weekly-plan";

type Tx = Prisma.TransactionClient;
export type Ref = { slotId: string; version: number };
export type PlanSummary = Ref & PlanTime & { target: HomeworkTarget; optIn: boolean; tz: string;
  status: "done" | "unavailable" | "open"; title?: string; index?: number };
type Student = { id: string; wordGoal: number; remindAt: string; wordDays: number[] };
type Context = { student: Student; userId: string; tz: string; plans: ReturnType<typeof readPlans> };
export type Change = { action: "save"; target: HomeworkTarget; time: PlanTime; optIn: boolean; tz: string; previous?: Ref } |
  { action: "cancel"; previous: Ref } | { action: "detach"; previous: Ref; kind: string; title: string } |
  { action: "mark"; previous: Ref; on: boolean };
type Result = { ok: true; plan?: PlanSummary } |
  { ok: false; error: "changed" | "done" | "unavailable" | "time" | "late" | "conflict"; alternative?: PlanTime | null };

async function context(tx: Tx, userId: string, lock = false): Promise<Context | null> {
  if (lock) await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
  const student = await tx.student.findFirst({ where: { userId, status: "ACTIVE", user: { role: "STUDENT" } },
    select: { id: true, wordGoal: true, remindAt: true, wordDays: true, user: { select: { timezone: true, notify: true } } } });
  if (!student?.user) return null;
  return { student, userId, tz: student.user.timezone, plans: readPlans(student.user.notify) };
}

async function assigned(tx: Tx, ctx: Context, target: HomeworkTarget) {
  const [row] = await homeworkFor({ studentId: ctx.student.id }, [target.lessonId], tx);
  return resolveHomeworkTarget(row, target);
}

function validRef(ref: Ref) {
  return typeof ref?.slotId === "string" && /^hwp_[a-z0-9-]{1,100}$/.test(ref.slotId) && Number.isSafeInteger(ref.version);
}
function slots(ctx: Context) {
  return { studentId: ctx.student.id, repeat: false, byTeacher: false, kind: "homework", remind: false };
}

async function existing(tx: Tx, ctx: Context, target: HomeworkTarget) {
  const ids = Object.keys(ctx.plans).filter(id => ctx.plans[id].studentId === ctx.student.id && sameGoal(ctx.plans[id].target, target));
  if (!ids.length) return;
  const rows = await tx.studySlot.findMany({ where: { ...slots(ctx), id: { in: ids }, logs: { none: {} } } });
  return rows.find(s => s.date && localInterval(s.date, s.startMin, s.durMin, ctx.tz).end > Date.now());
}

type Row = Awaited<ReturnType<typeof homeworkFor>>[number];
/** Student surface only. No raw answers, notification settings or other students' plans leave the server. */
export async function planSummaries(userId: string, items: Row[], onlyIds?: string[]): Promise<PlanSummary[]> {
  const ctx = await context(db, userId);
  if (!ctx) return [];
  const ids = Object.keys(ctx.plans).filter(id => ctx.plans[id].studentId === ctx.student.id &&
    (onlyIds ? onlyIds.includes(id) : items.some(r => r.lesson.id === ctx.plans[id].target.lessonId)));
  if (!ids.length) return [];
  const rows = await db.studySlot.findMany({ where: { ...slots(ctx), id: { in: ids } },
    select: { id: true, date: true, startMin: true, durMin: true, logs: { select: { status: true } } } });
  const homework = onlyIds ? await homeworkFor({ studentId: ctx.student.id },
    [...new Set(rows.map(s => ctx.plans[s.id].target.lessonId))]) : items;
  const returns: Ref[] = [];
  const result = rows.flatMap(({ id, date, startMin, durMin, logs }) => {
    if (!date) return [];
    const plan = ctx.plans[id];
    const { target, optIn, version } = plan;
    const row = homework.find(r => r.lesson.id === target.lessonId && r.lesson.studentId === ctx.student.id);
    const resolved = resolveHomeworkTarget(row, target);
    if (planReturned(plan, row)) returns.push({ slotId: id, version });
    if (!onlyIds && (logs.length || localInterval(date, startMin, durMin, ctx.tz).end <= Date.now())) return [];
    return [{ slotId: id, version, date, startMin, durMin, optIn, target, tz: ctx.tz, status: resolved.status,
      ...(resolved.status === "open" ? { title: resolved.title, index: resolved.index } : {}) }];
  });
  if (returns.length) await recordReturns(db, userId, returns);
  return result;
}

export async function resolvePlanLink(userId: string, ref: Ref) {
  if (!validRef(ref)) return;
  const ctx = await context(db, userId);
  const p = ctx?.plans[ref.slotId];
  if (!ctx || !p || p.studentId !== ctx.student.id || p.version !== ref.version) return;
  const slot = await db.studySlot.findFirst({ where: { ...slots(ctx), id: ref.slotId } });
  if (!slot) return;
  return assigned(db, ctx, p.target);
}

export async function previewPlan(userId: string, target: HomeworkTarget, duration: number) {
  if (!isHomeworkTarget(target) || !validTime({ date: "2026-01-01", startMin: 0, durMin: duration })) return;
  const ctx = await context(db, userId);
  if (!ctx) return;
  const { student, tz } = ctx;
  const goal = await assigned(db, ctx, target);
  if (goal.status !== "open") return { status: goal.status } as const;
  const prev = await existing(db, ctx, target);
  if (!prev && !planFlags().planning) return;
  const next = await db.lessonInstance.findFirst({ where: { studentId: student.id, status: "PLANNED", startsAt: { gt: new Date() } },
    orderBy: { startsAt: "asc" }, select: { startsAt: true } });
  const now = new Date();
  const today = isoDay(now, tz), tomorrow = addDaysIso(today, 1);
  const available = async (date: string, startMin: number) => {
    const { busy } = await draftCalendar(student, mondayOf(date), tz, db, prev?.id);
    return firstFree({ date, startMin, durMin: duration }, tz, +now, busy);
  };
  const evening = await available(today, Math.max(1080, Math.ceil((minutesOfDay(now, tz) + 1) / 5) * 5));
  const morning = await available(tomorrow, 540);
  const plan: PlanSummary | undefined = prev?.date ? {
    slotId: prev.id, version: ctx.plans[prev.id].version, optIn: ctx.plans[prev.id].optIn,
    target, date: prev.date, startMin: prev.startMin, durMin: prev.durMin, tz, status: "open", title: goal.title, index: goal.index,
  } : undefined;
  return { ...goal, tz, plan, today, evening, morning, next: next?.startsAt, now: +now, reminders: planFlags().reminders };
}

async function alternative(tx: Tx, ctx: Context, time: PlanTime, skip?: string) {
  const now = Date.now();
  for (let day = 0; day < 8; day++) {
    const date = addDaysIso(time.date, day);
    const { busy } = await draftCalendar(ctx.student, mondayOf(date), ctx.tz, tx, skip);
    const result = firstFree({ ...time, date, startMin: day ? 0 : time.startMin }, ctx.tz, now, busy);
    if (result) return result;
  }
  return null;
}

async function apply(tx: Tx, userId: string, input: Change): Promise<Result> {
  const stale = { ok: false, error: "changed" } as const;
  const ctx = await context(tx, userId, true);
  if (!ctx || !input || !["cancel", "mark", "detach", "save"].includes(input.action)) return stale;
  const { student, plans, tz } = ctx;
  const ref = input.previous;
  if (ref !== undefined && !validRef(ref)) return stale;
  const old = ref && plans[ref.slotId];
  const slot = ref && await tx.studySlot.findFirst({ where: { ...slots(ctx), id: ref.slotId }, include: { logs: true } });
  if (ref && (!old || old.version !== ref.version || old.studentId !== student.id || !slot?.date)) return stale;
  if (input.action !== "save" && !ref) return stale;
  if (input.action === "mark") {
    if (!slot?.date || typeof input.on !== "boolean" ||
        localInterval(slot.date, slot.startMin, slot.durMin, tz).start > Date.now()) return stale;
    const key = { slotId: slot.id, day: slot.date };
    if (input.on) {
      await tx.studyLog.upsert({ where: { slotId_day: key },
        create: { ...key, studentId: student.id, status: "done", minutes: slot.durMin }, update: { status: "done", minutes: slot.durMin } });
      await cancelPlanReminders(tx, userId, slot.id);
      if (old) old.optIn = false;
      await writePlans(tx, userId, plans);
    } else await tx.studyLog.deleteMany({ where: { ...key, status: "done" } });
    return { ok: true };
  }
  if (slot?.logs.length) return stale;
  const remove = async () => {
    if (!slot || !old) return;
    const [row] = await homeworkFor({ studentId: student.id }, [old.target.lessonId], tx);
    if (planReturned(old, row)) await recordReturns(tx, userId, [{ slotId: slot.id, version: old.version }]);
    await cancelPlanReminders(tx, userId, slot.id);
    await tx.studySlot.delete({ where: { id: slot.id } });
    delete plans[slot.id];
  };
  if (input.action === "cancel" || input.action === "detach") {
    if (!slot?.date) return stale;
    if (input.action === "detach") {
      const kind = input.kind;
      if (!isKind(kind) || kind === "words" || kind === "homework" || typeof input.title !== "string") return stale;
      const title = input.title.trim().slice(0, 80) || null;
      if (kind === "other" && !title) return stale;
      await tx.studySlot.create({ data: { kind, title, studentId: student.id, date: slot.date, from: slot.date,
        repeat: false, remind: false, startMin: slot.startMin, durMin: slot.durMin } });
    }
    await remove();
    if (old) await recordPlanHistory(tx, userId, old, slot.id, input.action === "cancel" ? "cancelled" : "removed", Date.now());
    await writePlans(tx, userId, plans);
    await recordPlanMetric(tx, userId, "cancelled");
    return { ok: true };
  }
  const { time, target, optIn } = input;
  if ((!ref && !planFlags().planning) || typeof optIn !== "boolean" || (optIn && !planFlags().reminders) ||
      !isHomeworkTarget(target) || (old && !sameGoal(old.target, target)) || tz !== input.tz) return stale;
  if (!validTime(time)) return { ok: false, error: "time" };
  const { date, startMin, durMin } = time;
  // Same lesson lock as submission/withdrawal. The serializable snapshot also covers the whole calendar.
  await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${target.lessonId} AND "studentId" = ${student.id} FOR UPDATE`;
  const resolved = await assigned(tx, ctx, target);
  if (resolved.status !== "open") return { ok: false, error: resolved.status };
  const summary = { target, tz, status: resolved.status, title: resolved.title, index: resolved.index };
  const current = await existing(tx, ctx, target);
  if (ref && current && current.id !== ref.slotId) return stale;
  if (!ref) {
    if (current?.date) return { ok: true, plan: { ...summary, slotId: current.id, version: plans[current.id].version,
      date: current.date, startMin: current.startMin, durMin: current.durMin, optIn: plans[current.id].optIn } };
  }
  const { busy } = await draftCalendar(student, mondayOf(date), tz, tx, slot?.id);
  const now = Date.now();
  if (!freeTime(time, tz, now, [])) return { ok: false, error: "time" };
  if (!freeTime(time, tz, now, busy)) return { ok: false, error: "conflict", alternative: await alternative(tx, ctx, time, slot?.id) };
  if (optIn && localInterval(date, startMin, durMin, tz).start - now < 900000) return { ok: false, error: "late" };
  await remove();
  const slotId = "hwp_" + randomUUID();
  await tx.studySlot.create({ data: { id: slotId, studentId: student.id, date, from: date, startMin, durMin,
    repeat: false, kind: "homework", remind: false } });
  const version = (old?.version ?? 0) + 1;
  const { start, end } = localInterval(date, startMin, durMin, tz);
  plans[slotId] = { target, studentId: student.id, version, optIn, savedAt: now,
    planId: old?.planId ?? ref?.slotId ?? slotId, start, end };
  await writePlans(tx, userId, plans);
  await recordPlanHistory(tx, userId, plans[slotId], slotId, "scheduled", now);
  await recordPlanMetric(tx, userId, ref ? "moved" : "created");
  return { ok: true, plan: { ...summary, slotId, version, date, startMin, durMin, optIn } };
}

export async function changePlan(userId: string, input: Change): Promise<Result> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(tx => apply(tx, userId, input), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (e) {
      // Raw SELECT FOR UPDATE reports PostgreSQL serialization failures as P2010.
      if (!(e instanceof Prisma.PrismaClientKnownRequestError) || !(e.code === "P2034" ||
          (e.code === "P2010" && ["40001", "40P01"].includes(String(e.meta?.code))))) throw e;
      if (attempt >= 2) return { ok: false, error: "changed" };
    }
  }
}
