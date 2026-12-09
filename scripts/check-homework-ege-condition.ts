import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { db } from "../src/lib/db";
import { extractEgeConditionData } from "../src/lib/ege-condition";
import { confirmEgeCondition, egeConditionState, readEgeCondition } from "../src/lib/ege-condition-server";
import type { Ege38Condition } from "../src/lib/ege-writing-38";
import {
  changeWritingHomework, loadWritingHomework, startHomeworkEge38, writingEgeConditionScope, writingView,
} from "../src/lib/homework-writing-server";
import { fileUrl, removeStored, saveFile } from "../src/lib/storage";

const options = ["Opening hours — 42%", "Study spaces — 28%", "Fiction collection — 15%", "Music collection — 9%", "Games — 6%"];
const opening = [
  "38.1 Imagine that you are doing a project on local libraries in Testland.",
  "You found data from a survey conducted among Testland students.",
  "The survey question: What should local libraries prioritise?",
  "Choose one option.",
];
const plan = [
  "Write 200-250 words. Use the following plan:",
  "- make an opening statement on the subject of the project;",
  "- select and report two or three facts;",
  "- make comparisons and give comments;",
  "- outline a possible problem and suggest a solution;",
  "- conclude with your opinion and reasons.",
];
const condition = { variant: "38.1", text: [...opening, ...plan].join("\n"), data: options.join("\n") } satisfies Ege38Condition;

