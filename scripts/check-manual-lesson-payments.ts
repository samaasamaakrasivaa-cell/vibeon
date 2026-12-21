import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const url = new URL(process.env.DATABASE_URL ?? "");
assert.ok((url.hostname === "127.0.0.1" && url.pathname === "/finance_manual_fixture") ||
  (process.env.GITHUB_ACTIONS === "true" && url.href === "postgresql://vibeon:vibeon@localhost:5432/vibeon"));
assert.equal(process.env.BILLING_SCHEDULER, "off");
assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
const db = new PrismaClient();
const load = createRequire(import.meta.url);
let failInvoice: string | null = null;
let failPackFor: string | null = null;
let actor: { id: string; timezone: string };
for (const [module, exports] of [
  ["../src/lib/db", { db: db.$extends({ query: { pack: {
    async create({ args, query }) {
      if (failPackFor && args.data.studentId === failPackFor) throw new Error("Synthetic pack failure");
      return query(args);
    },
  }, invoice: {
    async update({ args, query }) {
      if (failInvoice && args.where.id === failInvoice) throw new Error("Synthetic invoice failure");
      return query(args);
    },
  } } }) }],
  ["../src/lib/auth/session", { requireUser: async () => actor }],
  ["../src/lib/i18n/server", { getT: async () => ({ t: (key: string) => key, lang: "ru" }) }],
  ["next/cache", { revalidatePath() {} }],
  ["next/navigation", { redirect(to: string) { throw new Error(to); } }],
] as const) {
  load.cache[load.resolve(module)] = { exports } as NodeModule;
}

const billing = load("../src/lib/billing/actions") as typeof import("../src/lib/billing/actions");
const { renewInviteAction } = load("../src/lib/auth/actions") as typeof import("../src/lib/auth/actions");
const schedule = load("../src/lib/teacher/actions") as typeof import("../src/lib/teacher/actions");
const { financeData } = load("../src/lib/billing/finance") as typeof import("../src/lib/billing/finance");
const { deliverPending } = load("../src/lib/notify") as typeof import("../src/lib/notify");
const { currentPaymentReminder } = load("../src/lib/billing/reminders") as typeof import("../src/lib/billing/reminders");
const { packRenewalOffers } = load("../src/lib/billing/pack-renewals") as typeof import("../src/lib/billing/pack-renewals");
const { weekReport } = load("../src/lib/billing/weekly") as typeof import("../src/lib/billing/weekly");
const { billPostpaid, createInvoice, deductPacks } = load("../src/lib/billing/engine") as typeof import("../src/lib/billing/engine");

async function checkInvitedStudents() {
  const marker = randomUUID();
  const teacher = await db.user.create({
    data: { email: `${marker}-invite@example.test`, name: "Fixture teacher", role: "TEACHER", timezone: "UTC", teacherProfile: { create: {} } },
  });
  const foreignTeacher = await db.user.create({
    data: { email: `${marker}-other@example.test`, name: "Other fixture teacher", role: "TEACHER", timezone: "UTC", teacherProfile: { create: {} } },
  });
  actor = teacher;
  const regular = { teacherId: teacher.id, price: 1800, billRule: "after_15" } as const;
  const invited = await db.student.create({ data: { ...regular, name: "Invited learner" } });
  const archived = await db.student.create({ data: { ...regular, name: "Archived learner", status: "ARCHIVED" } });
  const unsent = await db.student.create({ data: { ...regular, name: "Card without an invitation" } });
  const expiresAt = new Date(Date.now() - 864e5);
  const invite = await db.invite.create({ data: { teacherId: teacher.id, studentId: invited.id, channel: "LINK", token: randomUUID(), expiresAt } });
  await db.invite.create({ data: { teacherId: teacher.id, studentId: archived.id, channel: "LINK", token: randomUUID(), expiresAt } });
  await db.invite.create({ data: { teacherId: foreignTeacher.id, studentId: unsent.id, channel: "LINK", token: randomUUID(), expiresAt } });
  const group = await db.group.create({ data: { teacherId: teacher.id, title: "Fixture group" } });
  const startsAt = new Date(Date.now() - 3 * 3600e3);
  const common = { teacherId: teacher.id, startsAt, status: "DONE", price: 1800 } as const;
  const lesson = await db.lessonInstance.create({ data: { ...common, studentId: invited.id, groupId: group.id } });
  await db.lessonInstance.create({ data: { ...common, studentId: invited.id, startsAt: new Date(Date.now() + 864e5), status: "PLANNED" } });
  await db.lessonInstance.create({ data: { ...common, studentId: invited.id, isTrial: true, price: 0 } });
  await db.lessonInstance.createMany({ data: [archived, unsent].map((student) => ({ ...common, studentId: student.id })) });
  const read = () => financeData(teacher.id, "UTC", "all", undefined, true);
  let report = await read();
  assert.equal(report.received, 0);
  assert.equal(report.waiting, 1800);
  assert.deepEqual(report.reviewLessons.map((row) => row.id), [lesson.id]);
  assert.equal(report.reviewLessons[0].group?.title, group.title);
  assert.deepEqual(report.perStudent.map((row) => row.s.id), [invited.id]);
  assert.equal((await weekReport(teacher.id, "UTC")).waiting, 1800);
  await billPostpaid(new Date());
  assert.equal(await db.invoice.count({ where: { studentId: invited.id } }), 0);

  actor = foreignTeacher;
  assert.equal((await billing.confirmLessonPaid(lesson.id)).ok, false);
  assert.equal((await billing.payLater(lesson.id)).ok, false);
  actor = teacher;
  assert.equal((await billing.payLater(lesson.id, false, null)).ok, true);
  report = await read();
  assert.deepEqual(report.later.map((row) => row.id), [lesson.id]);
  assert.equal(report.received, 0);
  assert.equal((await billing.payLater(lesson.id, true, null)).ok, true);
  assert.equal((await billing.confirmLessonPaid(lesson.id, undefined, null)).ok, true);
  assert.equal((await billing.confirmLessonPaid(lesson.id)).ok, true);
  let paid = await db.invoice.findFirstOrThrow({ where: { studentId: invited.id, status: "PAID" } });
  report = await read();
  assert.equal(report.waiting, 0);
  assert.equal(report.received, 1800);
  assert.equal((await billing.undoPaid(paid.id)).ok, true);
  assert.deepEqual((await read()).reviewLessons.map((row) => row.id), [lesson.id]);
  assert.equal((await billing.confirmLessonPaid(lesson.id)).ok, true);
  paid = await db.invoice.findFirstOrThrow({ where: { studentId: invited.id, status: "PAID" } });

  assert.deepEqual(await schedule.deleteInvite(invited.id), { ok: false, error: "inviteT.keepHistory" });
  assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: paid.id } })).status, "PAID");
  assert.equal(await db.lessonInstance.count({ where: { id: lesson.id, studentId: invited.id } }), 1);
  assert.equal(await db.invite.count({ where: { id: invite.id } }), 1);
  assert.equal((await renewInviteAction(invited.id)).ok, true);
  const replacement = await db.invite.findFirstOrThrow({ where: { studentId: invited.id, teacherId: teacher.id } });
  assert.notEqual(replacement.id, invite.id);
  assert.equal((await read()).received, 1800);

  const empty = await db.student.create({ data: { ...regular, name: "Empty invitation" } });
  await db.invite.create({ data: { teacherId: teacher.id, studentId: empty.id, channel: "LINK", token: randomUUID(), expiresAt } });
  assert.equal((await schedule.deleteInvite(empty.id)).ok, true);
  assert.equal(await db.student.count({ where: { id: empty.id } }), 0);

  const learner = await db.user.create({ data: { email: `${marker}-joined@example.test`, name: "Joined learner", role: "STUDENT" } });
  await db.$transaction([
    db.student.update({ where: { id: invited.id }, data: { status: "ACTIVE", userId: learner.id } }),
    db.invite.update({ where: { id: replacement.id }, data: { usedAt: new Date() } }),
  ]);
  assert.equal((await read()).received, 1800);
  assert.equal((await db.invoice.findFirstOrThrow({ where: { studentId: invited.id, status: "PAID" } })).id, paid.id);
  assert.equal(await db.invoice.count({ where: { studentId: invited.id, status: "PAID" } }), 1);
  assert.equal(await db.invoice.count({ where: { studentId: invited.id, status: "CANCELLED" } }), 1);

  const packStudent = await db.student.create({ data: { ...regular, name: "Invited pack learner", payType: "PACK" } });
  await db.invite.create({ data: { teacherId: teacher.id, studentId: packStudent.id, channel: "LINK", token: randomUUID(), expiresAt } });
  const pack = await db.pack.create({ data: { studentId: packStudent.id, lessonsTotal: 4, lessonsLeft: 0, price: 7200 } });
  assert.equal((await packRenewalOffers(db, teacher.id)).find((offer) => offer.student.id === packStudent.id)?.packId, pack.id);
  assert.equal((await billing.renewFinishedPack(packStudent.id, pack.id, 4, 7200, "paid", (await billing.readRenewal(packStudent.id, pack.id))!)).ok, true);
  assert.equal((await read()).received, 9000);
  const gift = await db.student.create({ data: { ...regular, name: "Gift", status: "ACTIVE", payType: "PACK" } });
  const free = await db.pack.create({ data: { studentId: gift.id, lessonsTotal: 4, lessonsLeft: 0, price: 0 } });
  await db.pack.update({ where: { id: free.id }, data: { startsAt: new Date(Date.now() - 3 * 86400000) } });
  const held = await db.lessonInstance.create({ data: { ...common, studentId: gift.id, startsAt: new Date(Date.now() - 2 * 86400000) } });
  const before = await db.lessonInstance.create({ data: { ...common, studentId: gift.id, startsAt: new Date(Date.now() - 5 * 86400000) } });
  const giftDraft = (await billing.readRenewal(gift.id, free.id))!;
  assert.deepEqual(giftDraft.selected, [held.id]);
  assert.equal((await billing.renewFinishedPack(gift.id, free.id, 4, 0, "invoice", giftDraft)).ok, false);
  assert.ok((await billing.renewFinishedPack(gift.id, free.id, 4, 0, "gift", giftDraft)).ok);
  assert.equal(await db.invoice.count({ where: { studentId: gift.id } }), 0);
  await deductPacks();
  assert.equal((await db.lessonInstance.findUniqueOrThrow({ where: { id: before.id } })).deductedAt, null);
  assert.equal(await db.pack.count({ where: { studentId: gift.id, lessonsLeft: 3 } }), 1);
  assert.ok((await schedule.packReturn(held.id)).ok);
  assert.equal(await db.pack.count({ where: { studentId: gift.id, lessonsLeft: 4 } }), 1);
}

