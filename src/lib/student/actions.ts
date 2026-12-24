"use server";
import { acknowledgeChatReads } from "@/lib/chat/reads";
import { editPersonalMessage } from "@/lib/chat/edit-personal";
import { announceStudentMessage, refreshTeacherChat } from "@/lib/chat/teacher-notices";
import { revalidatePath } from "next/cache";
import { loginOf } from "../auth/cabinet";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { chatAccess } from "./access";
import { personalHistory, readPersonal } from "../chat/history";
import { CHAT_PAGE_SIZE, messageBody, messageRequestId, personalMessage, type PersonalMessage } from "../chat/messages";
import { getT } from "../i18n/server";
import { translate } from "../i18n/dict";
import { searchDictionary } from "../ai/dictionary-lookup";
import { AiError, lookupWordCard, scrub } from "../ai/gateway";
import { wordCardInput } from "../ai/word-card";
import { rateLimit } from "../rate-limit";
import { publish } from "../live/bus";
import { hashPassword, MIN_PASSWORD, verifyPassword } from "../auth/password";
import { isoDay } from "../time";
import { completeNotes, notify } from "../notify";
import { learningAnswers, patchStudentForm } from "./form";
import { wordTranslations } from "./word-translations";
import { savePersonalWord, type WordConfirmation } from "./save-personal-word";

export type R = { ok: true } | { ok: false; error: string };
const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function myStudent() {
  const u = await requireUser("STUDENT");
  const s = await db.student.findUnique({ where: { userId: u.id } });
  if (!s) throw new Error("no student");
  return { u, s };
}

/** Сообщение в переписке учитель ↔ ученик. */
export async function sendMessage(studentId: string, text: string, requestId?: string): Promise<{ ok: true; message: PersonalMessage } | { ok: false; error: string }> {
  const acc = await chatAccess(studentId);
  if (!acc) return { ok: false, error: "forbidden" };
  const body = messageBody(text);
  if (!body.ok) return body;
  const id = messageRequestId(requestId);
  const scope = { studentId, senderId: acc.u.id };
  const data = { ...scope, text: body.text, ...(id ? { id } : {}) };
  const inserted = id ? (await db.message.createMany({ data, skipDuplicates: true })).count > 0 : true;
  const row = id ? await db.message.findFirst({ where: { id, ...scope } }) : await db.message.create({ data });
  if (!row) return { ok: false, error: "message" };
  const message = personalMessage(row);
  if (!inserted) return { ok: true, message };
  publish(`chat:${studentId}`, "chat", message);
  if (acc.u.role === "STUDENT") announceStudentMessage(acc.s.teacherId, studentId, acc.s.name, message.id);
  else refreshTeacherChat(acc.s.teacherId);
  const incomingLink = acc.u.role === "TEACHER" ? `/teacher/chat?s=${studentId}` : "/student/messages";
  const outgoingLink = acc.u.role === "TEACHER" ? "/student/messages" : `/teacher/chat?s=${studentId}`;
  // Delivery failures do not undo a message already stored in the conversation.
  try {
    await completeNotes(acc.u.id, { kind: ["message"], link: incomingLink });
    const to = acc.u.role === "TEACHER" ? acc.s.userId : acc.s.teacherId;
    if (to && !await db.notification.findFirst({ where: { userId: to, kind: "message", link: outgoingLink, readAt: null } })) {
      const recipient = await db.user.findUnique({ where: { id: to }, select: { lang: true } });
      await notify({ userId: to, kind: "message", title: translate(recipient?.lang === "EN" ? "en" : "ru", "msg.newNotice", { name: acc.u.name }), action: "reply", link: outgoingLink });
    }
  } catch (error) {
    console.error("[chat] message notification failed", error instanceof Error ? error.name : "");
  }
  return { ok: true, message };
}

/** Edit an existing personal message without creating another message or notification. */
export async function editThreadMessage(studentId: string, id: string, text: string) {
  const acc = await chatAccess(studentId);
  if (!acc) return { ok: false as const, error: "forbidden" };
  const result = await editPersonalMessage(studentId, acc.u.id, id, text);
  if (!result.ok) return result;
  const message = personalMessage(result.row);
  publish(`chat:${studentId}`, "chat", message);
  refreshTeacherChat(acc.s.teacherId);
  return { ok: true as const, message };
}