async function main() {
  const local = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(local.hostname), "Isolated fixture database required");
  assert.ok(process.env.UPLOAD_DIR, "Use an isolated temporary upload directory");
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(extractEgeConditionData(options.join("\n")), condition.data);
  assert.equal(extractEgeConditionData("Options Number of respondents (%)\nOpening hours 42\nStudy spaces 28\nWrite 200-250 words."), options.slice(0, 2).join("\n"));
  assert.equal(extractEgeConditionData("Legend\n1. Opening hours\n42%\n28%"), "");
  const tag = randomUUID();
  const teacher = await db.user.create({ data: { name: "Synthetic teacher", email: `${tag}-t@example.test`, role: "TEACHER", teacherProfile: { create: {} } } });
  const otherTeacher = await db.user.create({ data: { name: "Synthetic teacher B", email: `${tag}-other@example.test`, role: "TEACHER" } });
  const users = [teacher.id, otherTeacher.id];
  const files: string[] = [];
  let cacheKey: string | undefined;
  try {
    const course = await db.course.create({ data: { teacherId: teacher.id, title: "Synthetic EGE writing" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Synthetic EGE writing" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Synthetic EGE writing" } });
    const material = await db.task.create({ data: { templateId: template.id, type: "text", title: "Synthetic assignment text",
      order: 10, section: "homework", content: [...opening, ...options, ...plan].join("\n") } });
    const svgLines = [...opening, ...options.map((line) => line.replace(" — ", " : ")), ...plan]
      .map((line, i) => `<text x="50" y="${71 + i * 58}">${line}</text>`).join("");
    const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1720" height="1000">
      <rect width="100%" height="100%" fill="white"/><g fill="black" font-family="DejaVu Sans" font-size="35">${svgLines}</g></svg>`)).png().toBuffer();
    async function upload(ownerId: string) {
      const path = await saveFile(png, "image/png");
      files.push(path);
      await db.upload.create({ data: { path, mime: "image/png", name: "synthetic-38.png", size: png.length, ownerId } });
      return fileUrl(path);
    }
    const original = await upload(teacher.id), foreign = await upload(otherTeacher.id);
    const picture = await db.task.create({ data: { templateId: template.id, type: "image", title: "Synthetic condition screenshot",
      order: 20, section: "homework", options: { images: [{ src: original, caption: "Visible original caption." }] } } });
    const forbiddenPicture = await db.task.create({ data: { templateId: template.id, type: "image", title: "Foreign upload fixture",
      order: 40, section: "homework", options: { images: [{ src: foreign }] } } });
    const hidden = await db.task.create({ data: { templateId: template.id, type: "text", title: "Hidden note",
      content: "TEACHER_ONLY_CANARY", order: 25, section: "lesson", options: { teacherOnly: true } } });
    const essay = await db.task.create({ data: { templateId: template.id, type: "essay", title: "Synthetic essay",
      order: 30, section: "homework", content: "Write your essay." } });
    const answer = ("The synthetic student gave a reason for supporting the library and mentioned the opening hours in the conclusion. ").repeat(12).trim();
    const ordered = [material.id, picture.id, essay.id, forbiddenPicture.id, hidden.id];
    const pupils = await Promise.all([0, 1].map(async (n) => {
      const user = await db.user.create({ data: { name: "Synthetic pupil", email: `${tag}-${n}@example.test`, role: "STUDENT" } });
      users.push(user.id);
      const student = await db.student.create({ data: { userId: user.id, teacherId: teacher.id, name: user.name, status: "ACTIVE" } });
      const lesson = await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: student.id, templateId: template.id,
        status: "DONE", startsAt: new Date(), homework: { create: { taskIds: ordered, taskOrder: ordered, manual: true } } } });
      await db.answer.create({ data: { lessonInstanceId: lesson.id, studentId: student.id, taskId: essay.id, status: "NEEDS_REVIEW", payload: { text: answer } } });
      return { user, lesson };
    }));
    const [a, b] = pupils;
    const load = (which = a) => loadWritingHomework(db, which.lesson.id, teacher, { taskId: essay.id });
    const scopeFor = async (which = a) => {
      const work = (await load(which))!;
      const scope = await writingEgeConditionScope(db, work, essay.id);
      assert.ok(scope);
      return scope;
    };
    const scope = await scopeFor();
    cacheKey = scope.key;
    assert.equal(await loadWritingHomework(db, a.lesson.id, otherTeacher), null);
    assert.equal(await loadWritingHomework(db, a.lesson.id, b.user), null);
    const initial = await egeConditionState(db, scope);
    assert.equal(initial.recommended, picture.id);
    assert.deepEqual(initial.sources.map(({ id }) => id), [material.id, picture.id, forbiddenPicture.id]);
    assert.doesNotMatch(JSON.stringify(initial), /TEACHER_ONLY_CANARY/u);
    const priorFetch = globalThis.fetch;
    try {
      globalThis.fetch = () => { throw new Error("The OCR scenario must not call the network."); };
      const rejected = await readEgeCondition(db, scope, forbiddenPicture.id);
      assert.deepEqual(rejected?.originalImages, []);
      assert.equal(rejected?.text, "");
      assert.equal((await db.$transaction((tx) => confirmEgeCondition(tx, scope, {
        sourceId: forbiddenPicture.id, sourceRevision: rejected!.sourceRevision, condition,
      }))).status, 422);
      const image = await readEgeCondition(db, scope, picture.id);
      assert.deepEqual(image?.originalImages, [original]);
      assert.match(image?.text ?? "", /local libraries/u);
      assert.match(image?.text ?? "", /Use the following plan/u);
      assert.match(image?.data ?? "", /Opening hours — 42%/u);
      assert.match(image?.originalText ?? "", /Visible original caption./u);
      await db.task.update({ where: { id: picture.id }, data: { options: { images: [{ src: original, caption: "A new caption." }] } } });
      assert.equal((await db.$transaction((tx) => confirmEgeCondition(tx, scope, {
        sourceId: picture.id, sourceRevision: image!.sourceRevision, condition,
      }))).status, 409);
      const text = await readEgeCondition(db, scope, material.id);
      assert.deepEqual(text?.originalImages, []);
      assert.equal(text?.data, condition.data);
      assert.ok(text);
      const command = { sourceId: material.id, sourceRevision: text.sourceRevision, condition };
      const race = await Promise.all([0, 1].map(() => db.$transaction((tx) => confirmEgeCondition(tx, scope, command))));
      assert.deepEqual(race.map(({ status }) => status).sort(), [200, 409]);
      const shared = (await egeConditionState(db, await scopeFor(b))).confirmed;
      assert.deepEqual(shared?.condition, condition);
      assert.ok(shared);
      const context = (await load())!;
      const keys = { version: context.work.version, answerKey: context.answerKey, taskId: essay.id, batchId: context.batch?.id };
      assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...keys, type: "publishLanguage",
        feedback: { correct: false, fields: { text: { text: answer, spans: [] } } } })).status, 200);
      const next = (await load())!;
      const assess = { ...keys, version: next.work.version, type: "assessEge38" as const, condition, conditionBinding: shared.binding };
      assert.equal((await startHomeworkEge38(a.lesson.id, teacher, { ...assess, condition: { ...condition, text: condition.text + " Revised prompt." } })).status, 409);
      assert.equal((await startHomeworkEge38(a.lesson.id, teacher, assess)).status, 200);
      const after = (await load())!;
      const draft = writingView(after, true).tasks[0].ege38?.draft;
      assert.equal(draft?.conditionBinding, shared.binding);
      assert.ok(draft);
      const publish = { ...keys, version: after.work.version, type: "publishEge38" as const,
        assessmentId: draft.id, marks: draft.marks, comments: draft.comments };
      assert.equal((await changeWritingHomework(a.lesson.id, teacher, publish)).status, 200);
      await db.task.update({ where: { id: material.id }, data: { content: material.content.replace("local libraries", "museums") } });
      const stale = await egeConditionState(db, await scopeFor(b));
      assert.equal(stale.confirmed, undefined);
      assert.equal(stale.previousSourceId, material.id);
      assert.equal(stale.previousBinding, shared.binding);
      assert.equal((await db.$transaction((tx) => confirmEgeCondition(tx, scope, { ...command, expectedBinding: shared.binding }))).status, 409);
      const now = (await load())!;
      assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...publish, version: now.work.version })).status, 409);
      await db.aiCache.delete({ where: { key: scope.key } });
      const readPupil = await loadWritingHomework(db, a.lesson.id, a.user, { taskId: essay.id });
      assert.equal(writingView(readPupil!, false).tasks[0].ege38?.published?.total, draft.total);
    } finally { globalThis.fetch = priorFetch; }
  } finally {
    if (cacheKey) await db.aiCache.deleteMany({ where: { key: cacheKey } });
    await db.upload.deleteMany({ where: { ownerId: { in: users } } });
    await Promise.all(files.map(removeStored));
    await db.user.deleteMany({ where: { id: { in: users } } });
  }
}

main().then(() => console.log("EGE condition: ordered source, local image OCR, upload owner, reusable confirmation, CAS and stale/old grade checks passed."))
  .catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
