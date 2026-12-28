// #665 · scripts/agent-lab/run.py run --sha <commit> --scenario scripts/check-calendar-access-lab.cjs
const assert = require("node:assert/strict");

module.exports = async ({ teacher, student, lessonId, db: injected }) => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/agent_test");
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  const db = injected ?? new (require("node:module").createRequire("/app/package.json")("@prisma/client").PrismaClient)();
  try {
    const snapshot = () => db.lessonInstance.findUniqueOrThrow({
      where: { id: lessonId },
      select: {
        teacherId: true, studentId: true, templateId: true, template: { select: { unitId: true } },
        note: true, studentNote: true, homework: { select: { taskIds: true, status: true } },
        answers: { orderBy: { id: "asc" }, select: { id: true, taskId: true, payload: true } },
      },
    });
    const before = await snapshot();
    const { teacherId, studentId, template } = before;
    const title = "Calendar Neptune 665";
    const future = await db.lessonTemplate.create({ data: { unitId: template.unitId, title } });
    // Pick a separate week, including when the test runs across a Sunday boundary.
    const startsAt = new Date(Date.now() + 14 * 86400000);
    startsAt.setUTCHours(13, 0, 0, 0);
    const day = startsAt.toISOString().slice(0, 10);
    const slot = await db.lessonInstance.create({
      data: { teacherId, studentId, startsAt, templateId: future.id, status: "PLANNED" },
    });
    const other = await db.student.create({ data: { teacherId, name: "Other fixture" } });
    await db.materialAccess.create({ data: { studentId: other.id, templateId: future.id, source: "manual" } });

    async function check(granted) {
      await teacher.goto("/teacher/students/" + studentId + "?tab=study&w=" + day);
      assert.equal(await teacher.locator("button.lesson .nm").first().innerText(), title);
      const response = await student.goto("/student/schedule?w=" + day);
      assert.equal(response.status(), 200);
      // Check that the appointment stays visible and the response itself is safe.
      assert.equal(await student.locator("button.lesson .nm").first().innerText(), granted ? title : "Урок");
      assert.equal((await response.text()).includes(title), granted);
      assert.equal((await student.request.get("/class/" + slot.id)).status(), granted ? 200 : 404);
    }

    await check(false);
    await teacher.goto("/class/" + lessonId);
    await teacher.locator("header button").filter({ hasText: "Другой урок" }).click();
    const dialog = teacher.locator("dialog[open]").last();
    await dialog.getByText("Открыть доступ", { exact: true }).click();
    await dialog.getByText(title, { exact: true }).click();
    await dialog.getByRole("button", { name: /Открыть доступ · 1/ }).click();
    await dialog.getByRole("status").waitFor();
    await check(true);
    const after = await snapshot();
    // Switching away from a live lesson can record elapsed time for a viewed
    // card. Only new empty tracking rows are permitted, all old rows must match.
    const original = new Set(before.answers.map(row => row.id));
    for (const row of after.answers) if (!original.has(row.id)) assert.deepEqual(row.payload, {});
    assert.deepEqual({ ...after, answers: after.answers.filter(row => original.has(row.id)) }, before);
    console.log("PASS calendar recipient isolation, teacher view, explicit grant and existing lesson data");
  } finally {
    if (!injected) await db.$disconnect();
  }
};