async function checkRenewalReader() {
  const { renewalPeriod, coverageEntry } = load("../src/lib/billing/renewal-details") as typeof import("../src/lib/billing/renewal-details");
  const teacher = await db.user.create({ data: {
    name: "Reader fixture", email: `${randomUUID()}@example.test`, role: "TEACHER", timezone: "UTC", teacherProfile: { create: {} },
  } });
  actor = teacher;
  const student = await db.student.create({ data: { teacherId: teacher.id, name: "Reader", payType: "PACK", status: "ACTIVE" } });
  const old = await db.pack.create({ data: {
    studentId: student.id, lessonsTotal: 4, lessonsLeft: 0, price: 8000, startsAt: new Date(Date.now() - 7 * 86400000),
  } });
  const lesson = (days: number) => db.lessonInstance.create({ data: {
    studentId: student.id, teacherId: teacher.id, status: "DONE", price: 2000, startsAt: new Date(Date.now() - days * 86400000),
  } });
  const excluded = await lesson(2);
  const included = await lesson(1);
  const period = renewalPeriod({
    previousId: old.id, previous: [], completed: false, message: "", options: [],
    included: [{ id: included.id, ...coverageEntry(included) }], excluded: [{ id: excluded.id, ...coverageEntry(excluded) }],
  });
  const invoice = await db.invoice.create({ data: { studentId: student.id, kind: "pack", amount: 8000, packLessons: 4, period } });
  assert.equal((await billing.updateInvoice(invoice.id, { amount: 100 })).ok, false);
  assert.ok((await billing.markPaid(invoice.id)).ok);
  await deductPacks();
  await deductPacks();
  const pack = await db.pack.findUniqueOrThrow({ where: { invoiceId: invoice.id } });
  assert.equal(pack.lessonsLeft, 3);
  assert.equal((await db.lessonInstance.findUniqueOrThrow({ where: { id: excluded.id } })).deductedAt, null);
  assert.ok((await db.lessonInstance.findUniqueOrThrow({ where: { id: included.id } })).deductedAt);
  assert.ok((await schedule.packReturn(included.id)).ok);
  assert.equal((await db.pack.findUniqueOrThrow({ where: { id: pack.id } })).lessonsLeft, 4);
  await db.invoice.update({ where: { id: invoice.id }, data: { status: "SENT" } });
  assert.equal((await billing.markPaid(invoice.id)).ok, false);
  assert.equal((await billing.cancelInvoice(invoice.id)).ok, false);
}

