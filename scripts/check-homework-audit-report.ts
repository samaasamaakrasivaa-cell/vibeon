import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { performance } from "node:perf_hooks";

const database = new URL(process.env.DATABASE_URL!);
assert.ok(["localhost", "127.0.0.1"].includes(database.hostname));
assert.equal(database.pathname, "/homework_audit_test");
assert.equal(process.env.BILLING_SCHEDULER, "off");
assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST && process.env.AI_PROVIDER === "mock");

const db = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
Object.assign(globalThis, { prisma: db });
let queries = 0;
db.$on("query", () => { queries++; });

const DAY = 86_400_000;
const now = Date.parse("2026-12-21T12:00:00Z");
const at = (daysAgo: number) => now - daysAgo * DAY;

async function main() {
  const { homeworkHistoryForReview, homeworkPendingReview, homeworkReportDetails } = await import("../src/lib/homework");
  const { homeworkReportOverview, homeworkReportSelection, homeworkReportStudents } = await import("../src/lib/homework-report-selection");
  const { homeworkDeadlineSummary } = await import("../src/lib/homework-report-summary");
  const { homeworkBatchKey, recordWordPracticeIssue } = await import("../src/lib/class/homework-batches");

  assert.equal(await db.user.count(), 0, "use a fresh disposable database");
  const owner = await db.user.create({ data: { email: "audit-teacher@example.invalid", name: "Synthetic teacher", role: "TEACHER", teacherProfile: { create: {} } } });
  const foreign = await db.user.create({ data: { email: "audit-foreign@example.invalid", name: "Synthetic control", role: "TEACHER", teacherProfile: { create: {} } } });
  const student = async (teacherId: string, name: string, status: "ACTIVE" | "ARCHIVED" = "ACTIVE") => {
    const user = await db.user.create({ data: {
      name, email: name.toLowerCase().replaceAll(" ", "-") + "@example.invalid", role: "STUDENT",
    } });
    return db.student.create({ data: { teacherId, name, status, userId: user.id } });
  };
  const [a, b, empty, outside, archived] = await Promise.all([
    student(owner.id, "A"), student(owner.id, "B"), student(owner.id, "No debt"),
    student(foreign.id, "Outside"), student(owner.id, "Archived", "ARCHIVED"),
  ]);
  const group = await db.group.create({ data: { teacherId: owner.id, title: "Synthetic group" } });
  const course = await db.course.create({ data: { teacherId: owner.id, title: "Synthetic" } });
  const unit = await db.unit.create({ data: { courseId: course.id, title: "Unit" } });
  const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Lesson" } });
  const task = await db.task.create({ data: { templateId: template.id, type: "translate",
    title: "Task", content: "Try → Answer\nTry again → Another", section: "homework" } });
  const essay = await db.task.create({ data: { templateId: template.id, type: "essay",
    title: "Writing", content: "Write.", section: "homework" } });
  const currentText = "SYNTHETIC_ANSWER_" + "work ".repeat(1100);
  const rows = [a, b].flatMap((recipient, index) => Array.from({ length: 366 }, (_, daysAgo) => {
    const id = `audit-${index}-${daysAgo}`;
    const issueAt = at(daysAgo);
    const stamp = new Date(issueAt).toISOString();
    const wordPractice = index === 0 && (daysAgo === 1 || daysAgo === 60)
      ? { issuedAt: stamp, kinds: ["new", "review"] } : undefined;
    const scope = { lessonId: id, teacherId: owner.id, studentId: recipient.id };
    const required = { id: task.id, generation: 0, priority: "required", format: "translate", tracked: true, planVersion: 0 };
    const base = { seriesId: stamp, version: 1, generation: 0, exerciseId: task.id, attempt: 1, cycle: 1 };
    const ledger = { ...scope, editions: [{ seriesId: stamp, version: 1, reason: "issued", observed: true,
      categoriesEnabled: true, issuedAt: issueAt, dueAt: issueAt + DAY / 2, exercises: [required] }],
      facts: [{ ...base, id: "1", action: "completed", at: issueAt + DAY / 4, skipped: 1 }] };
    return {
      id, teacherId: owner.id, studentId: recipient.id, templateId: template.id, groupId: group.id,
      slotId: "audit-slot-" + daysAgo, startsAt: new Date(at(daysAgo + 500)), status: "DONE" as const,
      live: { [homeworkBatchKey]: [{ id: stamp, issuedAt: stamp, taskIds: [task.id, essay.id], wordPractice }],
        homeworkObservationV1: ledger, privateFixture: "SYNTHETIC_NOTE".repeat(150) },
      words: wordPractice?.kinds ?? [],
    };
  }));
  await db.lessonInstance.createMany({ data: rows.map(({ words, ...lesson }) => lesson) });
  await db.homework.createMany({ data: rows.map(row => ({ lessonInstanceId: row.id, taskIds: [task.id, essay.id],
    wordTraining: row.words, teacherComment: "SYNTHETIC_COMMENT" })) });
  await db.answer.createMany({ data: rows.flatMap(row => [
    { lessonInstanceId: row.id, studentId: row.studentId, taskId: task.id, payload: { checked: true, val: { 0: "Answer" } }, status: "AUTO_CHECKED" as const },
    { lessonInstanceId: row.id, studentId: row.studentId, taskId: essay.id, payload: { text: currentText, hwDraft: true }, status: "DRAFT" as const },
  ]) });
  const boundary = async (id: string, studentId: string, teacherId: string, age: number | null) => {
    const issued = age === null ? null : new Date(at(age));
    const batches = issued ? recordWordPracticeIssue([], "review", issued, issued.toISOString().slice(0, 10), true) : [];
    await db.lessonInstance.create({ data: { id, teacherId, studentId, status: "DONE", startsAt: new Date(at(366)),
      live: { [homeworkBatchKey]: batches }, homework: { create: { taskIds: [], wordTraining: ["review"] } } } });
  };
  await boundary("audit-undated", a.id, owner.id, null);
  await boundary("audit-word-only", b.id, owner.id, 4);
  await boundary("audit-other", outside.id, foreign.id, 3);
  await boundary("audit-archived", archived.id, owner.id, 3);

  for (const [days, words] of [[7, 1], [14, 1], [28, 1], [90, 2]]) {
    const period = { from: at(days), to: now };
    const selected = await homeworkReportSelection(owner.id, [a.id], period);
    const overview = homeworkReportOverview(selected, period);
    assert.deepEqual(overview, { assignments: days, undated: 0, wordAssignments: words, undatedWords: 1 });
    assert.ok(selected.some(row => row.id === `audit-0-${days}`));
    assert.ok(!selected.some(row => row.id === "audit-0-0"));
    assert.ok(!JSON.stringify(selected).includes("SYNTHETIC"));
  }
  assert.deepEqual(await homeworkReportSelection(owner.id, [], { from: at(7), to: now }), []);
  assert.deepEqual(await homeworkReportSelection(owner.id, [outside.id, archived.id], { from: at(7), to: now }), []);
  assert.deepEqual(homeworkReportStudents([a, b, empty], outside.id), []);
  assert.equal(homeworkReportStudents([a, b, empty]).length, 3);
  const period = { from: at(7), to: now };
  const bOnly = await homeworkReportSelection(owner.id, [b.id], period);
  assert.equal(homeworkReportOverview(bOnly, period).wordAssignments, 1);
  assert.equal(homeworkReportOverview(bOnly, period).assignments, 7);
  const scoped = await homeworkReportDetails(owner.id, bOnly.filter(row => row.matchesPeriod).map(row => row.id), [b.id]);
  assert.ok(scoped.every(row => row.lesson.studentId === b.id));
  assert.ok(scoped.find(row => row.lesson.id === "audit-1-1")?.steps.some(step => step.phase === "completed" && step.skipped === 1));
  const deadlines = homeworkDeadlineSummary(owner.id, bOnly, period);
  assert.deepEqual([deadlines.timely, deadlines.started, deadlines.total], [7, 7, 7]);
  const { observedHomeworkReport } = await import("../src/lib/roadmap/homework-report-source");
  const roadmap = await observedHomeworkReport(owner.id, [a, b, empty], period, { studentId: b.id });
  assert.deepEqual([roadmap?.completion?.timely, roadmap?.completion?.started, roadmap?.completion?.total], [7, 7, 7]);

  const oldAssignment = rows.find(row => row.id === "audit-1-60")!;
  const batch = oldAssignment.live.homeworkBatchesV1[0].id;
  const topic = { id: "resolved-help", teacherId: owner.id, groupId: group.id, studentId: b.id,
    taskId: task.id, batch, generation: 0, reason: "help", resolved: true, resolvedAt: at(1),
    text: "SYNTHETIC_PRIVATE_HELP", context: { answer: currentText } };
  await db.lessonInstance.update({ where: { id: oldAssignment.id }, data: { live: {
    ...oldAssignment.live, homeworkWritingV1: { lessonDiscussionV1: [
      topic, { ...topic, id: "foreign-topic", teacherId: foreign.id },
      { ...topic, id: "old-topic", resolvedAt: at(20) },
      { ...topic, id: "previous-attempt", generation: 1 },
      { ...topic, id: "previous-series", batch: "other" },
    ] },
  } } });
  assert.ok(!scoped.some(row => row.lesson.id === oldAssignment.id));
  const { writePlans } = await import("../src/lib/study/plan-store");
  const planId = "hwp_audit";
  await db.$transaction(tx => writePlans(tx, b.userId!, { [planId]: {
    planId, studentId: b.id, optIn: false, version: 1, savedAt: at(3), start: at(2), end: at(1),
    firstActionAt: at(1), target: { lessonId: oldAssignment.id, batch, taskId: task.id, version: JSON.stringify([[task.id, 0, 0]]) },
  } }));
  const { confirmedHomeworkActivity } = await import("../src/lib/roadmap/homework-report-source");
  const activity = () => confirmedHomeworkActivity(owner.id, [a, b, empty], period, { studentId: b.id });
  const result = await activity();
  assert.equal(result.counts.discussionsResolved, 1);
  assert.equal(result.counts.actionsInPlan, 1);
  await homeworkReportDetails(owner.id, scoped.map(row => row.lesson.id), [b.id]);
  assert.deepEqual(await activity(), result);
  const wrongStudent = await confirmedHomeworkActivity(owner.id, [a, b], period, { studentId: a.id });
  assert.equal(wrongStudent.counts.discussionsResolved, null);
  const wrongFormat = await confirmedHomeworkActivity(owner.id, [a, b], period, { studentId: b.id, format: "essay" });
  assert.equal(wrongFormat.counts.discussionsResolved, null);
  assert.equal(wrongFormat.counts.actionsInPlan, null);
  console.log("D5: the same confirmed discussion and plan action on a previous series with and without exercise details");


  await db.answer.update({ where: { lessonInstanceId_taskId_studentId: {
    lessonInstanceId: "audit-0-365", taskId: essay.id, studentId: a.id,
  } }, data: { status: "NEEDS_REVIEW", payload: { text: currentText } } });
  assert.ok((await homeworkPendingReview(owner.id)).some(row => row.lesson.id === "audit-0-365"));
  console.log("H09 H10 H12–H14: scoped periods, old lesson, checked skip, draft, queue, group isolation, legacy and words-only");

  async function measure<T extends unknown[]>(load: () => Promise<T>) {
    const times = [];
    let sample: T = [] as unknown as T;
    let count = 0;
    for (let i = 0; i < 8; i++) {
      const start = performance.now();
      queries = 0;
      sample = await load();
      if (i >= 2) times.push(performance.now() - start);
      count = queries;
    }
    times.sort((left, right) => left - right);
    return { queries: count, records: sample.length, approxBytes: Buffer.byteLength(JSON.stringify(sample)),
      medianMs: Math.round((times[2] + times[3]) / 2), minMs: Math.round(times[0]), maxMs: Math.round(times.at(-1)!) };
  }
  for (const [label, ids, days] of [["one 7d", [a.id], 7], ["all 90d", [a.id, b.id, empty.id], 90]] as const) {
    const before = await measure(() => homeworkHistoryForReview(owner.id));
    const after = await measure(() => homeworkReportSelection(owner.id, [...ids], { from: at(days), to: now }));
    assert.equal(after.queries, 1);
    assert.ok(after.approxBytes < before.approxBytes);
    console.log("H11 report metadata query", label, { before, after });
  }
}
main().finally(() => db.$disconnect());
