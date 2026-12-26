// #632 isolated browser pair. Add only LESSON_TRANSLATE_V2=1 to the mock app runtime.
const assert = require("node:assert/strict");
const { PrismaClient } = require("node:module").createRequire("/app/package.json")("@prisma/client");
module.exports = async ({ teacher, student, lessonId }) => {
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert(["0", "1"].includes(process.env.LESSON_TRANSLATE_V2));
  const db = new PrismaClient();
  const { templateId, studentId, teacherId } = await db.lessonInstance.findUniqueOrThrow({ where: { id: lessonId } });
  const old = await db.word.create({ data: { studentId, word: "cat", translation: "кот", level: 3, definition: "My definition", ownExample: "My cat.", example: "A black cat." } });
  const boundary = "word ".repeat(99) + "test.";
  assert.equal(boundary.length, 500);
  const idiom = "The test was a piece of cake.";
  const sentence = "We can book a table.";
  const longer = "While looking for the best way to learn a new language, remember to practise a little every single day.";
  const cases = [
    ["We'll put the meeting off until Friday.", "Перенесём встречу на пятницу."],
    ["I put the meeting off because two people could not attend today", "Я перенёс встречу, потому что двое не смогли сегодня прийти."],
    ["The smell put me off.", "Запах меня оттолкнул."],
  ];
  const task = await db.task.create({ data: { templateId, type: "text", title: "Reading",
    content: sentence + " The cat can sleep. " + longer + " " + cases.map(c => c[0]).join(" ") + ". " + boundary + " " + idiom + " My boss. A boss, “boss” and the boss’s office. A charge.", options: { teacherKey: "Hidden clue" } } });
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
  await popup(student).getByText("учебник", { exact: true }).waitFor();
  assert.deepEqual(requests, [{ v2: true, taskId: task.id, query: "book" }]);
  assert.equal(await popup(student).locator("a, [role=tooltip]").count(), 0);
  assert.equal(await popup(student).getByText("Перевести предложение").count(), 0);
  assert.equal(await popup(student).getByPlaceholder("Свой перевод").inputValue(), "");
  assert.equal(await db.word.count({ where: { studentId, word: "book" } }), 0);
  const plus = root => root.locator("[data-ai-word] button").first();
  assert.equal(await db.aiCache.count(), 0);
  assert.equal(await db.aiCall.count({ where: { kind: "dictionary" } }), 0);
  const [meaning] = await Promise.all([
    student.waitForResponse(r => new URL(r.url()).pathname === endpoint),
    plus(popup(student)).click(),
  ]);
  assert.deepEqual(await meaning.json(), { source: "mock-alice", meanings: ["книга", "бронировать"] });
  assert.deepEqual(requests.at(-1), { v2: true, intent: "add", query: "book", taskId: task.id, sentence });
  assert.equal(await db.word.count({ where: { studentId, word: "book" } }), 0);
  await popup(student).locator("[data-ai-word]").getByText("бронировать").click();
  await popup(student).locator(".text-ok").waitFor();
  assert.equal(await db.word.count({ where: { studentId, word: "book", translation: "бронировать" } }), 1);
  await student.goto("/student/words?tab=list");
  const card = student.locator("article").filter({ has: student.locator("h3").filter({ hasText: /^book$/ }) }).first();
  for (let i = 0; i < 2; i++) {
    if (i) await student.reload();
    await card.scrollIntoViewIfNeeded();
    await card.getByText("/bʊk/").waitFor();
    const details = await card.innerText();
    assert(details.includes("бронировать") && details.includes("To arrange to have a seat") && details.includes("We need to book a table"));
  }
  await student.goto(path);
  await select(student, "book");
  await popup(student).getByText("учебник", { exact: true }).waitFor();
  await plus(popup(student)).click();
  await popup(student).locator("[data-ai-word]").getByText("бронировать").click();
  await popup(student).locator(".text-ok").waitFor();
  assert.equal(await db.word.count({ where: { studentId, word: "book" } }), 1);
  await select(student, "cat");
  await popup(student).getByText("кошка", { exact: true }).waitFor();
  await select(student, sentence);
  await popup(student).getByText("Мы можем забронировать столик.").waitFor();
  assert.equal(await popup(student).locator("input, [data-ai-word]").count(), 0);
  await select(student, longer);
  await student.locator("[data-word-pop][data-source=mock]").waitFor();
  assert.equal(requests.at(-1).query, longer);
  assert.equal(await plus(popup(student)).count(), 0);
  for (const [phrase, expected] of cases) {
    await select(student, phrase);
    await popup(student).getByText(expected, { exact: true }).waitFor();
    assert.equal(requests.at(-1).query, phrase);
  }
  await select(teacher, boundary);
  await teacher.locator("[data-word-pop][data-source=mock]").waitFor();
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
  await teacher.route("**/context-dictionary", route => route.fulfill({ status: 503, json: { error: "unavailable" } }), { times: 1 });
  await plus(popup(teacher)).click();
  await popup(teacher).getByText("Перевод сейчас недоступен").waitFor();

  const manual = popup(teacher).locator("input");
  assert.equal(await manual.inputValue(), "");
  await manual.fill("издание");
  await manual.press("Enter");
  await popup(teacher).locator("button").filter({ hasText: /обновить|добавить перевод|добавить значение/i }).first().click();
  await popup(teacher).locator(".text-ok").waitFor();
  // Simulate a literal machine translation and a distinct, context-aware Alice suggestion.
  const idiomBodies = [];
  await teacher.route("**/context-dictionary", route => {
    const request = route.request().postDataJSON();
    idiomBodies.push(request);
    return route.fulfill({ json: request.intent === "add"
      ? { source: "mock-alice", meanings: ["проще простого"] }
      : { source: "mock", translations: ["кусочек торта"] } });
  }, { times: 2 });
  await select(teacher, "a piece of cake");
  await popup(teacher).getByText("кусочек торта").waitFor();

  await plus(popup(teacher)).click();
  await popup(teacher).getByText("проще простого", { exact: true }).waitFor();
  assert.equal(await db.word.count({ where: { word: "a piece of cake" } }), 0);
  await popup(teacher).getByText("проще простого", { exact: true }).click();
  await popup(teacher).locator(".text-ok").waitFor();
  assert.deepEqual(idiomBodies, [
    { v2: true, taskId: task.id, query: "a piece of cake" },
    { v2: true, taskId: task.id, intent: "add", query: "a piece of cake", sentence: idiom },
  ]);
  assert.equal(await db.word.count({ where: { studentId, word: "a piece of cake", translation: "проще простого" } }), 1);
  assert.equal(await db.word.count({ where: { translation: "кусочек торта" } }), 0);
  const fits = async page => assert(await popup(page).evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
      el.scrollWidth <= el.clientWidth && !el.querySelector("[role=tooltip]");
  }));
  await teacher.setViewportSize({ width: 680, height: 400 });
  for (const raw of ["boss,", "“boss”", "boss’s", "boss."]) {
    await select(teacher, raw);
    await teacher.locator("[data-word-pop][data-source=mock]").waitFor();
    await popup(teacher).getByPlaceholder("Свой перевод").waitFor();
    await plus(popup(teacher)).waitFor();
    await fits(teacher);
  }
  await popup(teacher).getByPlaceholder("Свой перевод").fill("начальник");
  await popup(teacher).locator("form button").click();
  await popup(teacher).locator(".text-ok").waitFor();
  assert.equal(await db.word.count({ where: { studentId, word: "boss", translation: "начальник" } }), 1);
  await teacher.route("**/context-dictionary", route => route.fulfill({ json:
    route.request().postDataJSON().intent === "add"
      ? { source: "mock-alice", meanings: ["плата"] }
      : { source: "mock", translations: ["заряд"] } }), { times: 2 });
  await select(teacher, "charge");
  await popup(teacher).getByText("заряд", { exact: true }).waitFor();
  await plus(popup(teacher)).click();
  await popup(teacher).getByText("плата", { exact: true }).waitFor();
  assert.equal(await db.word.count({ where: { word: "charge" } }), 0);
  await popup(teacher).getByText("плата", { exact: true }).click();
  await popup(teacher).locator(".text-ok").filter({ hasText: "плата" }).waitFor();
  assert.equal(await db.word.count({ where: { studentId, word: "charge", translation: "плата" } }), 1);
  await teacher.setViewportSize({ width: 1360, height: 900 });
  await student.setViewportSize({ width: 320, height: 480 });
  await select(student, "boss.");
  await popup(student).getByText("босс.", { exact: true }).waitFor();
  await fits(student);
  assert.equal(requests.at(-1).query, "boss.");
  const row = await popup(student).getByText("босс.", { exact: true }).boundingBox();
  const button = await plus(popup(student)).boundingBox();
  assert(button.x > row.x && Math.abs(button.y + button.height/2 - row.y - row.height/2) < 3);
  await student.route("**/context-dictionary", route => route.fulfill({ json: { source: "mock-alice", meanings: ["босс"] } }), { times: 1 });
  await plus(popup(student)).click();
  await popup(student).getByText(/Обновить перевод/).click();
  await popup(student).locator(".text-ok").waitFor();
  assert.equal(await db.word.count({ where: { studentId, word: "boss" } }), 1);
  await teacher.locator(".cls-rail button").nth(1).click();
  const input = teacher.locator("input[aria-label='Слово или фраза на английском']");
  await input.fill("cat");
  await input.press("Enter");
  await teacher.locator("li").filter({ hasText: "кошка" }).first().waitFor();
  assert.equal(await teacher.locator(".cls-panel .wplus").count(), 0);
  await plus(teacher.locator(".cls-panel")).click();
  await teacher.getByText("Отмена", { exact: true }).last().click();
  await teacher.getByText("Ввести перевод вручную", { exact: true }).click();
  const side = teacher.locator("input[aria-label='Перевод на русский']");
  assert.equal(await side.inputValue(), "");
  assert.deepEqual(await db.word.findUnique({ where: { id: old.id } }), old);
  const post = (page, query, id = task.id) => page.request.post(endpoint, { data: { taskId: id, v2: true, query } });
  const own = await post(student, "book").then(r => r.json());
  assert.deepEqual(own.personal, ["бронировать", "издание"]);
  assert.equal((await post(teacher, "book").then(r => r.json())).personal, undefined);
  const count = () => db.aiCall.count({ where: { teacherId, kind: "translate" } });
  const before = await count();
  const cacheBefore = await db.aiCache.count();
  const callsBefore = await db.aiCall.count({ where: { kind: "dictionary" } });
  const unmatched = await teacher.request.post(endpoint, { data: { taskId: task.id, v2: true, intent: "add", query: "boss!", sentence: "My boss." } });
  assert.equal(unmatched.status(), 400);
  const bad = await teacher.request.post(endpoint, { data: { taskId: task.id, v2: true, intent: "add", query: "book", sentence: "Hidden book." } });
  assert.equal(bad.status(), 400);
  for (const value of ["Hidden clue", "not from this lesson", "teacher", "mail@example.test", "cat ".repeat(130)]) {
    assert.equal((await post(teacher, value)).status(), 400);
  }
  const note = await db.task.create({ data: { templateId, type: "note", title: "Private", content: "Private note" } });
  assert.equal((await post(teacher, "Private note", note.id)).status(), 400);
  await db.lessonInstance.update({ where: { id: lessonId }, data: { live: { contextTranslation: false } } });
  assert.equal((await post(student, "cat")).status(), 400);
  assert.equal(await count(), before);
  assert.equal(await db.aiCache.count(), cacheBefore);
  assert.equal(await db.aiCall.count({ where: { kind: "dictionary" } }), callsBefore);
  const other = await db.student.create({ data: { teacherId, name: "Second", status: "ACTIVE", billRule: "manual", price: 0 } });
  const shared = { templateId, teacherId, startsAt: new Date(), noBill: true, slotId: "translate-pair" };
  const group = await db.lessonInstance.create({ data: { ...shared, studentId } });
  const member = await db.lessonInstance.create({ data: { ...shared, studentId: other.id } });
  const groupResult = await student.request.post("/api/class/" + member.id + "/context-dictionary", {
    data: { query: "book", v2: true, taskId: task.id },
  });
  assert.deepEqual((await groupResult.json()).personal, ["бронировать", "издание"]);
  await teacher.goto("/class/" + group.id + "?tab=lesson");
  await teacher.locator(".cls-rail button").nth(1).click();
  await teacher.locator(".cls-who").getByText("Second", { exact: true }).click();
  await input.fill("cat");
  await input.press("Enter");
  await teacher.locator("li").filter({ hasText: "кошка" }).first().waitFor();
  await plus(teacher.locator(".cls-panel")).click();
  await teacher.locator(".cls-panel .text-ok").first().waitFor();
  assert.equal(await db.word.count({ where: { studentId: other.id, word: "cat", translation: "кошка" } }), 1);
  assert.deepEqual(await db.word.findUnique({ where: { id: old.id } }), old);
  await db.lessonInstance.update({ where: { id: group.id }, data: { live: { hidden: [task.id] } } });
  assert.equal((await student.request.post("/api/class/" + group.id + "/context-dictionary", {
    data: { query: "book", v2: true, taskId: task.id },
  })).status(), 400);
  await db.$disconnect();
};