async function checkPackSelection() {
  const marker = randomUUID();
  const teacher = await db.user.create({ data: {
    name: "Pack teacher", email: `${marker}-packs@example.test`, role: "TEACHER", timezone: "UTC", teacherProfile: { create: {} },
  } });
  const learner = await db.user.create({ data: { name: "Pack learner", email: `${marker}-learner@example.test`, role: "STUDENT", timezone: "UTC" } });
  const student = await db.student.create({ data: {
    teacherId: teacher.id, userId: learner.id, name: "Learner", status: "ACTIVE", payType: "PACK",
    packPrices: [{ n: 8, price: 15600, main: true }, { n: 10, price: 19000 }, { n: 4, price: 8500 }], price: 2200,
  } });
  const day = (n: number) => new Date(Date.now() - n * 86400000);
  const old = await db.pack.create({ data: { studentId: student.id, lessonsTotal: 4, lessonsLeft: 0, startsAt: day(20), price: 8000 } });
  const common = { teacherId: teacher.id, studentId: student.id, status: "DONE", price: 2200 } as const;
  for (const n of [16, 12, 10, 5]) {
    await db.lessonInstance.create({ data: { ...common, startsAt: day(n), deductedAt: day(n) } });
  }
  const first = await db.lessonInstance.create({ data: { ...common, startsAt: day(3) } });
  const second = await db.lessonInstance.create({ data: { ...common, startsAt: day(2), status: "MISSED" } });
  await db.lessonInstance.createMany({ data: [
    { ...common, startsAt: day(1), isTrial: true }, { ...common, startsAt: day(1), billedAt: day(1) },
    { ...common, startsAt: day(1), status: "CANCELLED" }, { ...common, startsAt: day(1), charged: false },
    { ...common, startsAt: day(1), payLaterAt: day(1) },
  ] });
  const loadDraft = () => billing.readRenewal(student.id, old.id);
  const open = () => db.invoice.findFirstOrThrow({ where: { studentId: student.id, kind: "pack", status: "SENT" } });
  assert.equal(await loadDraft(), null); // different teacher
  actor = teacher;
  let draft = (await loadDraft())!;
  assert.equal(draft.previous.length, 4);
  const { previousPackSummary } = load("../src/lib/billing/pack-renewals") as typeof import("../src/lib/billing/pack-renewals");
  assert.deepEqual(draft.previousPack, { total: 4, since: old.startsAt.toISOString(), purchased: false });
  assert.deepEqual(await previousPackSummary(db, student.id, old.id), draft.previousPack);
  assert.equal(await previousPackSummary(db, student.id, "missing"), null);
  const other = await db.student.create({ data: { teacherId: teacher.id, name: "Other learner" } });
  assert.equal(await previousPackSummary(db, other.id, old.id), null);
  assert.deepEqual(draft.selected, [first.id, second.id]);
  assert.deepEqual([draft.lessons, draft.amount], [4, 8000]);
  assert.deepEqual(draft.options.map(o => o.n), [4, 8, 10]);
  assert.equal(await db.invoice.count({ where: { studentId: student.id } }), 0);
  const request = (selected: string[]) => billing.renewFinishedPack(student.id, old.id, 4, 8000, "invoice", {
    revision: draft.revision, selected, message: "Synthetic preview",
  });
  assert.equal((await request([old.id])).ok, false);
  assert.equal((await request([first.id, first.id])).ok, false);
  await db.lessonInstance.update({ where: { id: first.id }, data: { status: "CANCELLED" } });
  assert.equal((await request([first.id])).ok, false);
  await db.lessonInstance.update({ where: { id: first.id }, data: { status: "DONE" } });
  assert.equal((await request([])).ok, true);
  const cancelled = await open();
  assert.equal((await billing.cancelInvoice(cancelled.id)).ok, true);
  assert.equal(await db.lessonInstance.count({ where: { studentId: student.id, noBill: true } }), 0);
  assert.equal((await request([])).ok, false);
  draft = (await loadDraft())!;
  const sent = await Promise.all([request([first.id]), request([first.id])]);
  assert.equal(sent.filter(r => r.ok).length, 1);
  const original = await open();
  const addedLater = await db.lessonInstance.create({ data: { ...common, startsAt: day(1) } });
  const edit = (await billing.readRenewal(student.id, old.id, original.id))!;
  assert.deepEqual(edit.selected, [first.id]);
  assert.equal(edit.message, "Synthetic preview");
  assert.ok(edit.reviewChanges);
  assert.ok(edit.choices.some(l => l.id === addedLater.id));
  assert.ok((await billing.renewFinishedPack(student.id, old.id, 8, 15600, "invoice", {
    ...edit, replace: original.id, message: "Approved preview",
  })).ok);
  const bill = await open();
  assert.notEqual(bill.id, original.id);
  assert.equal((await billing.markPaid(original.id)).ok, false);
  assert.equal((await billing.updateInvoice(bill.id, { amount: 1 })).ok, false);
  assert.equal((await schedule.addPack(student.id, 8, 15600)).ok, false);
  actor = learner;
  assert.ok((await billing.reportLessonPayment(bill.id)).ok);
  assert.ok((await billing.reportLessonPayment(bill.id)).ok);
  assert.equal(await db.pack.count({ where: { studentId: student.id } }), 1);
  assert.equal(await db.notification.count({ where: { dedupe: `payment-report:${bill.id}` } }), 1);
  actor = teacher;
  assert.equal(await billing.readRenewal(student.id, old.id, bill.id), null);
  await db.lessonInstance.update({ where: { id: first.id }, data: { status: "CANCELLED" } });
  assert.equal((await billing.markPaid(bill.id)).ok, false);
  assert.equal((await db.invoice.findUniqueOrThrow({ where: { id: bill.id } })).status, "PROOF_SENT");
  await db.lessonInstance.update({ where: { id: first.id }, data: { status: "DONE" } });
  assert.ok((await billing.markPaid(bill.id)).ok);
  assert.ok((await billing.markPaid(bill.id)).ok);
  await deductPacks();
  await deductPacks();
  const created = await db.pack.findUniqueOrThrow({ where: { invoiceId: bill.id } });
  assert.deepEqual([created.price, created.lessonsTotal, created.lessonsLeft], [15600, 8, 7]);
  const paid = await db.invoice.findUniqueOrThrow({ where: { id: bill.id } });
  assert.deepEqual(await previousPackSummary(db, student.id, created.id),
    { total: 8, since: paid.paidAt!.toISOString(), purchased: true });
  assert.ok((await db.lessonInstance.findUniqueOrThrow({ where: { id: first.id } })).deductedAt);
  const skipped = await db.lessonInstance.findUniqueOrThrow({ where: { id: second.id } });
  assert.deepEqual([skipped.deductedAt, skipped.status, skipped.charged, skipped.price], [null, "MISSED", true, 2200]);
  assert.ok((await schedule.packReturn(first.id)).ok);
  assert.ok((await schedule.packReturn(first.id)).ok);
  assert.equal((await db.pack.findUniqueOrThrow({ where: { id: created.id } })).lessonsLeft, 8);
  assert.equal((await db.pack.findUniqueOrThrow({ where: { id: old.id } })).lessonsLeft, 0);
}

