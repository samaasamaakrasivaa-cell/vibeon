// Synthetic ledger fixture only. No receipt, real payment or notification.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");

module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(process.env.LAB_IMAGE, "1");
  assert.equal(process.env.LAB_SLOT, "run");
  assert.match(process.env.DATABASE_URL, /^postgresql:\/\/fixture:[0-9a-f]{64}@127\.0\.0\.1:5432\/agent_test$/);
  const { PrismaClient } = createRequire("/app/package.json")("@prisma/client");
  const db = new PrismaClient();
  try {
    assert.equal(await db.user.count(), 2);
    assert.equal(await db.student.count(), 1);
    const lesson = await db.lessonInstance.findUniqueOrThrow({
      where: { id: lessonId, teacherId: "synthetic-teacher", student: { userId: "synthetic-learner" } },
    });
    const studentId = lesson.studentId;
    const invoice = await db.$transaction(async tx => {
      await tx.student.update({ where: { id: studentId }, data: { price: 100 } });
      await tx.lessonInstance.update({ where: { id: lessonId }, data: { noBill: false } });
      const charge = await tx.invoice.create({ data: { studentId, lessonIds: [lessonId], amount: 100 } });
      const pack = await tx.invoice.create({ data: { studentId, amount: 400, kind: "pack",
        lessonIds: [], status: "PAID", paidAt: new Date(), packLessons: 4 } });
      await tx.pack.create({ data: { studentId, lessonsTotal: 4, lessonsLeft: 4, price: 400, invoiceId: pack.id } });
      return charge;
    });
    assert.equal((await teacher.goto("/teacher/finance")).status(), 200);
    assert.equal(new URL(teacher.url()).pathname, "/teacher/finance");
    assert.equal((await student.goto("/student")).status(), 200);
    await db.invoice.update({ where: { id: invoice.id, studentId, status: "SENT" }, data: { status: "CANCELLED" } });
    assert.equal(await db.invoice.count({ where: { studentId, status: "CANCELLED" } }), 1);
    assert.equal(await db.pack.count({ where: { studentId, lessonsLeft: 4 } }), 1);
    assert.equal(await db.delivery.count(), 0);
    assert.equal(await db.teacherPayment.count(), 0);
  } finally {
    await db.$disconnect();
  }
};
module.exports.noEgress = true;
