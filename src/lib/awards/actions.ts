"use server";
import { revalidatePath } from "next/cache";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { decideSupport } from "../teacher/homework-support";
import { notify } from "../notify";
import { fromZoned, parseIsoDay } from "../time";
import { CHARACTER_KEYS } from "@/components/awards/Characters";
import { ICONS, METALS } from "./catalog";
import { issueOrdinaryAward } from "./issue";
import { tgEnabled } from "../notify/telegram";
import { settingsOf } from "../notify/settings";
import { takeTgAvatar } from "./avatar";

type R = { ok: true } | { ok: false; error: string };

/** Ученик выбрал аватарку сам: персонаж, своё фото или «оставить» фото из Telegram. */
export async function studentChose(s: { avatarSrc: string | null; avatarNotice: boolean }) {
  return s.avatarSrc === "char" || s.avatarSrc === "upload" || (s.avatarSrc === "tg" && !s.avatarNotice);
}

async function teacherStudent(studentId: string) {
  const me = await requireUser("TEACHER");
  const s = await db.student.findUnique({ where: { id: studentId } });
  if (!s || s.teacherId !== me.id) throw new Error("not found");
  return { me, s };
}
const refresh = (studentId: string) => { revalidatePath(`/teacher/students/${studentId}`); revalidatePath("/student", "layout"); };

export type GiveInput = {
  kind: "title" | "cheer"; key: string | null; name: string; why: string; icon: string; color: string;
  term: "week" | "month" | "date" | "forever"; until?: string; onMain: boolean; telegramRequested: boolean; operationId: string;
  /** выдаём из «Моих» — обновляем этот статус, а не создаём копию (например, на другом языке) */
  tplId?: string | null;
};

/** Only expose the available action. Delivery eligibility is checked again by Platform. */
export async function canNotifyAwardInTelegram(studentId: string) {
  const me = await requireUser("TEACHER");
  const student = await db.student.findFirst({
    where: { id: studentId, teacherId: me.id, status: "ACTIVE" },
    select: { user: { select: { telegramChatId: true, role: true, notify: true } } },
  });
  const user = student?.user;
  return !!user?.telegramChatId && user.role === "STUDENT" && tgEnabled() && settingsOf(user.role, user.notify).tg.progress === true;
}

/** Выдать статус: титул (качество; можно показать на главном экране) или поощрение (момент; только в «Мои награды»). */
export async function giveAward(studentId: string, x: GiveInput | { supportId: string; name: string; why: string; external: boolean }) {
  const me = await requireUser("TEACHER");
  if (typeof studentId !== "string" || !x || typeof x !== "object") return { ok: false as const, error: "source" };
  // Personal encouragement never enters the reusable templates or translation queue.
  if ("supportId" in x) {
    if (typeof x.supportId !== "string" || typeof x.name !== "string" || typeof x.why !== "string" ||
      typeof x.external !== "boolean" || Object.keys(x).some(k => !["supportId", "name", "why", "external"].includes(k))) {
      return { ok: false as const, error: "source" };
    }
    const name = x.name.trim().slice(0, 80);
    if (!name) return { ok: false as const, error: "name" };
    const result = await decideSupport(me.id, studentId, x.supportId, {
      name, why: x.why.trim().slice(0, 500), external: x.external === true,
    });
    if (!result) return { ok: false as const, error: "stale" };
    if (result.notice) {
      try {
        await notify({ ...result.notice, quiet: [22, 9] });
      } catch {
        // The award is already committed. A retry must never issue it twice.
        console.error("Could not queue homework encouragement notice");
      }
    }
    revalidatePath("/teacher");
    refresh(studentId);
    return { ok: true as const, id: result.id };
  }
  const result = await issueOrdinaryAward(me.id, studentId, x);
  if (result.ok) refresh(studentId);
  return result;
}

async function ownAward(id: string) {
  const me = await requireUser("TEACHER");
  const a = await db.award.findUnique({ where: { id } });
  if (!a || a.teacherId !== me.id) throw new Error("not found");
  return a;
}

/** Показывать титул у приветствия ученика или только в «Мои награды». */
export async function setAwardMain(id: string, onMain: boolean): Promise<R> {
  const a = await ownAward(id);
  if (a.kind !== "title") return { ok: false, error: "kind" };
  await db.award.update({ where: { id }, data: { onMain, ...(onMain ? {} : { pinned: false }) } });
  if (onMain && !(await db.award.count({ where: { studentId: a.studentId, pinned: true } }))) await db.award.update({ where: { id }, data: { pinned: true } });
  refresh(a.studentId);
  return { ok: true };
}

/** Сделать титул главным: под именем ученика, корона на аватарке. */
export async function pinAward(id: string): Promise<R> {
  const a = await ownAward(id);
  if (a.kind !== "title") return { ok: false, error: "kind" };
  await db.$transaction([
    db.award.updateMany({ where: { studentId: a.studentId, pinned: true }, data: { pinned: false } }),
    db.award.update({ where: { id }, data: { pinned: true, onMain: true } }),
  ]);
  refresh(a.studentId);
  return { ok: true };
}