async function checkPackCorrection(race: boolean) {
  const { isoDay, addDaysIso } = load("../src/lib/time") as typeof import("../src/lib/time");
  const { renewalTerms, renewalAmount, renewalCount } = load("../src/lib/billing/renewal-details") as typeof import("../src/lib/billing/renewal-details");
  for (const raw of ["18 000,00 ₽", "18 000", "18000.00", "18000"]) assert.equal(renewalAmount(raw), 18000);
  for (const raw of ["10000000", "-1000", "1 00", "1.25", "0", "1e5", "2,000"]) assert.equal(renewalAmount(raw), 0);
  for (const raw of ["1000", "1.5", "-8", "101"]) assert.equal(renewalCount(raw), 0);
  assert.equal(renewalCount("8"), 8);
  const { packHistory } = load("../src/lib/billing/pack-history") as typeof import("../src/lib/billing/pack-history");
  const teacher = await db.user.create({ data: {
    name: "Correction", email: `${randomUUID()}@example.test`, role: "TEACHER", timezone: "Pacific/Kiritimati", teacherProfile: { create: {} },
  } });
  const learner = await db.user.create({ data: { name: "Learner", email: `${randomUUID()}@example.test`, role: "STUDENT" } });
  const { id: studentId } = await db.student.create({ data: {
    teacherId: teacher.id, userId: learner.id, name: "Learner", status: "ACTIVE", payType: "PACK", packPrices: [{ n: 8, price: 18000 }],
  } });
  const day = (n: number) => new Date(Date.now() - n * 86400000);
  const old = await db.pack.create({ data: { studentId, price: 8000, lessonsLeft: 0, lessonsTotal: 4, startsAt: day(20) } });
  const lesson = (n: number, status: "DONE" | "MISSED" = "DONE") => db.lessonInstance.create({ data: {
    studentId, teacherId: teacher.id, status, startsAt: day(n), deductedAt: n >= 6 ? day(n) : null,
  } });
  for (const n of [16, 12, 9, 6]) await lesson(n);
  const first = await lesson(5);
  const skipped = await lesson(4);
  const foreign = actor;
  actor = teacher;
  const draft = (await billing.readRenewal(studentId, old.id))!;
  assert.ok((await billing.renewFinishedPack(studentId, old.id, 4, 8000, "invoice", { ...draft, selected: [first.id] })).ok);
  const bill = await db.invoice.findFirstOrThrow({ where: { studentId, status: "SENT" } });
  const read = () => billing.readRenewal(studentId, old.id, bill.id, true);
  const before = (await read())!;
  const second = await lesson(3, "MISSED");
  const third = await lesson(2);
  const unchecked = await lesson(1);
  const paymentDay = addDaysIso(before.today.slice(0, 7) + "-01", -1);
  const changes = { ...before, replace: bill.id, paymentDay, selected: [first.id, second.id, third.id] };
  const submit = (data = changes) => billing.renewFinishedPack(studentId, old.id, 8, 18000, "correct", data);
  assert.equal((await submit()).ok, false); // stale lessons
  const sent = (await read())!;
  changes.revision = sent.revision;
  if (race) {
    const results = await Promise.all([submit(), billing.markPaid(bill.id)]);
    assert.equal(results.filter(r => r.ok).length, 1);
    assert.equal(await db.invoice.count({ where: { studentId, status: "PAID" } }), 1);
    assert.equal(await db.pack.count({ where: { studentId } }), 2);
    assert.equal(await db.notification.count({ where: { userId: learner.id, kind: "paid" } }), 1);
    return;
  }
  actor = learner;
  assert.ok((await billing.reportLessonPayment(bill.id)).ok);
  actor = teacher;
  assert.equal((await submit()).ok, false); // proof was added
  const proof = await db.invoice.findUniqueOrThrow({ where: { id: bill.id } });
  const current = (await read())!;
  assert.deepEqual(current.selected, [...changes.selected, unchecked.id]);
  assert.deepEqual([current.amount, current.lessons, current.options[0].price], [8000, 4, 18000]);
  changes.revision = current.revision;
  actor = foreign;
  assert.equal(await read(), null);
  assert.equal((await submit()).ok, false);
  actor = teacher;
  for (const invalid of ["", "2026-02-29", addDaysIso(current.today, 1), "2026-00-01", "1970-01-00"]) {
    assert.equal((await submit({ ...changes, paymentDay: invalid })).ok, false);
  }
  for (const selected of [[first.id, first.id], [old.id]]) assert.equal((await submit({ ...changes, selected })).ok, false);
  assert.equal((await billing.renewFinishedPack(studentId, old.id, 2, 1, "correct", changes)).ok, false);
  failPackFor = studentId;
  try { await assert.rejects(submit(), /Synthetic pack failure/); } finally { failPackFor = null; }
  assert.deepEqual(await db.invoice.findMany({ where: { studentId } }), [proof]);
  assert.equal(await db.notification.count({ where: { dedupe: `payment-report:${bill.id}`, doneAt: null } }), 1);
  const start = Date.now();
  assert.equal((await Promise.all([submit(), submit()])).filter(r => r.ok).length, 1);
  assert.equal((await billing.markPaid(bill.id)).ok, false);
  assert.equal(await read(), null);
  await deductPacks();
  await deductPacks();
  const paid = await db.invoice.findFirstOrThrow({ where: { studentId, status: "PAID" } });
  const pack = await db.pack.findUniqueOrThrow({ where: { invoiceId: paid.id } });
  assert.equal(await db.invoice.count({ where: { studentId } }), 2);
  assert.deepEqual(await db.invoice.findUniqueOrThrow({ where: { id: bill.id } }), { ...proof, status: "CANCELLED" });
  assert.equal(renewalTerms(paid)?.correctedFrom, bill.id);
  assert.equal(isoDay(paid.paidAt!, teacher.timezone), paymentDay);
  assert.ok(+paid.closedAt! >= start && +paid.closedAt! === +pack.startsAt);
  assert.deepEqual([paid.amount, paid.packLessons, pack.price, pack.lessonsTotal, pack.lessonsLeft], [18000, 8, 18000, 8, 5]);
  const all = await db.lessonInstance.findMany({ where: { studentId } });
  assert.equal(all.filter(l => l.deductedAt && +l.deductedAt === +pack.startsAt).length, 3);
  assert.equal(all.filter(l => [skipped.id, unchecked.id].includes(l.id) && l.noBill && !l.deductedAt).length, 2);
  assert.deepEqual(packHistory([pack, old], all, [paid]).map(h => h.used.length), [3, 4]);
  const last = await financeData(teacher.id, teacher.timezone, "month", paymentDay.slice(0, 7));
  const now = await financeData(teacher.id, teacher.timezone, "month");
  assert.deepEqual([last.received, now.received, now.waiting], [18000, 0, 0]);
  assert.equal(await db.notification.count({ where: { userId: learner.id, kind: "paid" } }), 1);
  assert.equal(await db.notification.count({ where: { userId: learner.id, dedupe: { startsWith: "pack-renewal-invoice:" } } }), 1);
  for (const dedupe of [`payment-report:${bill.id}`, `pack-renewal-invoice:${bill.id}:8000`]) {
    assert.ok((await db.notification.findUniqueOrThrow({ where: { dedupe } })).doneAt);
  }
  // An accepted renewal may be adjusted in place. Never replace the pack, source proof or usage.
  const readPaid = () => billing.readPaidPack(paid.id);
  const state = (await readPaid())!;
  const adjust = (n: number, date = state.day) => billing.adjustPaidPack(paid.id, state.revision, n, date);
  assert.deepEqual([state.day, state.left, state.total, state.locked], [paymentDay, 5, 8, false]);
  actor = foreign;
  assert.equal(await readPaid(), null);
  assert.equal((await adjust(4)).ok, false);
  actor = teacher;
  assert.equal(await billing.readPaidPack(bill.id), null);
  for (const n of [0, 2, 4.5, 101]) assert.equal((await adjust(n)).ok, false);
  for (const date of ["", "2026-02-29", addDaysIso(state.today, 1)]) assert.equal((await adjust(4, date)).ok, false);
  assert.ok((await adjust(8)).ok);
  assert.equal((await readPaid())!.edits.length, 0);
  failInvoice = paid.id;
  try { await assert.rejects(adjust(4), /Synthetic invoice failure/); } finally { failInvoice = null; }
  assert.deepEqual(await db.pack.findUniqueOrThrow({ where: { id: pack.id } }), pack);
  assert.deepEqual(await db.invoice.findUniqueOrThrow({ where: { id: paid.id } }), paid);
  assert.equal((await Promise.all([adjust(4), adjust(4)])).filter(r => r.ok).length, 1);
  assert.equal((await adjust(6)).ok, false);
  const reduced = (await readPaid())!;
  assert.deepEqual([reduced.total, reduced.left, reduced.edits.length], [4, 1, 1]);
  assert.ok((await billing.adjustPaidPack(paid.id, reduced.revision, 8, state.today)).ok);
  const corrected = await db.invoice.findUniqueOrThrow({ where: { id: paid.id } });
  assert.equal(isoDay(corrected.paidAt!, teacher.timezone), state.today);
  assert.deepEqual(renewalTerms(corrected), renewalTerms(paid));
  assert.deepEqual({ ...corrected, period: paid.period, paidAt: paid.paidAt }, paid);
  assert.deepEqual(await db.pack.findUniqueOrThrow({ where: { id: pack.id } }), pack);
  assert.equal((await readPaid())!.edits.length, 2);
  assert.equal(await db.invoice.count({ where: { studentId } }), 2);
  assert.equal(await db.notification.count({ where: { userId: learner.id, kind: "paid" } }), 1);
  assert.equal((await financeData(teacher.id, teacher.timezone, "month", paymentDay.slice(0, 7))).received, 0);
  assert.equal((await financeData(teacher.id, teacher.timezone, "month")).received, 18000);
  await deductPacks();
  assert.deepEqual(packHistory([pack, old], await db.lessonInstance.findMany({ where: { studentId } }), [corrected])
    .map(h => h.used.map(l => l.id)), packHistory([pack, old], all, [paid]).map(h => h.used.map(l => l.id)));
  assert.equal((await billing.undoPaid(paid.id)).ok, false);
  assert.ok((await schedule.packReturn(second.id)).ok);
  assert.ok((await schedule.packReturn(second.id)).ok);
  assert.equal((await db.pack.findUniqueOrThrow({ where: { id: pack.id } })).lessonsLeft, 6);
  assert.equal((await db.pack.findUniqueOrThrow({ where: { id: old.id } })).lessonsLeft, 0);
}

