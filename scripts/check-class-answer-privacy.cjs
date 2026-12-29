// #632 synthetic callback. Check the complete server payload, including non-rendered RSC props.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  try {
    const { templateId, studentId, teacherId, template } = await db.lessonInstance.findUniqueOrThrow({
      where: { id: lessonId }, include: { template: true },
    });
    const ids = [];
    const history = {};
    for (const shownToStudent of [false, true]) {
      const { id: taskId } = await db.task.create({ data: { templateId, title: "Reading " + ids.length,
        section: "lesson", type: "tf", order: ids.length, content: "Ice is cold — T", options: { checkMode: "instant" } } });
      ids.push(taskId);
      const at = new Date().toISOString();
      const row = await db.answer.create({ data: { taskId, studentId, lessonInstanceId: lessonId, status: "REVIEWED",
        shownToStudent, teacherReview: { ok: true, comment: shownToStudent ? "publicReview" : "privateReview" },
        payload: { ans: { 0: "T" }, corr: "privateCorrection", corrSent: "publicCorrection",
          rounds: [{ at, by: "teacher", p: { text: "privateRound" } }] },
      } });
      history[taskId] = [{ at, answer: { ...row, payload: { corr: "privateOldCorrection", corrSent: "publicOldCorrection" },
        teacherReview: { comment: shownToStudent ? "publicOldReview" : "privateOldReview" } } }];
    }
    await db.lessonInstance.update({ where: { id: lessonId }, data: {
      homework: { update: { extraTaskIds: ids } }, live: { homeworkWritingV1: { version: 1, exercises: {}, history } },
    } });
    const next = await db.lessonInstance.create({ data: { studentId, teacherId, templateId, startsAt: new Date(),
      status: "DONE", noBill: true } });
    const get = async (page, url) => {
      const response = await page.request.get(url);
      assert.equal(response.status(), 200);
      return response.text();
    };
    const check = async id => {
      const page = "/class/" + id + "?tab=lesson";
      const api = "/api/class/" + id + "/answers?templateId=" + templateId;
      const staff = await get(teacher, page);
      for (const token of ["privateCorrection", "privateReview", "privateRound", "publicReview"])
        assert.ok(staff.includes(token), "teacher " + token);
      assert.match(await get(teacher, api), /privateCorrection/);
      for (const body of [await get(student, page), await get(teacher, page + "&preview=student"), await get(student, api + "&scope=own")]) {
        assert.doesNotMatch(body, /private(?:Old)?(?:Correction|Review|Round)/);
        assert.match(body, /publicCorrection/);
      }
      const html = await get(student, page);
      assert.match(html, /publicReview/);
      if (id === lessonId) {
        assert.match(staff, /privateOldReview/);
        assert.match(html, /publicOldReview/);
        assert.match(html, /publicOldCorrection/);
      }
    };
    await check(lessonId);
    await check(next.id);
    const other = await db.lessonTemplate.create({ data: { unitId: template.unitId, title: "Other material" } });
    await db.lessonInstance.update({ where: { id: lessonId }, data: { templateId: other.id } });
    await check(next.id);
    assert.equal(await db.answer.count({ where: { lessonInstanceId: next.id } }), 0);
  } finally { await db.$disconnect(); }
};