export async function loadThreadHistory(studentId: string, before?: string) {
  const acc = await chatAccess(studentId);
  if (!acc) return { ok: false as const };
  return { ok: true as const, ...(await personalHistory(studentId, before, acc.u)) };
}

export async function markThreadRead(studentId: string, ids: string[]) {
  const acc = await chatAccess(studentId);
  if (!acc) return { ok: false as const };
  const requested = Array.isArray(ids) ? ids.slice(0, CHAT_PAGE_SIZE).filter((id) => typeof id === "string" && id.length <= 60) : [];
  const rows = await readPersonal(studentId, acc.u.id, requested);
  const channel = `chat:${studentId}`;
  if (rows.length) publish(channel, "chatRead", { reader: acc.u.id, ids: rows.map(({ id }) => id) });
  await acknowledgeChatReads(`personal:${studentId}`, acc.u.id, requested, (sender, readIds) => {
    publish(channel, "chatRead", { sender, ids: readIds });
  });
  if (rows.length && acc.u.role === "TEACHER") refreshTeacherChat(acc.s.teacherId);
  return { ok: true as const, changed: rows.length };
}

/** Запрос дополнительного урока или переноса — готовое сообщение учителю. */
export async function requestLesson(text: string): Promise<R> {
  const { s } = await myStudent();
  const r = await sendMessage(s.id, text);
  revalidatePath("/student/messages");
  return r;
}

/** Ответ учителя на вопрос ученика. */
export async function answerQuestion(id: string, text: string): Promise<R> {
  const { t } = await getT();
  const me = await requireUser("TEACHER");
  const q = await db.question.findUnique({ where: { id }, include: { student: true } });
  if (!q || q.student.teacherId !== me.id) return { ok: false, error: "not found" };
  const answer = str(text, 4000);
  if (!answer) return { ok: false, error: t("qs.err.empty") };
  await db.question.update({ where: { id }, data: { teacherAnswer: answer, answeredAt: new Date() } });
  // все вопросы отвечены — уведомления «Ответить» сделаны
  if (!(await db.question.count({ where: { student: { teacherId: me.id }, answeredAt: null } }))) await completeNotes(me.id, { kind: ["question"], link: "/teacher/questions" });
  if (q.student.userId) await notify({ userId: q.student.userId, kind: "answer", title: `${me.name}: ${answer.slice(0, 100)}`, action: "reply", link: "/student/questions" });
  revalidatePath("/teacher/questions");
  return { ok: true };
}

/** Вопрос ученика вне урока (из раздела «Вопросы»). */
export async function askQuestion(text: string, context: string): Promise<R> {
  const { u, s } = await myStudent();
  const body = str(text, 2000);
  if (!body) return { ok: false, error: "empty" };
  await db.question.create({ data: { studentId: s.id, text: body, context: str(context, 300) || null, askedTeacher: true } });
  await notify({ userId: s.teacherId, kind: "question", title: `${u.name}: ${body.slice(0, 120)}`, action: "reply", link: "/teacher/questions" });
  revalidatePath("/student/questions");
  return { ok: true };
}

// ───────── Слова ─────────

const INTERVAL_DAYS = [0, 1, 3, 7, 21]; // интервальное повторение по уровням 0–4