async function checkOrdinaryPaidPack() {
  const { isRenewal } = load("../src/lib/billing/renewal-details") as typeof import("../src/lib/billing/renewal-details");
  const { addDaysIso } = load("../src/lib/time") as typeof import("../src/lib/time");
  const teacherId = actor.id;
  const { id: studentId } = await db.student.create({ data: { teacherId, name: "Ordinary", payType: "PACK", status: "ACTIVE" } });
  const paidAt = new Date(Date.now() - 3 * 86400000);
  const { id } = await db.invoice.create({ data: {
    studentId, kind: "pack", amount: 8000, status: "PAID", packLessons: 4, paidAt, closedAt: new Date(),
    proofFile: "synthetic-proof", receiptFile: "synthetic-receipt", proofAt: paidAt, autoAccepted: true,
  } });
  const read = () => billing.readPaidPack(id);
  assert.equal(await read(), null);
  const pack = await db.pack.create({ data: {
    studentId, lessonsTotal: 4, lessonsLeft: 1, price: 8000, startsAt: paidAt, invoiceId: id,
  } });
  const bill = () => db.invoice.findUniqueOrThrow({ where: { id } });
  const source = await bill();
  for (const period of ["unknown", "pack-period-v1:{", "pack-edits-v1:{}"]) {
    await db.invoice.update({ where: { id }, data: { period } });
    assert.equal(await read(), null);
  }
  await db.invoice.update({ where: { id }, data: { period: null } });
  const priced = (await read())!;
  assert.equal((await billing.adjustPaidPack(id, priced.revision, 4, priced.day, 0)).ok, false);
  assert.equal((await billing.adjustPaidPack(id, priced.revision, 8, priced.day, 16000)).ok, true);
  const grown = (await read())!;
  assert.deepEqual([grown.total, grown.left, grown.amount], [8, 5, 16000]);
  assert.equal((await db.pack.findUniqueOrThrow({ where: { id: pack.id } })).price, 16000);
  assert.equal((await bill()).amount, 16000);
  assert.equal(grown.edits.at(-1)?.after.amount, 16000);
  assert.ok((await billing.adjustPaidPack(id, grown.revision, 4, priced.day, 8000)).ok);
  const current = (await read())!;
  assert.deepEqual([current.total, current.left, current.amount], [4, 1, 8000]);
  const pending = await db.lessonInstance.create({ data: {
    teacherId, studentId, startsAt: new Date(Date.now() - 86400000), status: "DONE", price: 2000,
  } });
  const [resize] = await Promise.all([billing.adjustPaidPack(id, current.revision, 8, current.day), deductPacks()]);
  await deductPacks();
  const after = (await read())!;
  assert.ok((await db.lessonInstance.findUniqueOrThrow({ where: { id: pending.id } })).deductedAt);
  assert.deepEqual([after.total, after.left], resize.ok ? [8, 4] : [4, 0]);
  assert.equal((await billing.adjustPaidPack(id, current.revision, 7, current.day)).ok, false);
  if (!resize.ok) assert.ok((await billing.adjustPaidPack(id, after.revision, 8, current.day)).ok);
  const updated = await bill();
  assert.equal(isRenewal(updated), false);
  assert.match(updated.period!, /^pack-edits-v1:/);
  assert.deepEqual({ ...updated, title: null, packLessons: 4, period: null }, source);
  await db.student.update({ where: { id: studentId }, data: { status: "ARCHIVED" } });
  const archived = (await read())!;
  assert.equal(archived.lockReason, "archived");
  assert.equal((await billing.adjustPaidPack(id, archived.revision, 9, archived.day)).ok, false);
  assert.ok((await billing.adjustPaidPack(id, archived.revision, 8, addDaysIso(archived.day, -1))).ok);
  await db.student.update({ where: { id: studentId }, data: { status: "ACTIVE" } });
  const bigger = (await read())!;
  assert.ok((await billing.adjustPaidPack(id, bigger.revision, 4, current.day)).ok);
  const empty = (await read())!;
  assert.equal(empty.left, 0);
  const offer = await db.invoice.create({ data: { studentId, kind: "pack", amount: 8000, status: "SENT", packLessons: 4 } });
  assert.equal((await billing.adjustPaidPack(id, empty.revision, 8, empty.day)).ok, false);
  const locked = (await read())!;
  assert.ok(locked.locked);
  assert.equal((await billing.adjustPaidPack(id, locked.revision, 8, locked.day)).ok, false);
  await db.invoice.update({ where: { id: offer.id }, data: { status: "CANCELLED" } });
  await db.pack.create({ data: { studentId, lessonsTotal: 4, lessonsLeft: 0, price: 8000 } });
  const older = (await read())!;
  assert.ok(older.locked);
  assert.equal((await billing.adjustPaidPack(id, older.revision, 8, older.day)).ok, false);
  assert.ok((await billing.adjustPaidPack(id, older.revision, 4, addDaysIso(older.day, -1))).ok);
  assert.equal((await db.pack.findUniqueOrThrow({ where: { id: pack.id } })).lessonsLeft, 0);
}

