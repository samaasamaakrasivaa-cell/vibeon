// node --conditions=react-server --import tsx scripts/check-translate-provider.cjs
// Fixtures are independent meaning cues for human comparison, never provider quality scores.
const assert = require("node:assert/strict");
const { dictionaryQuery } = require("../src/lib/ai/dictionary.ts");
const { lessonHeadword, translationText, translationUnit, translationRubles } = require("../src/lib/ai/lesson-translation.ts");
const cases = [
  ["bank", "банк или берег"], ["book", "книга или бронировать"], ["spring", "весна или пружина"],
  ["light", "лёгкий или свет"], ["match", "матч или спичка"], ["fair", "справедливый или ярмарка"],
  ["run", "бежать или управлять"], ["seal", "тюлень или печать"],
  ["put off", "отложить или оттолкнуть"], ["take off", "взлететь или снять"], ["look up", "посмотреть или найти"],
  ["run out of", "исчерпать"], ["give in", "уступить"], ["get along with", "ладить"],
  ["break the ice", "разрядить обстановку"], ["spill the beans", "проболтаться"],
  ["once in a blue moon", "очень редко"], ["under the weather", "нездоровится"],
  ["a piece of cake", "проще простого"], ["on the same page", "одинаково понимать"],
  ["We'll put the meeting off until Friday.", "перенесём встречу"],
  ["I put the meeting off because two people could not attend today", "отложил встречу"],
  ["The smell put me off.", "запах оттолкнул"], ["We had to put off the meeting.", "отложить встречу"],
  ["We can book a table.", "забронировать"], ["I left my book on the table.", "книга"],
  ["We sat on the river bank.", "берег"], ["The bank approved the loan.", "банк"],
  ["The plane took off.", "взлетел"], ["Take off your coat, please.", "сними пальто"],
  ["Look up the word in a dictionary.", "найти слово"], ["Look up at the sky!", "посмотри вверх"],
  ["Does she run the shop?", "управляет"], ["We run every morning.", "бегаем"],
  ["The bag is light.", "лёгкая"], ["Turn on the light.", "свет"],
  ["The watch spring broke.", "пружина"], ["Flowers bloom in spring.", "весна"],
  ["If you can't make it, let me know.", "если не получится"],
  ["While looking for the best way to learn a new language, remember to practise a little every single day.", "ежедневная практика"],
];
async function main() {
  for (const [raw, expected] of [
    ["boss.", "boss"], ["boss,", "boss"], ["“boss”", "boss"], ["«boss!»", "boss"],
    ["'boss.'", "boss"], ["'boss'", "boss"], ["boss’s", "boss's"], ["bosses’", "bosses'"],
    ["don't", "don't"], ["well-known", "well-known"], ["put off.", "put off"],
    ["We can book a table.", null], ["The smell put me off.", null], ["one, two", null],
    ["I put the meeting off because two people could not attend today", null],
  ]) assert.equal(lessonHeadword(raw), expected, raw);
  const calls = [];
  const dbId = require.resolve("../src/lib/db.ts");
  require.cache[dbId] = { id: dbId, loaded: true, exports: { db: {
    teacherProfile: { findUnique: async () => ({ tariff: "START" }) },
    aiCall: { create: async ({ data }) => calls.push(data), count: async () => 0 },
  } } };
  let attempts = 0, expected = "", failure = "";
  global.fetch = async (url, init) => {
    attempts++;
    assert.equal(url, "https://translate.api.cloud.yandex.net/translate/v2/translate");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert(init.signal instanceof AbortSignal);
    assert.deepEqual(init.headers, { Authorization: "Api-Key fixture", "Content-Type": "application/json", "x-data-logging-enabled": "false" });
    assert.deepEqual(JSON.parse(init.body), { sourceLanguageCode: "en", targetLanguageCode: "ru", format: "PLAIN_TEXT", texts: [expected] });
    if (failure === "timeout") throw new DOMException("timeout", "TimeoutError");
    if (failure === "format") return Response.json({ translations: [] });
    if (failure) return new Response("private error", { status: Number(failure) });
    return Response.json({ translations: [{ text: "Тестовая строка" }] });
  };
  // Only this process, with fetch already replaced. No key lookup, network or production target.
  process.env.AI_PROVIDER = "yandex";
  process.env.YANDEX_CLOUD_API_KEY = "fixture";
  delete process.env.LESSON_TRANSLATE_V2;
  const { translateLessonText, lessonTranslateEnabled } = require("../src/lib/ai/gateway.ts");
  const ctx = { userId: "synthetic", teacherId: "teacher", names: ["FixtureName"] };
  assert.equal(lessonTranslateEnabled(), true);
  process.env.LESSON_TRANSLATE_V2 = "0";
  await assert.rejects(translateLessonText("book", ctx), { code: "off" });
  process.env.LESSON_TRANSLATE_V2 = "1";
  process.env.YANDEX_CLOUD_API_KEY = " ";
  assert.equal(lessonTranslateEnabled(), false);
  process.env.AI_PROVIDER = "unknown";
  assert.equal(lessonTranslateEnabled(), false);
  process.env.AI_PROVIDER = "mock";
  assert.equal(lessonTranslateEnabled(), true);
  delete process.env.LESSON_TRANSLATE_V2;
  assert.equal(lessonTranslateEnabled(), false);
  process.env.AI_PROVIDER = "yandex";
  assert.equal(lessonTranslateEnabled(), false);
  process.env.YANDEX_CLOUD_API_KEY = "fixture";
  assert.equal(translationText("a ".repeat(250) + "b"), null);
  assert.equal(translationText("a ".repeat(249) + "ab")?.length, 500);
  for (const bad of ["", "FixtureName left", "call 123-456-789", "a@b.test", "site.test", "a ".repeat(251), "API key secret"]) {
    await assert.rejects(translateLessonText(bad, ctx));
  }
  assert.equal(attempts, 0);
  let characters = 0;
  for (const [text] of cases) {
    expected = text;
    assert.equal(translationText(text), text);
    const result = await translateLessonText(text, ctx);
    assert.equal(result.source, "yandex-translate");
    assert.equal(result.characters, text.length);
    assert.deepEqual(result.translations, ["Тестовая строка"]);
    characters += result.characters;
    assert.equal(calls.at(-1).model, "translate-v2:chars=" + text.length);
  }
  for (failure of ["403", "429", "503", "timeout", "format"]) {
    const n = attempts;
    await assert.rejects(translateLessonText(expected, ctx), error => !error.message.includes("private error"));
    assert.equal(attempts, n + 1);
    assert.equal(calls.at(-1).ok, false);
  }
  assert.equal(calls.length, attempts);
  assert(calls.every(c => c.kind === "translate" && Number.isInteger(c.ms) && c.tokensIn === undefined));
  assert(!JSON.stringify(calls).includes("FixtureName"));
  assert(!JSON.stringify(calls).includes("meeting"));
  assert(characters < 5000);
  console.log({ fixtures: cases.length, legacyAccepted: cases.filter(([s]) => dictionaryQuery(s)).length,
    units: cases.reduce((counts, [s]) => { counts[translationUnit(s)]++; return counts; }, { word: 0, phrase: 0, text: 0 }),
    characters, estimateRub: translationRubles(characters), external: 0 });
}
main().catch(error => { console.error(error); process.exitCode = 1; });
