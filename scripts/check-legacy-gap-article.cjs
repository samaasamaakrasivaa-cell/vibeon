// Pinned #632 lab only. Replay the two old saved shapes, never write to a real class.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");

module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  assert.equal(process.env.AI_PROVIDER, "mock");
  const db = new PrismaClient();
  const { teacherId, studentId, templateId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const { userId } = await db.student.findUniqueOrThrow({ where: { id: studentId } });
  const pages = [teacher, student];
  for (const page of pages) {
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => true }));
    page.setDefaultTimeout(12000);
  }
  const val = { "0:0": ".", "0:2": "the" };
  const hist = { "0:0": [{ v: ".", ok: true }], "0:2": [{ v: "the", ok: true }] };
  const cases = [{ checked: true, val }, { checked: true, val, hist }];
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const act = (taskId, key, value, meta = {}) => student.request.post("/api/class/" + lessonId + "/act", {
    data: { taskId, type: "answer", key, value, ...meta },
  });
  const wait = async fn => {
    for (let i = 0; i < 100; i++) { if (await fn()) return; await student.waitForTimeout(100); }
    throw Error("Transition timed out");
  };
  for (const section of ["homework", "lesson"]) {
    const tasks = [];
    for (const [order, payload] of cases.entries()) {
      const { id } = await db.task.create({ data: { templateId, section, type: "gap", order: order + 1,
        title: "Old check " + order, content: "[—] [the]", options: {} } });
      const { id: row } = await db.answer.create({ data: { lessonInstanceId: lessonId, studentId, taskId: id,
        payload, status: "AUTO_CHECKED" } });
      tasks.push({ id, row, payload });
    }
    if (section === "homework") {
      await db.homework.update({ where: { lessonInstanceId: lessonId }, data: { taskIds: tasks.map(t => t.id) } });
      const plans = {};
      for (const [i, { id }] of tasks.entries()) {
        const slot = "hwp_legacy-" + i;
        const date = new Date().toISOString().slice(0, 10);
        await db.studySlot.create({ data: { id: slot, date, from: date, startMin: 500 + i * 20, durMin: 10,
          studentId, repeat: false, kind: "homework", remind: false, byTeacher: false } });
        plans[slot] = { studentId, version: 1, optIn: false, savedAt: Date.now() - 60000, creditedVersion: 1,
          target: { lessonId, taskId: id, batch: "legacy", version: JSON.stringify([[id, 0, 0]]) } };
      }
      const { notify } = await db.user.findUniqueOrThrow({ where: { id: userId } });
      await db.user.update({ where: { id: userId }, data: { notify: { ...notify, homeworkPlansV1: plans } } });
      for (const slot of Object.keys(plans)) {
        await student.goto("/student/return-homework?slot=" + slot + "&v=1");
        await student.getByText("Задание уже выполнено", { exact: true }).waitFor();
      }
      await db.lessonInstance.create({ data: { teacherId, studentId, status: "PLANNED", noBill: true,
        startsAt: new Date(Date.now() + 420000) } });
      const practice = await student.request.post("/api/practice", { data: { action: "discover", waiting: true } });
      assert.equal(practice.status(), 200);
      assert.equal((await practice.json()).card, undefined);
    }
    for (const { id, row, payload } of tasks) {
      const read = () => db.answer.findUniqueOrThrow({ where: { id: row }, select: { payload: true, status: true } });
      const url = "/class/" + lessonId + "?tab=" + section + "&err=0#task-" + id;
      const card = page => page.locator("#task-" + id);
      const verify = async page => {
        const c = card(page);
        await c.locator(".tk-bar .text-ok").waitFor();
        assert.match(await c.locator(".tk-bar").innerText(), /Всё верно/);
        assert.equal(await button(c, "Сбросить ошибки и попробовать снова").count(), 0);
        const inputs = c.locator("input.tk-gap");
        assert.equal(await inputs.first().inputValue(), ".");
        assert.equal(await inputs.nth(1).inputValue(), "the");
        assert.equal(await inputs.first().isEditable(), false);
        assert.equal(await c.locator("input.tk-gap.ok").count(), 2);
      };
      await Promise.all(pages.map(async page => { await page.goto(url); await verify(page); }));
      assert.equal((await act(id, "checked", true)).status(), 200);
      assert.equal((await act(id, "val", val)).status(), 200);
      assert.equal((await act(id, "checked", false)).status(), 409);
      assert.equal((await act(id, "val", {})).status(), 409);
      await Promise.all(pages.map(async page => { await page.reload(); await verify(page); }));
      assert.deepEqual(await read(), { payload, status: "AUTO_CHECKED" });
      if (section === "homework") {
        const again = await teacher.request.post("/api/class/" + lessonId + "/act", {
          data: { type: "hwAgain", taskId: id, generation: 0, value: payload },
        });
        assert.equal(again.status(), 200);
        const { live } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
        const archived = live.homeworkWritingV1.history[id][0].answer;
        assert.deepEqual(archived.payload, payload);
        assert.equal(archived.status, "AUTO_CHECKED");
        assert.equal((await act(id, "checked", true)).status(), 400);
        assert.equal((await act(id, "checked", true, { generation: 1, gapValues: val })).status(), 200);
        assert.deepEqual((await read()).payload.hist["0:0"], [{ v: ".", ok: false }]);
      } else {
        student.once("dialog", dialog => dialog.accept());
        await button(card(student), "Решить заново").click();
        await wait(async () => (await read()).payload.rounds?.length === 1);
        const inputs = card(student).locator("input.tk-gap");
        await inputs.nth(1).fill("the");
        await inputs.first().fill(".");
        await button(card(student), "Проверить").click();
        await wait(async () => (await read()).payload.checked);
        const current = (await read()).payload;
        assert.deepEqual(current.rounds[0].p, payload);
        assert.deepEqual(current.rounds[0].result, ["ok", "ok"]);
        assert.deepEqual(current.hist["0:0"], [{ v: ".", ok: false }]);
        await card(student).getByText(/Верно 1 из 2/).first().waitFor();
        await button(card(student), "Сбросить ошибки и попробовать снова").waitFor();
      }
    }
  }
  await db.$disconnect();
};
