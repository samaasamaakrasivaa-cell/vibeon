import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { db } from "../src/lib/db";
import { acknowledgeChatReads, chatReadReceipts, messageForViewer } from "../src/lib/chat/reads";
import { editPersonalMessage } from "../src/lib/chat/edit-personal";
import { personalHistory, readPersonal, readSupport, supportHistory } from "../src/lib/chat/history";
import { mergePersonal, messageBody, MESSAGE_LIMIT, personalMessage, type PersonalMessage } from "../src/lib/chat/messages";

const url = new URL(process.env.DATABASE_URL ?? "");
assert.ok((url.hostname === "127.0.0.1" && url.pathname === "/chat_support_fixture") ||
  (process.env.GITHUB_ACTIONS === "true" && url.href === "postgresql://vibeon:vibeon@localhost:5432/vibeon"));
const browserFixtures = url.pathname === "/chat_support_fixture" && process.argv.includes("--browser-fixtures");

async function main() {
  const marker = randomUUID();
  const password = "fixture-chat-only";
  const passwordHash = browserFixtures ? await bcrypt.hash(password, 10) : undefined;
  const base = { passwordHash, emailVerifiedAt: new Date(), timezone: "UTC" };
  const teacher = await db.user.create({
    data: { ...base, email: `chat-teacher-${marker}@example.test`, name: "Chat Teacher", role: "TEACHER", teacherProfile: { create: {} } },
  });
  const learner = await db.user.create({
    data: { ...base, email: `chat-student-${marker}@example.test`, name: "Chat Student", role: "STUDENT" },
  });
  const administrator = await db.user.create({
    data: { ...base, email: `chat-admin-${marker}@example.test`, name: "Chat Admin", role: "TEACHER", isAdmin: true, teacherProfile: { create: {} } },
  });
  try {
    const student = await db.student.create({ data: { teacherId: teacher.id, userId: learner.id, name: "Chat Student", status: "ACTIVE" } });
    const otherStudent = await db.student.create({ data: { teacherId: teacher.id, name: "Other Student", status: "ACTIVE" } });
    const time = (index: number) => new Date(Date.UTC(2026, 0, 1, 0, Math.floor(index / 7)));
    const mid = (i: number) => `${marker}-m-${String(i).padStart(3, "0")}`;
    const sid = (i: number) => `${marker}-s-${String(i).padStart(3, "0")}`;
    await db.message.createMany({ data: [
      ...Array.from({ length: 305 }, (_, i) => ({
        id: mid(i + 1), studentId: student.id, senderId: i % 2 ? learner.id : teacher.id,
        text: `Personal ${i + 1}`, createdAt: time(i + 1),
      })),
      { id: mid(306), studentId: otherStudent.id, senderId: teacher.id, text: "Other conversation" },
    ] });
    await db.message.update({ where: { id: mid(304) }, data: { deletedAt: time(320), text: "Deleted message source" } });
    await db.supportMessage.createMany({ data: Array.from({ length: 505 }, (_, i) => ({
      id: sid(i + 1), userId: teacher.id, authorId: i % 2 === 0 ? administrator.id : null, fromAdmin: i % 2 === 0,
      text: `Support ${i + 1}`, createdAt: time(i + 1),
    })) });
    const latest = await personalHistory(student.id);
    assert.equal(latest.messages.length, 50);
    assert.equal(latest.messages.at(-1)?.text, "Personal 305");
    assert.equal(latest.messages.at(-2)?.text, "");
    assert.equal(latest.messages.at(-2)?.deleted, true);
    assert.equal((await personalHistory(student.id, mid(306))).messages.length, 0);
    const personal = [...latest.messages];
    let cursor = latest.before;
    while (cursor) {
      const earlier = await personalHistory(student.id, cursor);
      personal.unshift(...earlier.messages);
      cursor = earlier.before;
    }
    assert.deepEqual(personal.map((message) => message.id), Array.from({ length: 305 }, (_, i) => mid(i + 1)));
    const readIds = [mid(303), mid(302), mid(304), mid(306)];
    assert.deepEqual(await readPersonal(student.id, learner.id, readIds), [{ id: mid(303) }]);
    assert.deepEqual(await readPersonal(student.id, learner.id, readIds), []);
    assert.deepEqual((await personalHistory(student.id)).messages.filter(({ read }) => read).map(({ id }) => id), [mid(303)]);
    assert.equal((await db.message.findUniqueOrThrow({ where: { id: mid(1) } })).readAt, null);
    assert.equal((await db.message.findUniqueOrThrow({ where: { id: mid(306) } })).readAt, null);

    const group = await db.group.create({ data: { teacherId: teacher.id, title: "Test group" } });
    const otherGroup = await db.group.create({ data: { teacherId: teacher.id, title: "Other group" } });
    const groupMessages = await Promise.all([
      { groupId: group.id, senderId: teacher.id },
      { groupId: group.id, senderId: teacher.id },
      { groupId: group.id, senderId: teacher.id },
      { groupId: group.id, senderId: learner.id },
      { groupId: group.id, senderId: teacher.id, deletedAt: time(320) },
      { groupId: otherGroup.id, senderId: teacher.id },
    ].map((item) => db.groupMessage.create({ data: { ...item, text: "Group message" } })));
    const [first, skipped, last, own, removed, acrossGroup] = groupMessages;
    const legacy = { chatDelivery: { [`group:${group.id}`]: { [skipped.id]: skipped.createdAt.toISOString() } } };
    await db.user.update({ where: { id: teacher.id }, data: { notify: legacy } });
    const personalScope = `personal:${student.id}` as const;
    const unreadByViewer = await personalHistory(student.id, undefined, teacher);
    assert.equal(unreadByViewer.messages.find(({ id }) => id === mid(303))!.seen, undefined);
    const personalReceipts: string[] = [];
    await acknowledgeChatReads(personalScope, learner.id, readIds, (sender, confirmed) => {
      assert.equal(sender, teacher.id);
      personalReceipts.push(...confirmed);
    });
    assert.deepEqual(personalReceipts, [mid(303)]);

    const receipts: string[] = [];
    const confirm = (sender: string, ids: string[]) => {
      assert.equal(sender, teacher.id);
      receipts.push(...ids);
    };
    await Promise.all([
      acknowledgeChatReads(`group:${group.id}`, learner.id, [first.id, own.id, removed.id, acrossGroup.id], confirm),
      acknowledgeChatReads(`group:${group.id}`, learner.id, [last.id], confirm),
    ]);
    await acknowledgeChatReads(`group:${group.id}`, learner.id, [last.id], confirm);
    assert.deepEqual(receipts.sort(), [first.id, last.id].sort());
    const sender = await db.user.findUniqueOrThrow({ where: { id: teacher.id }, select: { id: true, notify: true } });
    const stored = chatReadReceipts(sender.notify, `group:${group.id}`);
    const confirmedPersonal = await personalHistory(student.id, undefined, sender);
    assert.deepEqual(confirmedPersonal.messages.filter(({ seen }) => seen).map(({ id }) => id), personalReceipts);
    assert.deepEqual(groupMessages.filter((message) => messageForViewer(personalMessage(message), teacher.id, stored).seen)
      .map(({ id }) => id).sort(), receipts);
    assert.equal(messageForViewer(personalMessage(first), learner.id, stored).seen, undefined);
    const support = await supportHistory(teacher.id);
    assert.equal(support.messages.at(-1)?.text, "Support 505");
    assert.equal(support.messages.length, 50);
    assert.equal((await supportHistory(administrator.id, sid(501))).messages.length, 0);
    assert.equal((await supportHistory(teacher.id, support.before!)).messages.at(-1)?.text, "Support 455");
    assert.equal((await readSupport(teacher.id, true, [sid(504), sid(505)])).count, 1);
    assert.equal((await readSupport(teacher.id, false, [sid(504), sid(505)])).count, 1);
    assert.equal((await db.supportMessage.findUniqueOrThrow({ where: { id: sid(1) } })).readAt, null);
    const original = latest.messages.at(-1)!;
    const beforeEdit = await db.message.findUniqueOrThrow({ where: { id: mid(305) } });
    assert.equal((await editPersonalMessage(student.id, learner.id, mid(305), "Not mine")).ok, false);
    assert.equal((await editPersonalMessage(otherStudent.id, teacher.id, mid(305), "Wrong dialog")).ok, false);
    assert.equal((await editPersonalMessage(student.id, learner.id, mid(304), "Deleted")).ok, false);
    assert.equal((await editPersonalMessage(student.id, teacher.id, mid(305), "  ")).ok, false);
    assert.equal((await editPersonalMessage(student.id, teacher.id, mid(305), "x".repeat(MESSAGE_LIMIT + 1))).ok, false);
    assert.deepEqual(await db.message.findUniqueOrThrow({ where: { id: mid(305) } }), beforeEdit);
    const countBefore = await db.message.count({ where: { studentId: student.id } });
    const updated = await editPersonalMessage(student.id, teacher.id, mid(305), "  Updated from personal chat  ");
    assert.ok(updated.ok);
    assert.equal(updated.row.text, "Updated from personal chat");
    assert.equal(updated.row.createdAt.toISOString(), beforeEdit.createdAt.toISOString());
    assert.equal(updated.row.id, beforeEdit.id);
    assert.equal(updated.row.readAt, beforeEdit.readAt);
    assert.equal(updated.row.replyTo, beforeEdit.replyTo);
    assert.ok(updated.row.editedAt);
    const readBeforeEdit = await db.message.findUniqueOrThrow({ where: { id: mid(303) } });
    const readEdit = await editPersonalMessage(student.id, teacher.id, mid(303), "Read message edited");
    assert.ok(readEdit.ok);
    assert.deepEqual(readEdit.row.readAt, readBeforeEdit.readAt);
    const learnerEdit = await editPersonalMessage(student.id, learner.id, mid(302), "Learner edit");
    assert.ok(learnerEdit.ok);
    assert.equal(await db.message.count({ where: { studentId: student.id } }), countBefore);
    assert.equal((await personalHistory(student.id)).messages.at(-1)?.edited, true);
    const edited: PersonalMessage = { ...original, text: "Current text", edited: true, revisedAt: time(309).toISOString() };
    const deleted: PersonalMessage = { ...edited, text: "", deleted: true, revisedAt: time(310).toISOString() };
    assert.deepEqual(mergePersonal(edited, original), edited);
    assert.deepEqual(mergePersonal(deleted, edited), deleted);
    assert.deepEqual(mergePersonal({ ...original, read: true, seen: true }, edited), { ...edited, read: true, seen: true });
    assert.equal(messageBody("x".repeat(MESSAGE_LIMIT)).ok, true);
    assert.deepEqual(messageBody("x".repeat(MESSAGE_LIMIT + 1)), { ok: false, error: "tooLong" });
    if (browserFixtures) {
      await db.message.update({ where: { id: mid(305) }, data: { text: beforeEdit.text, editedAt: beforeEdit.editedAt } });
      await db.message.update({ where: { id: mid(302) }, data: { text: "Personal 302", editedAt: null } });
      await db.message.update({ where: { id: mid(303) }, data: { text: readBeforeEdit.text, editedAt: readBeforeEdit.editedAt } });
      const template = await db.lessonTemplate.create({ data: {
        title: "Test conversation", unit: { create: { title: "Test", course: { create: { title: "Test", teacherId: teacher.id } } } },
        tasks: { create: { type: "gap", title: "Sentence", content: "I [am] ready.", section: "lesson" } },
      }, include: { tasks: { select: { id: true } } } });
      const lesson = await db.lessonInstance.create({ data: {
        teacherId: teacher.id, studentId: student.id, startsAt: new Date(Date.now() - 10 * 60_000),
        templateId: template.id, live: { revealed: [template.tasks[0].id] },
      } });
      console.log(JSON.stringify({ password, teacher: teacher.email, learner: learner.email, admin: administrator.email,
        teacherId: teacher.id, studentId: student.id, lessonId: lesson.id, taskId: template.tasks[0].id, oldestPersonal: mid(1), oldestSupport: sid(1) }));
    } else {
      console.log("Chat and support history preserve order, deletion, read scope, and message limits");
    }
  } finally {
    if (!browserFixtures) await db.user.deleteMany({ where: { id: { in: [teacher.id, learner.id, administrator.id] } } });
  }
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