/** Изменить выданный статус: название, «за что», значок, металл; у титула — срок (yyyy-mm-dd или пусто — бессрочно). */
export async function updateAward(id: string, x: { name: string; why: string; icon: string; color: string; until?: string | null }): Promise<R> {
  const a = await ownAward(id);
  const me = await requireUser("TEACHER");
  const name = x.name.trim().slice(0, 80);
  if (!name) return { ok: false, error: "name" };
  if (!(x.icon in ICONS) || !(x.color in METALS)) return { ok: false, error: "style" };
  let until: Date | null | undefined;
  if (a.kind === "title" && x.until !== undefined) {
    if (!x.until) until = null;
    else {
      const d = parseIsoDay(x.until);
      if (!d) return { ok: false, error: "date" };
      until = fromZoned(d.y, d.m, d.d, 23, 59, me.timezone);
    }
  }
  await db.award.update({ where: { id }, data: { name, why: x.why.trim().slice(0, 500) || null, icon: x.icon, color: x.color, ...(until !== undefined ? { until } : {}) } });
  refresh(a.studentId);
  return { ok: true };
}

/** Поправить свой статус из «Моих»: название и «за что» на русском и английском. */
export async function updateTemplate(id: string, x: { nameRu: string; nameEn: string; whyRu: string; whyEn: string }): Promise<R> {
  const me = await requireUser("TEACHER");
  const t = await db.awardTemplate.findFirst({ where: { id, teacherId: me.id } });
  if (!t) return { ok: false, error: "nf" };
  const cut = (v: string, n: number) => v.trim().slice(0, n) || null;
  if (!x.nameRu.trim() && !x.nameEn.trim()) return { ok: false, error: "name" };
  await db.awardTemplate.update({ where: { id }, data: { nameRu: cut(x.nameRu, 80), nameEn: cut(x.nameEn, 80), whyRu: cut(x.whyRu, 500), whyEn: cut(x.whyEn, 500) } });
  revalidatePath("/teacher/students", "layout");
  return { ok: true };
}

/** Убрать свой статус из картотеки «Мои» (у учеников он остаётся). */
export async function deleteTemplate(id: string): Promise<R> {
  const me = await requireUser("TEACHER");
  await db.awardTemplate.deleteMany({ where: { id, teacherId: me.id } });
  revalidatePath("/teacher/students", "layout");
  return { ok: true };
}

export async function deleteAward(id: string): Promise<R> {
  const a = await ownAward(id);
  await db.award.delete({ where: { id } });
  refresh(a.studentId);
  return { ok: true };
}

/** Учитель выбирает ученику персонажа — пока ученик сам не выбрал аватарку (своё фото, персонажа или оставил фото из Telegram). */
export async function setStudentAvatar(studentId: string, v: string | null): Promise<R> {
  const { s } = await teacherStudent(studentId);
  if (await studentChose(s)) return { ok: false, error: "chosen" };
  if (v !== null && !(v.startsWith("char:") && CHARACTER_KEYS.includes(v.slice(5)))) return { ok: false, error: "char" };
  await db.student.update({ where: { id: studentId }, data: { avatar: v, avatarSrc: v ? "teacher" : null, avatarNotice: false } });
  refresh(studentId);
  revalidatePath("/teacher/students");
  return { ok: true };
}

// ───────── Ученик ─────────

async function myStudent() {
  const me = await requireUser("STUDENT");
  const s = await db.student.findUnique({ where: { userId: me.id } });
  if (!s) throw new Error("not found");
  return { me, s };
}

/** Праздничное окно показано. */
export async function markAwardSeen(id: string): Promise<R> {
  const { s } = await myStudent();
  await db.award.updateMany({ where: { id, studentId: s.id, seenAt: null }, data: { seenAt: new Date() } });
  return { ok: true };
}

/** Аватарка ученика: персонаж («char:owl»), своё загруженное фото (ссылка на файл) или фото из Telegram («tg»). */
export async function setMyAvatar(v: string): Promise<R> {
  const { me, s } = await myStudent();
  if (v === "tg") {
    const ok = await takeTgAvatar(s.id, false);
    if (!ok) return { ok: false, error: "tg" };
  } else if (v.startsWith("char:")) {
    if (!CHARACTER_KEYS.includes(v.slice(5))) return { ok: false, error: "char" };
    await db.student.update({ where: { id: s.id }, data: { avatar: v, avatarSrc: "char", avatarNotice: false } });
  } else {
    const m = /^\/api\/files\/(.+)$/.exec(v);
    const up = m ? await db.upload.findUnique({ where: { path: m[1] } }) : null;
    if (!up || up.ownerId !== me.id || !up.mime.startsWith("image/")) return { ok: false, error: "file" };
    await db.student.update({ where: { id: s.id }, data: { avatar: v, avatarSrc: "upload", avatarNotice: false } });
  }
  revalidatePath("/student", "layout");
  return { ok: true };
}

/** «Оставить» фото из Telegram — больше не спрашиваем. */
export async function keepMyAvatar(): Promise<R> {
  const { s } = await myStudent();
  await db.student.update({ where: { id: s.id }, data: { avatarNotice: false } });
  revalidatePath("/student", "layout");
  return { ok: true };
}
