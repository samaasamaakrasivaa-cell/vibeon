import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { db } from "../src/lib/db";
import { extractEgeConditionData, extractEgeImageTable, inferEgeConditionVariant } from "../src/lib/ege-condition";
import { checkEgeConditionBinding, confirmEgeCondition, egeConditionState, readEgeCondition } from "../src/lib/ege-condition-server";
import { fileSourceId, lessonSourceId, manualSourceId } from "../src/lib/ege-source";
import { ege38Rows, inspectEge38Condition, type Ege38Condition } from "../src/lib/ege-writing-38";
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

function tableWord(text: string, left: number, top: number, line: string) {
  return { text, left, top, line, width: text.length * 8, height: 16, confidence: 99 };
}

async function main() {
  const local = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(local.hostname), "Isolated fixture database required");
  assert.ok(process.env.UPLOAD_DIR, "Use an isolated temporary upload directory");
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(extractEgeConditionData(options.join("\n")), condition.data);
  assert.equal(extractEgeConditionData("Options Number of respondents (%)\nOpening hours 42\nStudy spaces 28\nWrite 200-250 words."), options.slice(0, 2).join("\n"));
  assert.equal(extractEgeConditionData("Legend\n1. Opening hours\n42%\n28%"), "");
  const wordRows = options.flatMap((row, i) => {
    const [label, value] = row.split(" — ");
    return [tableWord(label, 30, 240 + i * 36, `labels:${i}`), tableWord(value.slice(0, -1), 430, 240 + i * 36, `values:${i}`)];
  });
  const words = [tableWord("Options", 90, 185, "heading"), tableWord("Number of respondents", 365, 181, "value-heading"), ...wordRows];
  assert.equal(extractEgeImageTable(words.toReversed()), condition.data);
  assert.equal(extractEgeImageTable(words.filter(({ line }) => line !== "values:2")), options.filter((_, i) => i !== 2).join("\n"));
  assert.equal(extractEgeImageTable(words.map((word) => word.line === "values:2" ? { ...word, left: 720 } : word)), "");
  const extraCells = options.flatMap((_, i) => [tableWord("51", 290, 240 + i * 36, `extra:${i}`),
    tableWord("%", 311, 240 + i * 36, `extra:${i}`)]);
  assert.equal(extractEgeImageTable([...words, ...extraCells]), null);
  const separators = options.map((_, i) => tableWord("—", 389, 240 + i * 36, `separator:${i}`));
  assert.equal(extractEgeImageTable([...words, ...extraCells, ...separators]), null);
  const numberedLabel = words.map((word) => word.line === "labels:0"
    ? tableWord("Room 2", word.left, word.top, word.line) : word);
  assert.match(extractEgeImageTable(numberedLabel) ?? "", /^Room 2 — 42%/u);
  assert.equal(extractEgeImageTable([tableWord("See the pie chart below.", 30, 120, "chart"), ...words]), "");
  assert.equal(inferEgeConditionVariant("Task 38\n(See the pie chart below.)", false), "38.2");
  assert.equal(inferEgeConditionVariant("Task 38.2\n(See the table below.)", true), "38.2");
  assert.equal(inferEgeConditionVariant("Task 38.1\nTask 38.2", true), undefined);
  assert.equal(inspectEge38Condition({ ...condition, text: condition.text.replace("What should local libraries prioritise?", "") }).textIssue, "question");
  const unlabeled = condition.text.replace("The survey question: ", "");
  assert.equal(ege38Rows({ ...condition, text: unlabeled })?.length, 5);
  const unnumberedTable = { ...condition, variant: "38.2" as const,
    text: unlabeled.replace("38.1 ", "").replace("among Testland students.", "among Testland students (see the table below).") };
  assert.equal(inspectEge38Condition(unnumberedTable).variantIssue, "conflict");
  assert.equal(ege38Rows(unnumberedTable)?.length, 5);
  assert.equal(inspectEge38Condition({ ...condition, data: options.slice(0, 4).join("\n") }).rowCount, 4);
  assert.equal(inspectEge38Condition({ ...condition, data: [...options.slice(0, 4), "Games 6"].join("\n") }).dataIssue, "format");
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
    const cells = options.map((row, i) => {
      const [label, value] = row.split(" — ");
      const y = 410 + i * 49;
      return `<rect x="46" y="${y}" width="1087" height="49" fill="${i % 2 ? "#dadedc" : "#f0ebff"}"/>
        <text x="74" y="${y + 32}">${label}</text><text x="985" y="${y + 32}" text-anchor="middle">${value.slice(0, -1)}</text>`;
    }).join("");
    const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1180" height="970">
      <rect width="100%" height="100%" fill="#f3edff"/>
      <rect x="46" y="339" width="1087" height="71" fill="#a5da90"/>
      <g fill="#292336" font-family="DejaVu Sans" font-size="24">
        <text x="490" y="58" font-size="40">Task 38</text>
        <text x="67" y="117">Imagine that you are doing a project on local libraries in Testland.</text>
        <text x="67" y="154">You found data from a survey conducted among Testland students</text>
        <text x="67" y="191">(see the table below). Comment on the survey data.</text>
        <text x="290" y="263">What should local libraries prioritise?</text>
        <text x="480" y="297">Choose one option</text>
        <text x="300" y="379">Options</text>
        <text x="985" y="369" text-anchor="middle">Number of respondents</text>
        <text x="985" y="396" text-anchor="middle">(%)</text>
        ${cells}
        <text x="67" y="705">Write 200-250 words.</text>
        <text x="67" y="741">Use the following plan:</text>
        ${plan.slice(1).map((line, i) => `<text x="67" y="${776 + i * 35}">— ${line.slice(2)}</text>`).join("")}
      </g>
    </svg>`)).png().toBuffer();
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
    assert.deepEqual(initial.cards?.filter(({ recommended }) => recommended).map(({ taskId, slide }) => [taskId, slide]), [[picture.id, 0]]);
    assert.ok(!initial.cards?.some(({ image }) => image === foreign));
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
      assert.equal(image?.variant, "38.1");
      assert.match(image?.text ?? "", /local libraries/u);
      assert.match(image?.text ?? "", /Use the following plan/u);
      assert.match(image?.text ?? "", /What should local libraries prioritise\?\s+Choose one option/u);
      assert.doesNotMatch(image?.text ?? "", /Survey question:/iu);
      assert.equal(image?.data, condition.data);
      assert.ok(image?.variant && ege38Rows({ variant: image.variant, text: image.text, data: image.data }));
      assert.equal((await db.$transaction((tx) => confirmEgeCondition(tx, scope, {
        sourceId: picture.id, sourceRevision: image!.sourceRevision,
        condition: { variant: "38.2", text: image!.text, data: image!.data },
      }))).status, 422);
      assert.equal(image.variant, "38.1");
      const readConfirmation = await db.$transaction((tx) => confirmEgeCondition(tx, scope, {
        sourceId: picture.id, sourceRevision: image.sourceRevision,
        condition: { variant: "38.1", text: image.text, data: image.data },
      }));
      assert.equal(readConfirmation.status, 200);
      if (readConfirmation.status !== 200) throw new Error("Automatically populated condition must confirm");
      assert.match(image?.originalText ?? "", /Visible original caption./u);
      await db.task.update({ where: { id: picture.id }, data: { options: { images: [{ src: original, caption: "A new caption." }] } } });
      assert.equal((await db.$transaction((tx) => confirmEgeCondition(tx, scope, {
        sourceId: picture.id, sourceRevision: image!.sourceRevision, condition,
      }))).status, 409);
      const text = await readEgeCondition(db, scope, material.id);
      assert.deepEqual(text?.originalImages, []);
      assert.equal(text?.data, condition.data);
      assert.ok(text);
      const command = { sourceId: material.id, sourceRevision: text.sourceRevision, expectedBinding: readConfirmation.confirmation.binding, condition };
      const race = await Promise.all([0, 1].map(() => db.$transaction((tx) => confirmEgeCondition(tx, scope, command))));
      assert.deepEqual(race.map(({ status }) => status).sort(), [200, 409]);
      const shared = (await egeConditionState(db, await scopeFor(b))).confirmed;
      assert.deepEqual(shared?.condition, condition);
      assert.ok(shared);
      // Archiving a previously used source must preserve its binding and the
      // ability to finish the already issued essay review.
      await db.task.update({ where: { id: material.id }, data: { section: "archived:homework" } });
      assert.equal((await egeConditionState(db, await scopeFor(b))).confirmed?.binding, shared.binding);
      await db.task.update({ where: { id: material.id }, data: { section: "homework" } });
      const context = (await load())!;
      const keys = { version: context.work.version, answerKey: context.answerKey, taskId: essay.id, batchId: context.batch?.id };
      const attemptKey = writingView(context, true).tasks.find(({ id }) => id === essay.id)?.ege38?.attemptKey;
      assert.ok(attemptKey);
      assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...keys, type: "publishLanguage", attemptKey,
        feedback: { correct: false, fields: { text: { text: answer, spans: [] } } } })).status, 200);
      const next = (await load())!;
      const assess = { ...keys, version: next.work.version, type: "assessEge38" as const, condition, conditionBinding: shared.binding };
      assert.equal((await startHomeworkEge38(a.lesson.id, teacher, { ...assess, condition: unnumberedTable, conditionBinding: undefined })).status, 422);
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

      const sourceParts = await Promise.all([opening, options.slice(0, 2), options.slice(2), plan].map((lines, index) =>
        db.task.create({ data: { templateId: template.id, type: "text", section: "homework", order: 50 + index,
          title: `Synthetic part ${index + 1}`, content: lines.join("\n") } })));
      const selectedIds = sourceParts.map(({ id }) => id);
      await db.homework.updateMany({ where: { lessonInstanceId: { in: [a.lesson.id, b.lesson.id] } }, data: {
        taskIds: [...ordered, ...selectedIds], taskOrder: [material.id, picture.id, ...selectedIds, essay.id, forbiddenPicture.id],
      } });
      const selectedScope = await scopeFor();
      const sourceId = lessonSourceId(selectedIds.map((taskId) => ({ taskId, slide: -1 })));
      const composite = await readEgeCondition(db, selectedScope, sourceId);
      assert.equal(composite?.data, condition.data);
      assert.equal(composite?.variant, "38.1");
      assert.match(composite?.text ?? "", /local libraries[\s\S]*Use the following plan/u);
      assert.equal((await egeConditionState(db, selectedScope)).cards?.find(({ taskId }) => taskId === essay.id)?.number, 7);
      assert.equal(await readEgeCondition(db, selectedScope, lessonSourceId([{ taskId: hidden.id, slide: -1 }])), null);
      for (const reference of [manualSourceId, fileSourceId("a".repeat(64))]) {
        const blank = await readEgeCondition(db, selectedScope, reference);
        assert.deepEqual([blank?.text, blank?.data, blank?.originalImages], ["", "", []]);
      }
      assert.ok(composite);
      const linked = await db.$transaction((tx) => confirmEgeCondition(tx, selectedScope, { sourceId, sourceRevision: composite.sourceRevision, condition }));
      assert.equal(linked.status, 200);
      if (linked.status !== 200) throw new Error("Composite source must confirm");
      const { binding } = linked.confirmation;
      const verify = () => db.$transaction((tx) => checkEgeConditionBinding(tx, selectedScope, binding, condition));
      assert.equal(await verify(), true);
      const archivedSource = await db.task.findUniqueOrThrow({ where: { id: selectedIds[1] } });
      await db.task.update({ where: { id: archivedSource.id }, data: { section: `archived:${archivedSource.section}` } });
      assert.equal((await egeConditionState(db, await scopeFor())).confirmed?.binding, binding);
      await db.task.update({ where: { id: archivedSource.id }, data: { section: archivedSource.section } });
      await db.task.update({ where: { id: selectedIds[1] }, data: { content: options.slice(1, 2).join("\n") } });
      assert.equal(await verify(), false);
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
