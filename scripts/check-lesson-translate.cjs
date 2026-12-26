// #632 isolated browser pair. Add only LESSON_TRANSLATE_V2=1 to the mock app runtime.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert(["0", "1"].includes(process.env.LESSON_TRANSLATE_V2));
  const db = new PrismaClient();
  const { templateId, studentId, teacherId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const old = await db.word.create({ data: { studentId, word: "cat", translation: "кот", level: 3 } });
  const boundary = "word ".repeat(99) + "test.";
  assert.equal(boundary.length, 500);
  const sentence = "We can book a table.";
  const longer = "While looking for the best way to learn a new language, remember to practise a little every single day.";
  const cases = [
    ["We'll put the meeting off until Friday.", "Перенесём встречу на пятницу."],
    ["I put the meeting off because two people could not attend today", "Я перенёс встречу, потому что двое не смогли сегодня прийти."],
    ["The smell put me off.", "Запах меня оттолкнул."],
  ];
  const task = await db.task.create({ data: { templateId, type: "text", title: "Reading",
    content: sentence + " The cat can sleep. " + longer + " " + cases.map(c => c[0]).join(" ") + ". " + boundary, options: { teacherKey: "Hidden clue" } } });
  const path = "/class/" + lessonId + "?tab=lesson#task-" + task.id;
  const endpoint = "/api/class/" + lessonId + "/context-dictionary";
  const requests = [];
  student.on("request", request => {
    if (new URL(request.url()).pathname === endpoint) requests.push(request.postDataJSON());
  });
  await Promise.all([student.goto(path), teacher.goto(path)]);
  if (process.env.LESSON_TRANSLATE_V2 === "0") {
    await teacher.locator(".cls-rail button").nth(1).click();
    const input = teacher.locator("input[aria-label='Слово или фраза на английском']");
    await input.fill("book");
    await input.press("Enter");
    await teacher.locator("li").filter({ hasText: "книга" }).locator(".wplus").first().waitFor();
    const stale = await student.request.post(endpoint, { data: { v2: true, taskId: task.id, query: "book", sentence } });
    assert.equal(stale.status(), 400);
    assert.equal(await db.aiCall.count({ where: { kind: "translate" } }), 0);
    await db.$disconnect();
    return;
  }
  const select = async (page, phrase) => {
    const root = page.locator("#task-" + task.id + " .tk-read").first();
    await root.scrollIntoViewIfNeeded();
    await root.evaluate((element, phrase) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode, i = node.textContent.indexOf(phrase);
        if (i < 0) continue;
        const selection = getSelection();
        selection.removeAllRanges();
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + phrase.length);
        selection.addRange(range);
        return;
      }
      throw Error("fixture");
    }, phrase);
  };
  const popup = page => page.locator("[data-word-pop]");
  await select(student, "cat");
  await select(student, "book");
  await popup(student).getByText("книга", { exact: true }).waitFor();
  assert.deepEqual(requests, [{ v2: true, taskId: task.id, query: "book" }]);
  await popup(student).getByText("Перевести предложение").click();
  await popup(student).getByText("Мы можем забронировать столик.").waitFor();
  assert.deepEqual(requests[1], { v2: true, taskId: task.id, query: sentence });
  await popup(student).getByText("К выделению").click();
  await popup(student).getByText("книга", { exact: true }).click();
  assert.equal(await popup(student).locator("button").filter({ hasText: "книга" }).count(), 0);
  assert.equal(await db.word.count({ where: { studentId, word: "book" } }), 0);
  await popup(student).getByText("Свой вариант").click();
  const ownInput = popup(student).locator("input");
  assert.equal(await ownInput.inputValue(), "");
  await ownInput.fill("издание");
  await ownInput.press("Enter");
  await popup(student).locator(".text-ok").waitFor();
  assert.equal(await db.word.count({ where: { studentId, word: "book", translation: "издание" } }), 1);
  await select(student, "cat");
  await popup(student).getByText(/Мои слова/).first().waitFor();
  assert((await popup(student).innerText()).includes("кот"));
  await select(student, longer);
  await popup(student).getByText("Тестовый перевод").waitFor();
  assert.equal(requests.at(-1).query, longer);
  for (const [phrase, expected] of cases) {
    await select(student, phrase);
    await popup(student).getByText(expected, { exact: true }).waitFor();
    assert.equal(requests.at(-1).query, phrase);
  }
  await select(teacher, boundary);
  await popup(teacher).getByText("Тестовый перевод").waitFor();
  const over = await teacher.request.post(endpoint, { data: { v2: true, taskId: task.id, query: boundary + "a" } });
  assert.equal(over.status(), 400);
  // The earlier request finishes after the newer one. Its answer must not replace the new selection.
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const intercepted = new Promise(resolve => {
    void teacher.route("**/context-dictionary", async route => {
      resolve();
      await delayed;
      await route.fulfill({ json: { source: "mock", translations: ["Устаревший вариант"] } }).catch(() => {});
    }, { times: 1 });
  });
  await select(teacher, "book");
  await Promise.race([intercepted, teacher.waitForTimeout(10000).then(() => { throw Error("interception"); })]);
  await select(teacher, "cat");
  await popup(teacher).getByText("кошка", { exact: true }).waitFor();
  release();
  await teacher.waitForTimeout(250);
  assert.equal(await popup(teacher).getByText("Устаревший вариант").count(), 0);
  await teacher.route("**/context-dictionary", route => route.fulfill({ status: 504, json: { error: "timeout" } }), { times: 1 });
  await select(teacher, "book");
  await popup(teacher).getByText("Время ожидания истекло").waitFor();
  await popup(teacher).getByText("Свой вариант").click();
  const manual = popup(teacher).locator("input");
  await manual.fill("бронировать");
  await manual.press("Enter");
  await popup(teacher).locator("button").filter({ hasText: /обновить|добавить перевод|добавить значение/i }).first().click();
  await popup(teacher).locator(".text-ok").waitFor();
  await teacher.locator(".cls-rail button").nth(1).click();
  const input = teacher.locator("input[aria-label='Слово или фраза на английском']");
  await input.fill("cat");
  await input.press("Enter");
  await teacher.locator("li").filter({ hasText: "кошка" }).first().waitFor();
  assert.equal(await teacher.locator(".cls-panel .wplus").count(), 0);
  await teacher.getByText("Ввести перевод вручную", { exact: true }).click();
  const side = teacher.locator("input[aria-label='Перевод на русский']");
  assert.equal(await side.inputValue(), "");
  assert.deepEqual(await db.word.findUnique({ where: { id: old.id } }), old);
  const post = (page, query, id = task.id) => page.request.post(endpoint, { data: { taskId: id, v2: true, query } });
  const own = await post(student, "book").then(r => r.json());
  assert.deepEqual(own.personal, ["издание", "бронировать"]);
  assert.equal((await post(teacher, "book").then(r => r.json())).personal, undefined);
  const count = () => db.aiCall.count({ where: { teacherId, kind: "translate" } });
  const before = await count();
  for (const value of ["Hidden clue", "not from this lesson", "teacher", "mail@example.test", "cat ".repeat(130)]) {
    assert.equal((await post(student, value)).status(), 400);
  }
  const note = await db.task.create({ data: { templateId, type: "note", title: "Private", content: "Private note" } });
  assert.equal((await post(teacher, "Private note", note.id)).status(), 400);
  await db.lessonInstance.update({ where: { id: lessonId }, data: { live: { contextTranslation: false } } });
  assert.equal((await post(student, "cat")).status(), 400);
  assert.equal(await count(), before);
  assert.equal(await db.aiCache.count(), 0);
  assert.equal(await db.aiCall.count({ where: { kind: "dictionary" } }), 0);
  const other = await db.student.create({ data: { teacherId, name: "Second", status: "ACTIVE", billRule: "manual", price: 0 } });
  const shared = { templateId, teacherId, startsAt: new Date(), noBill: true, slotId: "translate-pair" };
  const group = await db.lessonInstance.create({ data: { ...shared, studentId } });
  const member = await db.lessonInstance.create({ data: { ...shared, studentId: other.id } });
  const groupResult = await student.request.post("/api/class/" + member.id + "/context-dictionary", {
    data: { query: "book", v2: true, taskId: task.id },
  });
  assert.deepEqual((await groupResult.json()).personal, ["издание", "бронировать"]);
  await db.lessonInstance.update({ where: { id: group.id }, data: { live: { hidden: [task.id] } } });
  assert.equal((await student.request.post("/api/class/" + group.id + "/context-dictionary", {
    data: { query: "book", v2: true, taskId: task.id },
  })).status(), 400);
  await db.$disconnect();
};