export async function setWordGoal(goal: number, days: number[], remindAt: string): Promise<R> {
  const { u, s } = await myStudent();
  const owner = { userId: u.id };
  await db.$transaction([
    db.student.update({
      where: { id: s.id, ...owner },
      data: {
        wordGoal: [5, 10, 15, 20].includes(goal) ? goal : 15,
        wordDays: [...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(),
        remindAt: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(remindAt) ? remindAt : "19:00",
      },
    }),
    patchStudentForm(s.id, owner, { wordGoalConfigured: true }),
  ]);
  revalidatePath("/student/words");
  revalidatePath("/student/schedule");
  revalidatePath("/student");
  return { ok: true };
}

/** Результат одной карточки тренировки: уровень слова растёт или падает, следующий показ — по интервалу. */
export async function practiceResult(wordId: string, correct: boolean): Promise<R> {
  const { s } = await myStudent();
  const w = await db.word.findUnique({ where: { id: wordId } });
  if (!w || w.studentId !== s.id) return { ok: false, error: "not found" };
  const level = correct ? Math.min(4, w.level + 1) : Math.max(0, w.level - 1);
  await db.word.update({ where: { id: wordId }, data: { level, nextReviewAt: new Date(Date.now() + INTERVAL_DAYS[level] * 864e5) } });
  const day = isoDay(new Date(), s.timezone);
  await db.wordPractice.upsert({ where: { studentId_day: { studentId: s.id, day } }, create: { studentId: s.id, day, count: 1 }, update: { count: { increment: 1 } } });
  return { ok: true };
}

export async function lookupMyWord(query: string) {
  const { u, s } = await myStudent();
  return searchDictionary(() => query, {
    userId: u.id,
    teacherId: s.teacherId,
    names: [u.name, u.lastName, s.name, s.lastName],
  });
}

export async function addMyWord(word: string, tr: string, ex: string, options?: { confirmation?: WordConfirmation; definition?: string }) {
  const { s } = await myStudent();
  const result = await savePersonalWord(s.id, { word, translation: tr, example: ex, confirmation: options?.confirmation, definition: options?.definition });
  if (result.status === "added" || result.status === "updated") {
    revalidatePath("/student/words");
    return { status: result.status, savedTranslation: result.savedTranslation };
  }
  return result.status === "confirm" ? result : { status: result.status };
}

/** Дополняет только пустые поля личного слова. IPA и синонимы остаются в словарном кэше. */
export async function enrichMyWord(id: string, suggestSynonyms = false, selectedMeaning?: string): Promise<
  | { ok: true; definition: string | null; example: string | null; ipa: string | null; synonyms: string[] | null }
  | { ok: false; error: "not-found" | "limit" | "unavailable" }
> {
  const { u, s } = await myStudent();
  if (typeof id !== "string" || id.length > 100) return { ok: false, error: "not-found" };
  const word = await db.word.findFirst({ where: { id, studentId: s.id } });
  if (!word) return { ok: false, error: "not-found" };

  const meanings = wordTranslations(word.translation);
  if (selectedMeaning !== undefined && (suggestSynonyms !== true || !meanings.includes(selectedMeaning))) {
    return { ok: false, error: "not-found" };
  }
  const input = wordCardInput(word.word, selectedMeaning ?? meanings[0]);
  const names = [u.name, u.lastName, s.name, s.lastName];
  if (!input || scrub(input.word, names) !== input.word || scrub(input.translation, names) !== input.translation) {
    return { ok: false, error: "unavailable" };
  }
  if (!(await rateLimit(`word-card:${s.id}`, 20))) return { ok: false, error: "limit" };

  try {
    const details = await lookupWordCard(input, { userId: u.id, teacherId: s.teacherId }, suggestSynonyms === true);
    if (selectedMeaning !== undefined && selectedMeaning !== meanings[0]) {
      return { ok: true, definition: word.definition, example: word.example, ipa: details.ipa, synonyms: details.synonyms ?? null };
    }
    const where = { id: word.id, studentId: s.id, word: word.word, translation: word.translation };
    const writes = [];
    if (!word.definition?.trim()) {
      writes.push(db.word.updateMany({ where: { ...where, definition: word.definition }, data: { definition: details.definition } }));
    }
    if (!word.example?.trim()) {
      writes.push(db.word.updateMany({ where: { ...where, example: word.example }, data: { example: details.example } }));
    }
    if (writes.length) await db.$transaction(writes);
    const saved = await db.word.findFirst({ where, select: { definition: true, example: true } });
    if (!saved) return { ok: false, error: "unavailable" };
    return { ok: true, ...saved, ipa: details.ipa, synonyms: details.synonyms ?? null };
  } catch (error) {
    return { ok: false, error: error instanceof AiError && error.code === "limit" ? "limit" : "unavailable" };
  }
}

export async function updateMyWord(id: string, f: { ownExample?: string; translation?: string }): Promise<R> {
  const { s } = await myStudent();
  const w = await db.word.findUnique({ where: { id } });
  if (!w || w.studentId !== s.id) return { ok: false, error: "not found" };
  await db.word.update({ where: { id }, data: { ownExample: f.ownExample !== undefined ? str(f.ownExample, 400) || null : undefined, translation: f.translation !== undefined ? str(f.translation, 200) || null : undefined } });
  return { ok: true };
}

export async function deleteMyWord(id: string): Promise<R> {
  const { s } = await myStudent();
  const w = await db.word.findUnique({ where: { id } });
  if (!w || w.studentId !== s.id) return { ok: false, error: "not found" };
  await db.word.delete({ where: { id } });
  revalidatePath("/student/words");
  return { ok: true };
}

/** Отметка заметки после урока («Твои заметки» на главной). */
export async function setStudentNote(lessonId: string, text: string): Promise<R> {
  const { s } = await myStudent();
  const l = await db.lessonInstance.findUnique({ where: { id: lessonId } });
  if (!l || l.studentId !== s.id) return { ok: false, error: "not found" };
  await db.lessonInstance.update({ where: { id: lessonId }, data: { studentNote: str(text, 4000) || null } });
  revalidatePath("/student");
  return { ok: true };
}

// ───────── Профиль ─────────

export async function updateMyLearningAnswers(_: R | null, f: FormData): Promise<R> {
  const { u, s } = await myStudent();
  const answers = learningAnswers({
    goals: f.getAll("goals"),
    otherGoal: f.get("other"),
    about: f.get("about"),
    since: f.get("since"),
    easy: f.getAll("easy"),
    hard: f.getAll("hard"),
    problem: f.get("problem"),
  });
  const defaults = Object.values(answers).some((answer) => answer.length > 0) ? { filledAt: new Date().toISOString() } : {};
  if (!await patchStudentForm(s.id, { userId: u.id }, answers, defaults)) {
    const { t } = await getT();
    return { ok: false, error: t("tips.formSaveError") };
  }
  revalidatePath("/student");
  revalidatePath("/student/profile");
  revalidatePath(`/teacher/students/${s.id}`);
  return { ok: true };
}

export async function updateMyProfile(f: { name: string; lastName: string; phone: string; telegram: string; timezone: string }): Promise<R> {
  const { t } = await getT();
  const { u, s } = await myStudent();
  const name = str(f.name, 80);
  if (!name) return { ok: false, error: t("auth.err.name") };
  await db.$transaction([
    db.user.update({ where: { id: u.id }, data: { name, lastName: str(f.lastName, 80) || null, phone: str(f.phone, 40) || null, timezone: str(f.timezone, 60) || u.timezone } }),
    db.student.update({ where: { id: s.id }, data: { name, lastName: str(f.lastName, 80) || null, telegram: str(f.telegram, 40) || null, timezone: str(f.timezone, 60) || s.timezone } }),
  ]);
  revalidatePath("/student", "layout");
  return { ok: true };
}

export async function changePassword(oldPw: string, newPw: string): Promise<R> {
  const { t } = await getT();
  const u = await requireUser();
  if (newPw.length < MIN_PASSWORD) return { ok: false, error: t("auth.err.password") };
  // кабинет учителя на входе ученика: пароль один — меняем пароль входа
  const login = await loginOf(u);
  if (login.passwordHash && !(await verifyPassword(oldPw, login.passwordHash))) return { ok: false, error: t("prf.err.old") };
  await db.user.update({ where: { id: login.id }, data: { passwordHash: await hashPassword(newPw) } });
  return { ok: true };
}

/** Новичок закрыл подсказки «С чего начать» на главной. */
export async function hideTips(): Promise<{ ok: true }> {
  const me = await requireUser("STUDENT");
  await db.student.updateMany({ where: { userId: me.id }, data: { tipsDoneAt: new Date() } });
  revalidatePath("/student");
  return { ok: true };
}
