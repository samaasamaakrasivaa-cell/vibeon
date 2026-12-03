"use server";
import { revalidatePath } from "next/cache";
import { db } from "../db";
import { hasStudentOverlap, inTeacherSchedule } from "./schedule-conflicts";
import { requireUser } from "../auth/session";
import { getT } from "../i18n/server";
import { repriceLessons } from "../billing/engine";
import { CHARACTER_KEYS } from "@/components/awards/Characters";

// Группы учеников. Групповое занятие — это урок у каждого ученика группы с общим slotId:
// оплата, абонементы, домашка и кабинет ученика работают как с обычными уроками, а в расписании и в классе это одно занятие.

type R = { ok: true; id?: string } | { ok: false; error: string };
type Input = { title: string; price?: number | null; memberIds: string[]; level?: string; callLink?: string; info?: string };
// настройки группы: уровень, ссылка на созвон (подставляется в класс), «О группе» — заметка учителя
const extra = (i: Input) => ({
  level: (i.level ?? "").trim().slice(0, 20) || null,
  callLink: /^https?:\/\/\S+$/i.test((i.callLink ?? "").trim()) ? (i.callLink ?? "").trim().slice(0, 500) : null,
  info: (i.info ?? "").trim().slice(0, 3000) || null,
});

async function me() {
  return requireUser("TEACHER");
}

const cleanPrice = (p: unknown) => {
  const n = Math.round(Number(p));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 1_000_000) : null;
};

async function ownStudents(ids: string[], teacherId: string) {
  const list = await db.student.findMany({ where: { id: { in: [...new Set(ids)].slice(0, 50) }, teacherId, status: { in: ["ACTIVE", "INVITED"] } } });
  return list;
}

function refresh() {
  revalidatePath("/teacher", "layout");
}

export async function createGroup(input: Input): Promise<R> {
  const { t } = await getT();
  const teacher = await me();
  const title = (input.title ?? "").trim().slice(0, 80);
  if (!title) return { ok: false, error: t("grp.err.title") };
  const members = await ownStudents(input.memberIds ?? [], teacher.id);
  if (members.length < 1) return { ok: false, error: t("grp.err.members") };
  if (input.callLink?.trim() && !extra(input).callLink) return { ok: false, error: t("grp.err.link") };
  const g = await db.group.create({ data: { teacherId: teacher.id, title, price: cleanPrice(input.price), ...extra(input), members: { create: members.map((s) => ({ studentId: s.id })) } } });
  refresh();
  return { ok: true, id: g.id };
}

/** Название, цена и состав. Новым участникам добавляются будущие занятия группы, у ушедших будущие занятия удаляются. */
export async function updateGroup(id: string, input: Input): Promise<R> {
  const { t } = await getT();
  const teacher = await me();
  const g = await db.group.findUnique({ where: { id }, include: { members: true } });
  if (!g || g.teacherId !== teacher.id) return { ok: false, error: "not found" };
  const title = (input.title ?? "").trim().slice(0, 80);
  if (!title) return { ok: false, error: t("grp.err.title") };
  const members = await ownStudents(input.memberIds ?? [], teacher.id);
  if (members.length < 1) return { ok: false, error: t("grp.err.members") };
  const price = cleanPrice(input.price);
  if (input.callLink?.trim() && !extra(input).callLink) return { ok: false, error: t("grp.err.link") };
  const now = new Date();
  const next = new Set(members.map((student) => student.id));

  const updated = await inTeacherSchedule(teacher.id, async (tx) => {
    const current = await tx.group.findUnique({ where: { id, teacherId: teacher.id }, include: { members: true } });
    if (!current) return false;
    const was = new Set(current.members.map((member) => member.studentId));
    const added = members.filter((student) => !was.has(student.id));
    const removed = [...was].filter((studentId) => !next.has(studentId));
    const future = added.length ? await tx.lessonInstance.findMany({
      where: { groupId: id, status: "PLANNED", startsAt: { gt: now }, slotId: { not: null } }, orderBy: { id: "desc" },
    }) : [];
    const slots = new Map(future.map((lesson) => [lesson.slotId!, lesson]));
    const rows = [...slots.values()].flatMap((lesson) => added.map((student) => ({
      teacherId: teacher.id, studentId: student.id, groupId: id, slotId: lesson.slotId, seriesId: lesson.seriesId,
      templateId: lesson.templateId, startsAt: lesson.startsAt, durationMin: lesson.durationMin,
      price: price ?? student.price ?? null, callLink: lesson.callLink,
    })));
    if (await hasStudentOverlap(tx, teacher.id, rows)) return false;

    await tx.group.update({ where: { id }, data: { title, price, ...extra(input) } });
    if (removed.length) {
      await tx.groupMember.deleteMany({ where: { groupId: id, studentId: { in: removed } } });
      await tx.lessonInstance.deleteMany({ where: { groupId: id, studentId: { in: removed }, status: "PLANNED", startsAt: { gt: now } } });
    }
    if (added.length) await tx.groupMember.createMany({ data: added.map((student) => ({ groupId: id, studentId: student.id })), skipDuplicates: true });
    if (rows.length) await tx.lessonInstance.createMany({ data: rows });
    if (price !== current.price) {
      for (const student of members)
        await tx.lessonInstance.updateMany({ where: { groupId: id, studentId: student.id, status: "PLANNED", startsAt: { gt: now } }, data: { price: price ?? student.price ?? null } });
    }
    return true;
  });
  if (!updated) return { ok: false, error: t("sch.studentOverlap") };
  // цена группы поменялась — и в проведённых, но ещё не оплаченных групповых занятиях, и в неоплаченных счетах
  if (price !== g.price) for (const sid of next) await repriceLessons(sid);
  refresh();
  return { ok: true, id };
}

/** Удалить группу: будущие занятия группы удаляются, проведённые остаются у учеников (в оплатах и истории). */
export async function deleteGroup(id: string): Promise<R> {
  const teacher = await me();
  const g = await db.group.findUnique({ where: { id } });
  if (!g || g.teacherId !== teacher.id) return { ok: false, error: "not found" };
  await db.$transaction([
    db.lessonInstance.deleteMany({ where: { groupId: id, status: "PLANNED", startsAt: { gt: new Date() } } }),
    db.group.delete({ where: { id } }),
  ]);
  refresh();
  return { ok: true };
}

/** Аватарка группы: персонаж «char:…» (кнопка «Сгенерировать» выбирает случайного, можно выбрать самому) или null — значок группы. */
export async function setGroupAvatar(id: string, v: string | null): Promise<R> {
  const teacher = await me();
  const g = await db.group.findUnique({ where: { id }, select: { teacherId: true } });
  if (!g || g.teacherId !== teacher.id) return { ok: false, error: "not found" };
  if (v !== null && !(v.startsWith("char:") && CHARACTER_KEYS.includes(v.slice(5)))) return { ok: false, error: "char" };
  await db.group.update({ where: { id }, data: { avatar: v } });
  revalidatePath("/teacher/students");
  return { ok: true };
}