async function checkReconciliation() {
  const marker = randomUUID();
  const teacher = await db.user.create({ data: {
    role: "TEACHER", name: "Reconciliation", email: marker + "@example.test", timezone: "UTC", teacherProfile: { create: {} },
  } });
  actor = teacher;
  const teacherId = actor.id;
  const day = new Date(Date.now() - 3 * 864e5);
  const learner = (name: string, pack = false) => db.student.create({ data: {
    name, teacherId, status: "ACTIVE", price: 2500, payType: pack ? "PACK" : "POSTPAID", billRule: "manual",
  } });
  const add = (studentId: string, price: number | null, i = 0) => db.lessonInstance.create({ data: {
    studentId, teacherId, status: "DONE", price, startsAt: new Date(day.getTime() + i * 3600000),
  } });
  const read = () => financeData(teacherId, "UTC", "all", undefined, true);
  const change = (id: string, payType: "PACK" | "POSTPAID") => schedule.savePayment(id, {
    payType, price: 3000, packPrices: [], billRule: "manual", remindEveryDays: null, payerOn: false, payerName: "", payerContact: "",
  });
  const a = await learner("Deferred");
  const b = await learner("Billed");
  const c = await learner("Pack", true);
  const d = await learner("Multiple");
  await add(a.id, 30000);
  await add(b.id, 8400);
  assert.ok((await billing.billNow(b.id)).ok);
  assert.ok((await billing.requestPackPayment(c.id, 4, 8000)).ok);
  for (const n of [1, 2]) assert.ok((await billing.payLater((await add(d.id, 2300, n)).id)).ok);
  const first = await read();
  assert.equal(first.waiting, 51000);
  assert.deepEqual(first.waitingBy.map(x => x.sum), [30000, 8400, 8000, 4600]);
  assert.equal(first.waitingBy[3].items.length, 2);
  assert.equal(first.perStudent.find(x => x.s.id === c.id)?.packDue, 8000);
  assert.equal(first.perStudent.find(x => x.s.id === c.id)?.debt, 0);
  assert.equal((await weekReport(teacherId, "UTC")).waiting, first.waiting);
  const normal = await add(d.id, 1200, 3);
  assert.ok((await billing.billNow(d.id)).ok);
  const bill = await db.invoice.findFirstOrThrow({ where: { studentId: d.id } });
  assert.deepEqual(bill.lessonIds, [normal.id]);
  assert.equal(bill.amount, 1200);
  const user = await db.user.create({ data: { role: "STUDENT", name: "Learner", email: marker + "-d@example.test" } });
  await db.student.update({ where: { id: d.id }, data: { userId: user.id } });
  actor = user;
  assert.ok((await billing.reportLessonPayment(bill.id)).ok);
  actor = teacher;
  assert.ok((await schedule.archiveStudent(d.id, true)).ok);
  const archived = await read();
  assert.equal(archived.waiting, 52200);
  assert.equal((await weekReport(teacherId, "UTC")).waiting, archived.waiting);
  assert.equal(archived.check.toCheck.length, 1);
  assert.equal(archived.laterSum, 4600);
  assert.equal((await billing.payLater(archived.later[0].id, true, null)).ok, false);
  assert.ok((await billing.confirmLessonPaid(archived.later[0].id, undefined, null)).ok);
  assert.equal((await read()).waiting, 49900);
  const e = await learner("Transition");
  const previous = await add(e.id, null);
  const before = await read();
  assert.ok((await change(e.id, "PACK")).ok);
  assert.equal((await read()).waiting, before.waiting);
  assert.equal((await read()).later.find(x => x.id === previous.id)?.amount, 2500);
  const operation = randomUUID();
  const paidDay = day.toISOString().slice(0, 10);
  const record = () => schedule.addPack(e.id, 4, 8001, paidDay, operation, null);
  failPackFor = e.id;
  await assert.rejects(record(), /Synthetic pack failure/);
  failPackFor = null;
  assert.equal(await db.invoice.count({ where: { studentId: e.id } }), 0);
  assert.ok((await Promise.all([record(), record()])).every(r => r.ok));
  assert.equal((await schedule.addPack(e.id, 8, 16000, paidDay, operation, null)).ok, false);
  assert.equal((await schedule.addPack(e.id, 4, 8001, paidDay, randomUUID(), null)).ok, false);
  const pack = await db.pack.findFirstOrThrow({ where: { studentId: e.id } });
  assert.equal(await db.pack.count({ where: { studentId: e.id } }), 1);
  assert.ok(pack.invoiceId);
  assert.equal((await billing.readPaidPack(pack.invoiceId))?.day, paidDay);
  assert.equal((await read()).received, before.received + 8001);
  for (let n = 1; n <= 4; n++) await add(e.id, 3000, n);
  await deductPacks();
  await deductPacks();
  const covered = await read();
  assert.equal(covered.perStudent.find(x => x.s.id === e.id)?.earned, 8001 + 2500);
  assert.equal(covered.waiting, before.waiting);
  assert.equal((await db.pack.findUniqueOrThrow({ where: { id: pack.id } })).lessonsLeft, 0);
  assert.equal((await db.lessonInstance.findUniqueOrThrow({ where: { id: previous.id } })).deductedAt, null);
  assert.ok((await billing.confirmLessonPaid(previous.id, undefined, null)).ok);
  const payment = await db.invoice.findFirstOrThrow({ where: { studentId: e.id, kind: "lessons" } });
  assert.ok((await billing.undoLessonPaid(previous.id, payment.id)).ok);
  const cancelled = await db.invoice.findUniqueOrThrow({ where: { id: payment.id } });
  assert.equal(cancelled.status, "CANCELLED");
  assert.deepEqual(cancelled.paidAt, payment.paidAt);
  assert.equal((await read()).waiting, before.waiting);
  assert.ok((await change(e.id, "POSTPAID")).ok);
  const fresh = await add(e.id, 3000, 6);
  assert.ok((await billing.billNow(e.id)).ok);
  assert.deepEqual((await db.invoice.findFirstOrThrow({ where: { studentId: e.id, status: "SENT" } })).lessonIds, [fresh.id]);
  assert.ok((await billing.confirmLessonPaid(previous.id, undefined, null)).ok);
  const old = await db.invoice.findFirstOrThrow({ where: { studentId: e.id, kind: "lessons", status: "PAID" } });
  assert.equal((await billing.undoLessonPaid(previous.id, payment.id)).ok, false);
  await db.invoice.update({ where: { id: old.id }, data: { paidAt: day, closedAt: day } });
  assert.equal((await billing.undoLessonPaid(previous.id, old.id)).ok, false);
  assert.equal((await billing.undoPaid(old.id)).ok, false);
  const { oneScheduledSlot } = load("../src/lib/teacher/data") as typeof import("../src/lib/teacher/data");
  const rows = ["MISSED", "DONE"].map(status => ({ status, slotId: marker }));
  for (const order of [rows, rows.slice().reverse()]) assert.deepEqual(oneScheduledSlot(order), [rows[1]]);
  const { renewalAmount } = load("../src/lib/billing/renewal-details") as typeof import("../src/lib/billing/renewal-details");
  assert.equal(renewalAmount("18 000,00 ₽"), 18000);
  assert.equal(renewalAmount("18 000,51 ₽"), 0);
  const unknown = await learner("No previous rate");
  await db.student.update({ where: { id: unknown.id }, data: { price: null } });
  const unpriced = await add(unknown.id, null);
  assert.ok((await change(unknown.id, "PACK")).ok);
  assert.equal((await read()).later.find(x => x.id === unpriced.id)?.missingPrice, true);
  assert.equal((await billing.confirmLessonPaid(unpriced.id, undefined, null)).ok, false);
  assert.ok((await billing.confirmLessonPaid(unpriced.id, 1800, null)).ok);
  assert.equal((await db.lessonInstance.findUniqueOrThrow({ where: { id: unpriced.id } })).price, 1800);

  const unchanged = await learner("Still postpaid");
  await db.student.update({ where: { id: unchanged.id }, data: { price: null } });
  const uncertain = await add(unchanged.id, null);
  assert.ok((await change(unchanged.id, "POSTPAID")).ok);
  assert.equal((await billing.payLater(uncertain.id, true, null)).ok, false);
  assert.equal((await billing.billNow(unchanged.id)).ok, false);
  assert.equal((await read()).later.find(x => x.id === uncertain.id)?.missingPrice, true);
  assert.ok((await schedule.setLessonPrice(uncertain.id, 1200)).ok);
  assert.ok((await billing.payLater(uncertain.id, true, null)).ok);
  assert.ok((await billing.billNow(unchanged.id)).ok);
  assert.equal((await db.invoice.findFirstOrThrow({ where: { studentId: unchanged.id } })).amount, 1200);

  const gift = await learner("No receipt", true);
  const giftKey = randomUUID();
  for (let i = 0; i < 2; i++) assert.ok((await schedule.addPack(gift.id, 4, 0, undefined, giftKey, null, true)).ok);
  assert.equal(await db.invoice.count({ where: { studentId: gift.id } }), 0);
  assert.equal(await db.pack.count({ where: { studentId: gift.id } }), 1);
  assert.equal((await billing.requestPackPayment(gift.id, 4, 8000, null)).ok, false);

  const queued = await learner("Billed fallback");
  const frozen = await add(queued.id, null);
  await add(queued.id, 0, 1);
  assert.ok((await billing.billNow(queued.id)).ok);
  const sent = await db.invoice.findFirstOrThrow({ where: { studentId: queued.id } });
  assert.deepEqual(sent.lessonIds, [frozen.id]);
  assert.ok((await change(queued.id, "PACK")).ok);
  assert.equal((await billing.resendInvoice(sent.id)).ok, false);
  assert.ok((await billing.cancelInvoice(sent.id)).ok);
  assert.equal((await read()).later.find(r => r.id === frozen.id)?.amount, 2500);
  const key = randomUUID();
  assert.ok((await schedule.addPack(queued.id, 4, 8000, paidDay, key, null)).ok);
  const active = await db.pack.findFirstOrThrow({ where: { studentId: queued.id } });
  assert.equal((await schedule.packDeduct(queued.id, active.id, paidDay, { lessonId: frozen.id })).ok, false);
  assert.equal((await billing.requestPackPayment(queued.id, 4, 8000, null)).ok, false);

  const monthly = await learner("Monthly");
  await db.student.update({ where: { id: monthly.id }, data: { price: null, billRule: "every_4_weeks" } });
  const priced = await add(monthly.id, 1200, -720);
  const absent = await add(monthly.id, null, -719);
  await billPostpaid(new Date());
  assert.deepEqual((await db.invoice.findFirstOrThrow({ where: { studentId: monthly.id } })).lessonIds, [priced.id]);
  assert.equal((await read()).unbilled.find(x => x.id === absent.id)?.missingPrice, true);
  console.log("Reconciliation, deferred debt, archive, actual pack price, idempotency and undo passed");
}

