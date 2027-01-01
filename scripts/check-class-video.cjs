// #632 only. Chromium exercises the real UI, route and room SSE. No media is fetched.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
function mockPlayer() {
  window.YT = {
    Player: class {
      constructor(node, config) {
        this.events = config.events;
        this.position = 0;
        this.state = -1;
        this.commands = [];
        this.node = node;
        window.clipPlayer = this;
        setTimeout(() => this.events.onReady({ target: this }), 10);
      }
      mute() {
        this.muted = true;
      }
      unMute() {
        this.muted = false;
      }
      getDuration() {
        return 1000;
      }
      getPlayerState() {
        return this.state;
      }
      getCurrentTime() {
        return this.position + (this.state === 1 ? (Date.now() - this.at) / 1000 : 0);
      }
      signal(data) {
        this.state = data;
        this.events.onStateChange({ data });
      }
      cueVideoById(c) {
        this.commands.push(c);
        this.position = c.startSeconds;
        this.signal(5);
      }
      loadVideoById(c) {
        this.commands.push(c);
        if (window.blockNext) {
          window.blockNext = false;
          this.events.onAutoplayBlocked();
          return;
        }
        this.position = c.startSeconds;
        this.at = Date.now();
        this.signal(1);
      }
      pauseVideo() {
        this.position = this.getCurrentTime();
        this.signal(2);
      }
      destroy() {
        this.node.remove();
      }
    },
  };
}
module.exports = async ({ teacher, student, lessonId, taskId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(new URL(process.env.DATABASE_URL).pathname, "/agent_test");
  const db = new PrismaClient();
  try {
    const { templateId, studentId, teacherId } = await db.lessonInstance.findUniqueOrThrow({
      where: { id: lessonId },
    });
    await db.materialAccess.create({ data: { templateId, studentId, source: "pin" } });
    const options = { src: "https://youtu.be/0123456789A", clipStart: 500, clipEnd: 560 };
    await db.task.update({ where: { id: taskId }, data: { type: "video", options } });
    const card = await db.task.create({
      data: { type: "video", title: "Timeline", templateId, section: "lesson", options },
    });
    await db.lessonInstance.update({ where: { id: lessonId }, data: { status: "PLANNED", startsAt: new Date() } });
    const url = "/class/" + lessonId + "?tab=lesson&err=0";
    const endpoint = "/api/class/" + lessonId + "/video";
    const pages = [teacher, student];
    const button = (p, name) => p.getByRole("button", { name, exact: true }).first();
    const click = (p, name) => button(p, name).click({ timeout: 7500 });
    const wait = (p, fn) => p.waitForFunction(fn, undefined, { timeout: 8000 });
    const ready = (p) => wait(p, () => window.clipPlayer?.state === 5 && window.clipPlayer.position === 500);
    const started = (p) => wait(p, () => window.clipPlayer.state === 1 && window.clipPlayer.getCurrentTime() >= 500);
    const together = teacher.getByRole("checkbox", { name: "Совместный просмотр" });
    await Promise.all(
      pages.map(async (p) => {
        await p.addInitScript(mockPlayer);
        await p.goto(url);
        await ready(p);
      }),
    );
    assert.equal(await together.isChecked(), false);
    await click(student, "Воспроизвести отрывок");
    await started(student);
    assert.equal(await teacher.evaluate(() => window.clipPlayer.state), 5);
    // Browser's own replay resets to zero. The bounded player must reapply start/end.
    await student.evaluate(() => {
      const v = window.clipPlayer;
      v.signal(0);
      v.position = 0;
      v.at = Date.now();
      v.signal(1);
    });
    await started(student);
    await student.evaluate(() => {
      window.clipPlayer.position = 560;
    });
    await ready(student);
    await click(student, "Воспроизвести отрывок");
    await started(student);
    await student.reload();
    await ready(student);
    assert.equal(await together.isDisabled(), false);
    await together.click({ timeout: 8000 });
    await student.getByText("Управляет преподаватель").waitFor({ timeout: 8000 });
    await student.evaluate(() => (window.blockNext = true));
    await click(teacher, "Воспроизвести отрывок");
    await started(teacher);
    await click(student, "Нажмите для воспроизведения");
    await started(student);
    await click(student, "Выключить звук");
    assert.equal(await student.evaluate(() => window.clipPlayer.muted), true);
    assert.equal(await teacher.evaluate(() => !!window.clipPlayer.muted), false);
    await click(teacher, "Пауза");
    await wait(student, () => window.clipPlayer.state === 5);
    const range = teacher.locator("[data-youtube-clip] input[type=range]");
    await range.focus();
    await range.press("Home");
    await ready(teacher);
    await wait(teacher, () => !document.querySelector("[data-youtube-clip] input[type=range]").disabled);
    await range.press("ArrowRight");
    await wait(student, () => window.clipPlayer.position === 500.1);
    await click(teacher, "Воспроизвести");
    await started(student);
    await student.reload();
    await wait(student, () => window.clipPlayer?.state === 1 && window.clipPlayer.position >= 500.1);
    await student.evaluate(() => window.dispatchEvent(new Event("offline")));
    await click(student, "Выключить звук");
    assert.equal(await student.evaluate(() => window.clipPlayer.muted), true);
    assert.equal(await teacher.evaluate(() => !!window.clipPlayer.muted), false);
    await click(teacher, "Пауза");
    await student.evaluate(() => window.dispatchEvent(new Event("online")));
    await wait(student, () => window.clipPlayer.state === 5 && window.clipPlayer.position > 500);
    const positions = await Promise.all(pages.map((p) => p.evaluate(() => window.clipPlayer.position)));
    assert.ok(Math.abs(positions[0] - positions[1]) < 0.2);
    const body = { taskId: card.id, slot: JSON.stringify([templateId, 0, card.id, null, "0123456789A", 500, 560]) };
    const post = (page, data, url = endpoint) => page.request.post(url, { data });
    const response = await post(teacher, body);
    assert.equal(response.status(), 200);
    const { version } = await response.json();
    const change = { version, playback: { playing: true, position: 550 } };
    assert.equal((await post(student, { ...body, change })).status(), 403);
    assert.equal((await post(teacher, { ...body, change: { ...change, version: "" } })).status(), 409);
    assert.equal(
      (await post(teacher, { ...body, change: { version, playback: { position: 560, playing: true } } })).status(),
      422,
    );
    assert.equal((await post(teacher, { ...body, slot: body.slot.replace("560", "561"), change })).status(), 409);
    // Source version and visibility are checked on every authenticated read.
    await db.task.update({ where: { id: card.id }, data: { hidden: true } });
    assert.equal((await post(student, body)).status(), 404);
    await db.task.update({ where: { id: card.id }, data: { hidden: false, options: { ...options, clipEnd: 561 } } });
    assert.equal((await post(student, body)).status(), 409);
    await db.task.update({ where: { id: card.id }, data: { options } });
    const other = await db.lessonInstance.create({
      data: { templateId, studentId, teacherId, noBill: true, startsAt: new Date() },
    });
    const different = await post(student, body, "/api/class/" + other.id + "/video");
    assert.equal((await different.json()).playback, null);
    const unrelated = await db.lessonInstance.create({
      data: { templateId, teacherId, noBill: true, startsAt: new Date() },
    });
    assert.equal((await post(student, body, "/api/class/" + unrelated.id + "/video")).status(), 403);
    await together.click({ timeout: 8000 });
    await ready(student);
    await student.goto("/class/" + lessonId + "?tab=homework&err=0");
    await ready(student);
    await click(student, "Воспроизвести отрывок");
    await started(student);
    await student.evaluate(() => window.clipPlayer.signal(0));
    await ready(student);
    await click(student, "Воспроизвести отрывок");
    await started(student);
    for (const page of pages)
      assert.ok(
        await page.evaluate(() =>
          window.clipPlayer.commands.every(
            (c) =>
              c.videoId === "0123456789A" && c.startSeconds >= 500 && c.startSeconds < 560 && c.endSeconds === 560,
          ),
        ),
      );
  } finally {
    await db.$disconnect();
  }
};
module.exports.noEgress = true;
