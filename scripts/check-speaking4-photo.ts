import { comparisonSubject, planComparison } from "../src/lib/speaking4-comparison";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { describeSpeaking4Photos } from "../src/lib/ai/gateway";
import { db } from "../src/lib/db";
import {
  photoDraftBodyLimit,
  preparePhotoDraftImages,
  readPhotoDraftBody,
  readPhotoDraftResult,
} from "../src/lib/speaking4-photo-server";

const kind = "speaking4-photo";
const draft = {
  photos: [
    { who: "Two runners", action: "They are running", place: "", details: "" },
    { who: "One person", action: "They are reading", place: "", details: "" },
  ],
  differences: "A group activity and an individual activity.",
};

function request(body: string) {
  return new Request("http://localhost/photo-draft", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

async function main() {
  const local = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(local.hostname), "Isolated fixture database required");
  assert.equal(process.env.AI_PROVIDER, "mock");
  const valid = await sharp({ create: { width: 1400, height: 800, channels: 3, background: "#ad5050" } })
    .jpeg()
    .withExif({ IFD0: { Artist: "synthetic-metadata" } })
    .toBuffer();
  const encoded = valid.toString("base64");
  const input = {
    taskId: "exercise",
    images: [encoded],
    confirmedTeachingImages: true,
  };
  assert.deepEqual(await readPhotoDraftBody(request(JSON.stringify(input))), input);
  assert.equal(await readPhotoDraftBody(request(JSON.stringify({ ...input, confirmedTeachingImages: false }))), null);
  assert.equal(await readPhotoDraftBody(request(JSON.stringify({ ...input, studentAnswer: "disallowed field" }))), null);
  assert.equal(
    await readPhotoDraftBody(request(JSON.stringify({ ...input, images: ["Z".repeat(photoDraftBodyLimit)] }))),
    null,
  );
  assert.equal(await preparePhotoDraftImages(["AQID"]), null);

  const images = await preparePhotoDraftImages([encoded, encoded]);
  assert.ok(images && images.length === 2);
  const converted = Buffer.from(images[0].slice("data:image/jpeg;base64,".length), "base64");
  const metadata = await sharp(converted).metadata();
  assert.equal(metadata.width, 768);
  assert.equal(metadata.exif, undefined);
  const visual = "The first photo shows outdoor astronomy using a telescope, while the second shows indoor biology using microscopes.";
  const plan = "Explain your choice.\nMention the advantages of each of the two ways of exploring the natural world;\nMention the disadvantages of both ways of exploring the natural world.\nWhich way do you prefer?";
  const alone = { who:"One young man", action:"using a telescope", place:"outside", details:"" };
  const students = { who:"Several students", action:"using microscopes", place:"in a classroom", details:"" };
  assert.equal(comparisonSubject(plan), "ways of exploring the natural world");
  assert.equal(planComparison(plan, [alone,students], visual),
    "An independent way of exploring the natural world vs a group-based way of exploring the natural world");
  assert.match(planComparison(plan, [students,alone]), /^A group-based way.* vs an independent/u);
  assert.match(planComparison(plan, [alone,{...students,details:"A teacher is guiding the students."}]), /teacher-guided/u);
  assert.match(planComparison(plan, [alone,{...students,action:"working together"}]), /collaborative/u);
  assert.equal(planComparison(plan, [alone,alone], visual), "");
  assert.match(planComparison(plan, [alone,students], "independent vs teacher-guided"), /group-based/u);
  assert.match(planComparison(plan, [{...alone,who:"A boy with a telescope"},students], visual), /independent/u);
  assert.equal(planComparison(plan, [alone,students], "Direct observation vs controlled experimentation"), "Direct observation vs controlled experimentation");
  assert.equal(planComparison(plan.replaceAll("ways of exploring the natural world", "places for research"),[alone,students],visual),visual);
  assert.equal(readPhotoDraftResult(JSON.stringify({ ...draft, differences: visual }))?.differences, "");
  const comparison = { axis: "How the research is organised", first: "Independent exploration", second: "Collaborative investigation" };
  assert.equal(readPhotoDraftResult(JSON.stringify({ photos: draft.photos, comparison }))?.differences,
    "How the research is organised — Independent exploration vs Collaborative investigation");
  assert.equal(readPhotoDraftResult(JSON.stringify({ photos: draft.photos, comparison: { ...comparison, second: comparison.first } }))?.differences, "");
  assert.equal(readPhotoDraftResult(JSON.stringify({ photos: draft.photos, comparison: { ...comparison, first: "indoor sport", second: "outdoor sport" } }))?.differences, "");
  assert.equal(readPhotoDraftResult("not json"), null);
  assert.equal(readPhotoDraftResult(JSON.stringify({ ...draft, photos: [draft.photos[0]] })), null);
  assert.deepEqual(readPhotoDraftResult(JSON.stringify({ photos: draft.photos })), { ...draft, differences: "" });

  const base = randomUUID();
  const first = `${base}-teacher-1`;
  const second = `${base}-teacher-2`;
  const queriedMonth = new Date();
  const monthStart = new Date(Date.UTC(queriedMonth.getUTCFullYear(), queriedMonth.getUTCMonth(), 1));
  assert.equal(
    await db.aiCall.count({ where: { kind, provider: "yandex", createdAt: { gte: monthStart } } }),
    0,
    "Use a fresh isolated fixture database",
  );
  const originalFetch = globalThis.fetch;
  const previousFolder = process.env.YANDEX_CLOUD_FOLDER_ID;
  const previousKey = process.env.YANDEX_CLOUD_API_KEY;
  const outcomes: RequestInit[] = [];
  let finish = "stop";
  // A real provider branch with a fake key and an interceptor, so this test never reaches the network.
  process.env.AI_PROVIDER = "yandex";
  process.env.YANDEX_CLOUD_FOLDER_ID = "test-folder";
  process.env.YANDEX_CLOUD_API_KEY = "test-key";
  globalThis.fetch = async (target, options) => {
    assert.equal(target, "https://ai.api.cloud.yandex.net/v1/chat/completions");
    assert.ok(options);
    outcomes.push(options);
    return Response.json({
      choices: [{ finish_reason: finish, message: { content: JSON.stringify(draft) } }],
      usage: { prompt_tokens: 1100, completion_tokens: 210 },
    });
  };
  try {
    assert.deepEqual(await describeSpeaking4Photos(images, { teacherId: first, userId: first }), draft);
    const call = outcomes[0];
    const headers = new Headers(call.headers);
    assert.equal(headers.get("x-data-logging-enabled"), "false");
    assert.equal(headers.get("authorization"), "Api-Key test-key");
    const { model, max_tokens, reasoning_effort, store, messages } = JSON.parse(String(call.body));
    assert.equal(model, "gpt://test-folder/qwen3.6-35b-a3b");
    assert.equal(max_tokens, 1000);
    assert.equal(reasoning_effort, "none");
    assert.equal(store, false);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].role, "user");
    assert.deepEqual(
      messages[0].content.slice(1).map((part: { image_url: { url: string } }) => part.image_url.url),
      images,
    );
    assert.doesNotMatch(String(call.body), /studentAnswer|synthetic-metadata/);
    const logged = await db.aiCall.findFirstOrThrow({ where: { teacherId: first, kind } });
    assert.equal(logged.ok, true);
    assert.equal(logged.tokensIn, 1100);
    assert.equal(logged.tokensOut, 210);

    finish = "length";
    await assert.rejects(() => describeSpeaking4Photos(images, { teacherId: first, userId: first }), { code: "fail" });
    assert.equal(outcomes.length, 2, "A bad model reply does not trigger a retry");
    assert.equal(await db.aiCall.count({ where: { teacherId: first, kind, ok: false } }), 1);

    await db.aiCall.createMany({
      data: Array.from({ length: 27 }, () => ({
        kind,
        provider: "yandex",
        teacherId: first,
        userId: first,
        ok: false,
        createdAt: monthStart,
      })),
    });
    await db.aiCall.create({
      data: { kind, provider: "yandex", teacherId: first, ok: false, createdAt: new Date(monthStart.getTime() - 1) },
    });
    finish = "stop";
    const raced = await Promise.allSettled(
      [first, second, first].map((teacherId) => describeSpeaking4Photos(images, { teacherId, userId: teacherId })),
    );
    assert.equal(raced.filter(({ status }) => status === "fulfilled").length, 1);
    assert.equal(raced.filter((result) => result.status === "rejected" && result.reason.code === "limit").length, 2);
    assert.equal(outcomes.length, 3, "Only one global slot was available");
  } finally {
    globalThis.fetch = originalFetch;
    process.env.AI_PROVIDER = "mock";
    if (previousFolder === undefined) delete process.env.YANDEX_CLOUD_FOLDER_ID;
    else process.env.YANDEX_CLOUD_FOLDER_ID = previousFolder;
    if (previousKey === undefined) delete process.env.YANDEX_CLOUD_API_KEY;
    else process.env.YANDEX_CLOUD_API_KEY = previousKey;
    await db.aiCall.deleteMany({ where: { kind, teacherId: { in: [first, second] } } });
  }
}

main()
  .then(() =>
    console.log(
      "Speaking 4 photos: consent, image limits, safe provider payload, success/failure audit and global UTC quota passed.",
    ),
  )
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