async function main() {
  const marker = randomUUID();
  const teacher = await db.user.create({ data: { email: `${marker}-teacher@example.test`, name: "Fixture teacher", role: "TEACHER", timezone: "UTC", teacherProfile: { create: {} } } });
  const learner = await db.user.create({ data: { email: `${marker}-student@example.test`, name: "Fixture student", role: "STUDENT", timezone: "UTC" } });
  const student = await db.student.create({ data: { userId: learner.id, teacherId: teacher.id, name: "Fixture student", status: "ACTIVE", payType: "POSTPAID", price: 2500 } });
  const now = new Date();
  const minutes = (n: number) => new Date(+now + n * 60_000);
  const add = (n: number, status: "DONE" | "PLANNED" = "DONE") => db.lessonInstance.create({
    data: { teacherId: teacher.id, studentId: student.id, startsAt: minutes(n), durationMin: 30, status, charged: status === "DONE", price: 2500 },
  });
  const lesson = (id: string) => db.lessonInstance.findUniqueOrThrow({ where: { id } });
  const invoice = (id: string) => db.invoice.findUniqueOrThrow({ where: { id } });
  const lessonBill = async (id: string) => db.invoice.create({ data: { studentId: student.id, kind: "lessons", lessonIds: [id], amount: 2500 } });
  actor = teacher;
  const earlier = await add(-700), selected = await add(-500), later = await add(-300), planned = await add(100, "PLANNED");
  const reminder = await lessonBill(selected.id);
  const key = `lesson-invoice:${reminder.id}:0:2500`;
  const review = await financeData(teacher.id, "UTC", "all", undefined, true);
  assert.equal(review.reviewLessons.find((row) => row.id === selected.id)?.invoiceId, reminder.id);
  assert.equal(review.waiting, 7500);
  assert.equal(await currentPaymentReminder(key, learner.id), true);
  actor = learner;
  assert.equal((await billing.reportLessonPayment(reminder.id)).ok, true);
  assert.equal((await billing.reportLessonPayment(reminder.id)).ok, true);
  assert.equal(await db.notification.count({ where: { userId: teacher.id, dedupe: `payment-report:${reminder.id}` } }), 1);
  assert.equal((await invoice(reminder.id)).status, "PROOF_SENT");
  assert.equal((await invoice(reminder.id)).paidAt, null);
  assert.equal((await lesson(selected.id)).status, "DONE");
  assert.equal(await currentPaymentReminder(key, learner.id), false);
  actor = teacher;
  assert.equal((await billing.payLater(selected.id, false, reminder.id)).ok, false);
  assert.equal((await billing.confirmLessonPaid(selected.id, undefined, reminder.id)).ok, false);
  assert.equal((await invoice(reminder.id)).status, "PROOF_SENT");
  assert.equal((await lesson(selected.id)).payLaterAt, null);
  assert.equal((await billing.markPaid(reminder.id)).ok, true);
  assert.equal((await billing.markPaid(reminder.id)).ok, true);
  assert.equal(await db.notification.count({ where: { dedupe: `payment-report:${reminder.id}`, doneAt: { not: null } } }), 1);
  assert.equal(await db.notification.count({ where: { userId: learner.id, kind: "paid" } }), 0);

  const queued = await db.notification.create({
    data: { userId: learner.id, kind: "invoice", title: "Fixture reminder", dedupe: key },
  });
  const delivery = await db.delivery.create({
    data: { userId: learner.id, channel: "email", text: "Fixture reminder", to: learner.email, notificationId: queued.id },
  });
  await deliverPending();
  assert.equal((await db.delivery.findUniqueOrThrow({ where: { id: delivery.id } })).status, "cancelled");

  const expense = await lessonBill(later.id);
  const expenseKey = `lesson-invoice:${expense.id}:0:2500`;
  assert.equal(await currentPaymentReminder(expenseKey, learner.id), true);
  assert.equal((await billing.payLater(later.id)).ok, true);
  assert.equal((await invoice(expense.id)).status, "CANCELLED");
  assert.equal(await currentPaymentReminder(expenseKey, learner.id), false);
  assert.equal((await financeData(teacher.id, "UTC", "all")).laterSum, 2500);
  assert.equal(await createInvoice(student, { kind: "lessons", amount: 2500, title: "Deferred", lessonIds: [later.id], automatic: true }), null);

  assert.equal((await schedule.setLessonPrice(selected.id, 3000)).ok, true);
  assert.equal((await lesson(later.id)).price, 2500);
  assert.equal((await db.student.findUniqueOrThrow({ where: { id: student.id } })).price, 2500);
  assert.equal((await schedule.setLessonPrice(selected.id, 3500, true)).ok, true);
  assert.deepEqual(await Promise.all([earlier, selected, later, planned].map(async (item) => (await lesson(item.id)).price)), [2500, 3500, 3500, 3500]);
  assert.equal((await db.student.findUniqueOrThrow({ where: { id: student.id } })).price, 3500);
  assert.equal((await invoice(reminder.id)).amount, 2500);
  assert.equal((await financeData(teacher.id, "UTC", "all")).laterSum, 3500);

  const batch = await Promise.all(Array.from({ length: 11 }, (_, i) => add(-2000 - i * 65)));
  const bill = await db.invoice.create({ data: { studentId: student.id, kind: "lessons", amount: 27500, lessonIds: batch.map((item) => item.id) } });
  await db.lessonInstance.updateMany({ where: { id: { in: bill.lessonIds } }, data: { billedAt: now } });
  assert.equal((await billing.updateInvoice(bill.id, { lessons: batch.map(({ id }) => ({ id, price: 950000 })) })).ok, false);
  assert.equal((await invoice(bill.id)).amount, 27500);
  assert.equal(await db.lessonInstance.count({ where: { id: { in: bill.lessonIds }, price: 2500 } }), 11);

  assert.equal((await schedule.setLessonStatus(earlier.id, "CANCELLED")).ok, true);
  assert.equal((await financeData(teacher.id, "UTC", "all")).cancelled, 1);
  assert.equal((await schedule.setLessonStatus(earlier.id, "DONE")).ok, true);
  assert.equal((await financeData(teacher.id, "UTC", "all")).cancelled, 0);
  const movedAt = minutes(240);
  const [day, time] = movedAt.toISOString().split("T");
  assert.equal((await schedule.moveLesson(planned.id, day, time.slice(0, 5))).ok, true);
  assert.equal((await financeData(teacher.id, "UTC", "all")).moved, 1);
  assert.equal((await schedule.moveLesson(planned.id, day, time.slice(0, 5), true)).ok, true);
  assert.equal((await financeData(teacher.id, "UTC", "all")).moved, 0);

  const soon = await add(-80), paidEarly = await add(-45), deferredEarly = await add(-40);
  await db.lessonInstance.updateMany({
    where: { id: { in: [soon.id, paidEarly.id, deferredEarly.id] } },
    data: { finishedAt: minutes(-11) },
  });
  await db.student.update({ where: { id: student.id }, data: { billRule: "after_15" } });
  assert.equal((await billing.confirmLessonPaid(paidEarly.id)).ok, true);
  assert.equal((await billing.payLater(deferredEarly.id)).ok, true);
  const reminderFor = (id: string) => db.invoice.findFirst({ where: { lessonIds: { has: id }, status: "SENT" } });
  await billPostpaid(now);
  assert.equal(await reminderFor(soon.id), null);
  await billPostpaid(minutes(4));
  const due = await reminderFor(soon.id);
  assert.ok(due);
  assert.equal(await db.notification.count({ where: { userId: learner.id, dedupe: { startsWith: `lesson-invoice:${due.id}:` } } }), 1);
  assert.equal(await reminderFor(paidEarly.id), null);
  assert.equal(await reminderFor(deferredEarly.id), null);
  assert.deepEqual(due.lessonIds, [soon.id]);
  assert.equal((await billing.undoLessonPaid(paidEarly.id)).ok, true);
  assert.equal((await billing.undoLessonPaid(paidEarly.id)).ok, true);
  assert.equal((await lesson(paidEarly.id)).billedAt, null);
  assert.equal((await lesson(paidEarly.id)).noBill, true);

  await db.student.update({ where: { id: student.id }, data: { payType: "PACK" } });
  assert.equal((await billing.confirmLessonPaid(later.id)).ok, false);
  assert.equal((await billing.payLater(later.id)).ok, false);

  const priorPack = await db.pack.create({ data: { studentId: student.id, lessonsTotal: 4, lessonsLeft: 0, price: 14000 } });
  const heldLessonIds = [earlier.id, later.id, soon.id, ...batch.map((item) => item.id)];
  await db.lessonInstance.updateMany({ where: { id: { in: heldLessonIds } }, data: { charged: false } });
  assert.equal((await billing.renewFinishedPack(student.id, priorPack.id, 4, 14000, "invoice", (await billing.readRenewal(student.id, priorPack.id))!)).ok, true);
  const renewal = await db.invoice.findFirstOrThrow({ where: { studentId: student.id, kind: "pack", status: "SENT" } });
  const renewalKey = `pack-renewal-invoice:${renewal.id}:14000`;
  assert.equal(await db.notification.count({ where: { userId: learner.id, dedupe: renewalKey } }), 1);
  assert.equal(await currentPaymentReminder(renewalKey, teacher.id), false);
  assert.equal(await currentPaymentReminder(renewalKey, learner.id), true);
  assert.equal((await billing.markPaid(renewal.id)).ok, true);
  assert.equal(await currentPaymentReminder(renewalKey, learner.id), false);
  assert.equal((await billing.undoAuto(renewal.id)).ok, false);
  assert.equal((await billing.undoPaid(renewal.id)).ok, false);
  assert.equal((await invoice(renewal.id)).status, "PAID");
  await checkInvitedStudents();
  await checkRenewalReader();
  await checkPackSelection();
  await checkPackCorrection(false);
  await checkPackCorrection(true);
  await checkOrdinaryPaidPack();
  await checkReconciliation();
  console.log("Manual payments, invited students, reminder guards, price scope, rollback and statistics passed");
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
