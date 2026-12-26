import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { PrismaClient, Prisma } from "@prisma/client";

const url = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) &&
  (url.pathname === "/builder_history_test" || (process.env.GITHUB_ACTIONS === "true" && url.href === "postgresql://vibeon:vibeon@localhost:5432/vibeon")), "Use a disposable local Builder-history database");
assert.equal(process.env.BILLING_SCHEDULER, "off");
assert.equal(process.env.AI_PROVIDER, "mock");
assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
const db = new PrismaClient();
let actor: { id: string };
class Redirect extends Error {}
const load = createRequire(import.meta.url);
for (const [module, exports] of [
  ["../src/lib/db", { db }],
  ["../src/lib/auth/session", { requireUser: async () => actor }],
  ["../src/lib/i18n/server", { getT: async () => ({ t: (key: string) => key, lang: "ru" }) }],
  ["next/cache", { revalidatePath() {} }],
  ["next/navigation", { redirect(to: string) { throw new Redirect(to); } }],
] as const) {
  load.cache[load.resolve(module)] = { exports } as NodeModule;
}

const actions = load("../src/lib/teacher/courses") as typeof import("../src/lib/teacher/courses");
const { lockBuilderTemplates, builderHistoryProtected, builderTransactionOptions } = load("../src/lib/teacher/builder-history") as typeof import("../src/lib/teacher/builder-history");
const { builderRevision, acceptsBuilderRevision } = load("../src/lib/tasks/builder-revision") as typeof import("../src/lib/tasks/builder-revision");

const protectedResult = { ok: false, error: "crs.historyProtected" };
const input = (
  content = "2+2?\n4*\n5", type: string = "test", title = "Choose", rubricId: string | null = "a",
) => ({ section: "lesson" as const, rubricId, type, title, content, options: {} });

async function main() {
  const who = async () => db.user.create({ data: {
    name: "Synthetic teacher", email: randomUUID() + "@example.invalid", role: "TEACHER", teacherProfile: { create: {} },
  } });
  const primary = await who(), foreign = await who();
  actor = primary;
  try {
    const course = await db.course.create({ data: { teacherId: actor.id, title: "Test course" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Test unit" } });
    const template = (title: string) => db.lessonTemplate.create({ data: { unitId: unit.id, title, sections: [{ id: "a", title: "A" }, { id: "b", title: "B" }] } });
    const card = (templateId: string, values = input()) => db.task.create({ data: { templateId, ...values } });
    const learner = await db.student.create({ data: { teacherId: primary.id, name: "Synthetic pupil" } });
    const learner2 = await db.student.create({ data: { teacherId: primary.id, name: "Second pupil" } });
    const lesson = (templateId: string | null, studentId = learner.id, status: "PLANNED" | "DONE" = "PLANNED") =>
      db.lessonInstance.create({ data: {
        templateId, studentId, teacherId: primary.id, startsAt: new Date(), status,
      } });

    // Old graded work and a separate draft are immutable even if a replacement
    // has the exact same type/title but a different prompt/key.
    const used = await template("Used");
    const task = await card(used.id);
    const old = await lesson(used.id, learner.id, "DONE");
    const oldDraft = await lesson(used.id, learner2.id);
    const reviewed = await db.answer.create({ data: {
      lessonInstanceId: old.id, taskId: task.id, studentId: learner.id,
      status: "REVIEWED", payload: { marked: 0 }, teacherReview: { comment: "Published test review" }, shownToStudent: true,
    } });
    const draft = await db.answer.create({ data: {
      lessonInstanceId: oldDraft.id, taskId: task.id, studentId: learner2.id, status: "DRAFT", payload: { marked: 0 },
    } });
    const unchanged = () => db.task.findUniqueOrThrow({ where: { id: task.id } });
    assert.equal((await actions.saveTask(used.id, task.id, input())).ok, true);
    for (const change of [
      input("3+3?\n5\n6*"), input("What is 4?", "essay"), input("2+2?\n4*\n5", "test", "New instruction"),
      { ...input(), options: { multi: true } }, { ...input(), section: "homework" as const },
    ]) assert.deepEqual(await actions.saveTask(used.id, task.id, change), protectedResult);
    assert.deepEqual(await actions.deleteTask(task.id), protectedResult);
    assert.deepEqual(await actions.toggleStudentSees(task.id), protectedResult);
    assert.deepEqual(await actions.toggleTaskHidden(task.id), protectedResult);
    assert.deepEqual(await actions.placeTasks(used.id, "homework", null, [task.id]), protectedResult);
    assert.deepEqual(await actions.setRubrics(used.id, [{ id: "b", title: "B" }]), protectedResult);
    assert.equal((await actions.placeTasks(used.id, "lesson", "a", [task.id])).ok, true);
    assert.equal((await actions.setRubrics(used.id, [{ id: "a", title: "A renamed" }, { id: "b", title: "B" }])).ok, true);
    assert.equal((await unchanged()).content, task.content);
    assert.equal((await unchanged()).section, "lesson");
    assert.equal((await unchanged()).rubricId, "a");
    assert.deepEqual(await db.answer.findUnique({ where: { id: reviewed.id } }), reviewed);
    assert.deepEqual(await db.answer.findUnique({ where: { id: draft.id } }), draft);
    const unused = await template("Unused");
    const unusedTask = await card(unused.id);
    assert.deepEqual(await actions.mergeLessons([unused.id, used.id]), protectedResult);
    assert.deepEqual(await actions.mergeLessons([used.id, unused.id]), protectedResult);
    assert.deepEqual(await actions.deleteLessonTemplate(used.id), protectedResult);
    assert.deepEqual(await actions.deleteUnit(unit.id), protectedResult);
    assert.deepEqual(await actions.deleteCourse(course.id), protectedResult);
    assert.equal((await db.lessonInstance.findUniqueOrThrow({ where: { id: old.id } })).templateId, used.id);
    assert.ok(await db.task.findUnique({ where: { id: unusedTask.id } }));

    // A material-only card in a completed lesson has no Answer row but must
    // still be retained. New classroom work and unanswered live edits work.
    const completedMaterial = await card(used.id, input("Story", "text", "Read", "b"));
    assert.deepEqual(await actions.deleteTask(completedMaterial.id), protectedResult);
    const planned = await template("Active lesson");
    const liveTask = await card(planned.id);
    await lesson(planned.id);
    assert.equal((await actions.saveTask(planned.id, liveTask.id, input("3+3?\n5\n6*"))).ok, true);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: liveTask.id } })).content, "3+3?\n5\n6*");
    const revisedOptions = (await db.task.findUniqueOrThrow({ where: { id: liveTask.id } })).options;
    const revision = builderRevision(revisedOptions);
    assert.ok(revision);
    assert.equal(acceptsBuilderRevision(liveTask.options, undefined), true);
    assert.equal(acceptsBuilderRevision(revisedOptions, undefined), false);
    assert.equal(acceptsBuilderRevision(revisedOptions, randomUUID()), false);
    assert.equal(acceptsBuilderRevision(revisedOptions, revision), true);
    // Unchanged save, including an old browser that does not send the
    // internal metadata, preserves the current server stamp.
    assert.equal((await actions.saveTask(planned.id, liveTask.id, input("3+3?\n5\n6*"))).ok, true);
    assert.equal(builderRevision((await db.task.findUniqueOrThrow({ where: { id: liveTask.id } })).options), revision);
    assert.equal((await actions.saveTask(planned.id, liveTask.id, input("4+4?\n7\n8*"))).ok, true);
    const latestOptions = (await db.task.findUniqueOrThrow({ where: { id: liveTask.id } })).options;
    assert.notEqual(builderRevision(latestOptions), revision);
    assert.equal(acceptsBuilderRevision(latestOptions, revision), false);
    assert.equal(acceptsBuilderRevision(latestOptions, builderRevision(latestOptions)), true);

    // A real tick creates only a duration row. The same-card prompt may be
    // fixed live, but neither a destructive change nor any learner content
    // (especially first-choice index 0) may be mistaken for timing telemetry.
    const viewed = await card(planned.id);
    const viewedLesson = await lesson(planned.id, learner2.id);
    const timing = await db.answer.create({ data: {
      lessonInstanceId: viewedLesson.id, studentId: learner2.id, taskId: viewed.id,
      status: "DRAFT", payload: {}, lessonMs: 5432,
    } });
    assert.equal((await actions.saveTask(planned.id, viewed.id, input("Fix wording?\nYes*\nNo"))).ok, true);
    assert.ok(builderRevision((await db.task.findUniqueOrThrow({ where: { id: viewed.id } })).options));
    assert.deepEqual(await db.answer.findUnique({ where: { id: timing.id } }), timing);
    assert.deepEqual(await actions.deleteTask(viewed.id), protectedResult);
    assert.deepEqual(await actions.toggleStudentSees(viewed.id), protectedResult);
    assert.deepEqual(await actions.toggleTaskHidden(viewed.id), protectedResult);
    assert.deepEqual(await actions.saveTask(planned.id, viewed.id, input("Topic", "essay")), protectedResult);
    assert.deepEqual(await actions.placeTasks(planned.id, "homework", null, [viewed.id]), protectedResult);
    assert.deepEqual(await actions.saveTask(planned.id, viewed.id, { ...input("Private?\nYes*\nNo"), options: { teacherOnly: true } }), protectedResult);
    const changeViewed = () => actions.saveTask(planned.id, viewed.id, input("Another wording?\nYes*\nNo"));
    for (const payload of [{ ans: { 0: [0] } }, { text: "" }, { gnotes: { 0: "Comment" } }, { rounds: [] }]) {
      await db.answer.update({ where: { id: timing.id }, data: { payload } });
      assert.deepEqual(await changeViewed(), protectedResult);
    }
    await db.answer.update({ where: { id: timing.id }, data: { payload: {}, attempts: 1 } });
    assert.deepEqual(await changeViewed(), protectedResult);
    await db.answer.update({ where: { id: timing.id }, data: { attempts: 0, teacherReview: { comment: "Retain" } } });
    assert.deepEqual(await changeViewed(), protectedResult);
    await db.answer.update({ where: { id: timing.id }, data: { teacherReview: Prisma.DbNull, shownToStudent: true } });
    assert.deepEqual(await changeViewed(), protectedResult);
    await db.answer.update({ where: { id: timing.id }, data: { shownToStudent: false, aiDraft: { source: "Retain" } } });
    assert.deepEqual(await changeViewed(), protectedResult);
    await db.answer.update({ where: { id: timing.id }, data: { aiDraft: Prisma.DbNull } });
    const viewingAssignment = await db.homework.create({ data: {
      lessonInstanceId: viewedLesson.id, taskIds: [viewed.id], extraTaskIds: [], wordTraining: [],
    } });
    assert.deepEqual(await changeViewed(), protectedResult);
    await db.homework.delete({ where: { id: viewingAssignment.id } });
    // The existing timing row can race with the first real answer (FK
    // insertion alone no longer provides protection). Match the act route's
    // task share lock. The editor must wait and observe the committed answer.
    let finishViewing!: () => void, viewingStarted!: () => void;
    const viewingGate = new Promise<void>(resolve => { finishViewing = resolve; });
    const viewingBegun = new Promise<void>(resolve => { viewingStarted = resolve; });
    const firstAnswer = db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${viewedLesson.id} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Task" WHERE id = ${viewed.id} FOR SHARE`;
      await tx.answer.update({ where: { id: timing.id }, data: { payload: { ans: { 0: [0] } } } });
      viewingStarted();
      await viewingGate;
    }, builderTransactionOptions);
    await viewingBegun;
    const raceEdit = changeViewed();
    await new Promise(resolve => setTimeout(resolve, 100));
    finishViewing();
    await firstAnswer;
    assert.deepEqual(await raceEdit, protectedResult);
    const answeredTiming = await db.answer.findUniqueOrThrow({ where: { id: timing.id } });
    assert.deepEqual(answeredTiming.payload, { ans: { 0: [0] } });
    assert.equal(answeredTiming.lessonMs, timing.lessonMs);

    assert.equal((await actions.saveTask(planned.id, null, input("Insert [card]", "gap", "New card"))).ok, true);
    assert.deepEqual(await actions.deleteLessonTemplate(planned.id), protectedResult);

    // Prior-template homework references are not FK rows and may remain only
    // in the older archive/batch JSON, even after the visible template changed.
    const source = await template("Prior source");
    const fromHomework = await card(source.id), fromArchive = await card(source.id), fromQuestion = await card(source.id);
    const other = await lesson(null, learner2.id);
    await db.homework.create({ data: { lessonInstanceId: other.id, taskIds: [fromHomework.id], extraTaskIds: [], wordTraining: [] } });
    await db.lessonInstance.update({ where: { id: other.id }, data: { live: {
      hwByTemplate: { [source.id]: { taskIds: [fromArchive.id] } },
    } } });
    await db.question.create({ data: { studentId: learner2.id, taskId: fromQuestion.id, text: "Question from past lesson" } });
    for (const referenced of [fromHomework, fromArchive, fromQuestion]) {
      assert.deepEqual(await actions.deleteTask(referenced.id), protectedResult);
      assert.deepEqual(await actions.saveTask(source.id, referenced.id, input("Changed?\nYes*\nNo")), protectedResult);
    }
    assert.deepEqual(await actions.mergeLessons([unused.id, source.id]), protectedResult);

    // Older writing generations can exist when no current Answer row exists.
    const fromRevision = await card(source.id);
    await db.lessonInstance.update({ where: { id: other.id }, data: { live: {
      homeworkWritingV1: { version: 1, exercises: {}, history: { [fromRevision.id]: [{ at: "synthetic" }] } },
    } } });
    assert.deepEqual(await actions.deleteTask(fromRevision.id), protectedResult);

    // Untouched drafts remain fully editable / retypable / deletable, and
    // unassigned templates still merge, preserving sections that share an id.
    const normal = await template("Ordinary");
    const newCard = await card(normal.id);
    assert.equal((await actions.saveTask(normal.id, newCard.id, input("Essay topic", "essay"))).ok, true);
    assert.equal((await actions.deleteTask(newCard.id)).ok, true);
    const normal2 = await template("Ordinary 2");
    const normal2Card = await card(normal2.id, input("An [apple]", "gap", "Gap", "b"));
    assert.equal((await actions.mergeLessons([normal.id, normal2.id])).ok, true);
    const moved = await db.task.findUniqueOrThrow({ where: { id: normal2Card.id } });
    assert.equal(moved.templateId, normal.id);
    assert.notEqual(moved.rubricId, "b");
    assert.ok((await db.lessonTemplate.findUniqueOrThrow({ where: { id: normal.id } })).sections);
    assert.equal(await db.lessonTemplate.findUnique({ where: { id: normal2.id } }), null);

    // Explicit deletion archives used material without changing the saved
    // prompt, row identity, answer, review, or assigned homework reference.
    const archiveTemplate = await template("Archive exact material");
    const assignedCard = await card(archiveTemplate.id);
    const oldNull = await card(archiveTemplate.id, input("Read this", "text", "Legacy first rubric", null));
    const keepCard = await card(archiveTemplate.id, input("Keep", "text", "Retained", "b"));
    const archivedLesson = await lesson(archiveTemplate.id, learner.id, "DONE");
    const archiveAnswer = await db.answer.create({ data: { lessonInstanceId: archivedLesson.id, studentId: learner.id,
      taskId: assignedCard.id, status: "REVIEWED", teacherReview: { comment: "Keep review", ok: false }, shownToStudent: true,
      payload: { ans: { 0: [1] }, checked: true, rounds: [{ p: { ans: { 0: [0] } }, at: "2026-01-01" }] } } });
    const archiveHw = await db.homework.create({ data: { lessonInstanceId: archivedLesson.id, taskIds: [assignedCard.id], extraTaskIds: [], wordTraining: [] } });
    assert.deepEqual(await actions.deleteTask(assignedCard.id), protectedResult);
    assert.equal((await actions.archiveBuilderSection(archiveTemplate.id, "a")).ok, true);
    assert.deepEqual((await db.lessonTemplate.findUniqueOrThrow({ where: { id: archiveTemplate.id } })).sections, [{ id: "b", title: "B" }]);
    for (const original of [assignedCard, oldNull]) {
      assert.deepEqual(await db.task.findUniqueOrThrow({ where: { id: original.id } }), { ...original, section: "archived:lesson" });
    }
    assert.deepEqual(await db.task.findUniqueOrThrow({ where: { id: keepCard.id } }), keepCard);
    assert.deepEqual(await db.answer.findUniqueOrThrow({ where: { id: archiveAnswer.id } }), archiveAnswer);
    assert.deepEqual(await db.homework.findUniqueOrThrow({ where: { id: archiveHw.id } }), archiveHw);
    assert.equal((await actions.saveTask(archiveTemplate.id, assignedCard.id, input())).ok, false);
    assert.equal((await actions.placeTasks(archiveTemplate.id, "lesson", "b", [assignedCard.id])).ok, false);
    const { loadLesson } = load("../src/lib/teacher/builder-data") as typeof import("../src/lib/teacher/builder-data");
    assert.deepEqual((await loadLesson(archiveTemplate.id))?.tasks.map(card => card.id), [keepCard.id]);
    const { classTaskCanBeUsed } = load("../src/lib/class/apply-homework-template") as typeof import("../src/lib/class/apply-homework-template");
    assert.equal(await classTaskCanBeUsed((await db.task.findUniqueOrThrow({ where: { id: assignedCard.id } })), archivedLesson.id, false), true);
    const freshLesson = await lesson(archiveTemplate.id, learner2.id);
    assert.equal(await classTaskCanBeUsed((await db.task.findUniqueOrThrow({ where: { id: assignedCard.id } })), freshLesson.id, false), false);
    assert.equal(await classTaskCanBeUsed((await db.task.findUniqueOrThrow({ where: { id: assignedCard.id } })), freshLesson.id, true), false);
    // Legacy implicit homework is pinned to its original learner; future
    // assignments do not silently acquire the removed exercise.
    const legacyPrepared = await db.task.create({ data: { templateId: archiveTemplate.id, ...input(), section: "homework", rubricId: null } });
    const legacyLesson = await lesson(archiveTemplate.id, learner2.id);
    const legacyRow = await db.homework.create({ data: { lessonInstanceId: legacyLesson.id, taskIds: [], extraTaskIds: [], wordTraining: [], manual: false } });
    assert.equal((await actions.deleteTask(legacyPrepared.id, true)).ok, true);
    assert.deepEqual((await db.homework.findUniqueOrThrow({ where: { id: legacyRow.id } })).taskIds, [legacyPrepared.id]);
    assert.equal(await classTaskCanBeUsed((await db.task.findUniqueOrThrow({ where: { id: legacyPrepared.id } })), legacyLesson.id, false), true);
    assert.equal(await classTaskCanBeUsed((await db.task.findUniqueOrThrow({ where: { id: legacyPrepared.id } })), freshLesson.id, false), false);
    // Confirmed section-only removal continues to preserve task identity.
    assert.equal((await actions.setRubrics(archiveTemplate.id, [{ id: "new", title: "New" }], true)).ok, true);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: keepCard.id } })).rubricId, "new");
    assert.equal((await actions.archiveBuilderSection(archiveTemplate.id, "new")).ok, true);
    assert.equal((await loadLesson(archiveTemplate.id))?.rubrics.length, 1);
    assert.equal((await loadLesson(archiveTemplate.id))?.tasks.length, 0);
    console.log("PASS confirmed section/card removal, legacy homework and immutable history");

    // Malformed keys are rejected for authored changes, but unchanged legacy
    // exercises still open. Explicit prefix keys normalize rather than guess.
    const key = await actions.saveTask(normal.id, null, input("2+2?\n3\n4"));
    assert.equal(key.ok, false);
    const prefixed = await actions.saveTask(normal.id, null, input("2+2?\n3\n*4"));
    assert.equal(prefixed.ok, true);
    assert.match((await db.task.findUniqueOrThrow({ where: { id: prefixed.ok ? prefixed.id! : "" } })).content, /4\*$/);

    // Race: a new Answer transaction has already taken its FK lock before the
    // Builder gets the Task lock. The guarded write must wait and then see it.
    const concurrent = await template("Concurrent");
    const concurrentCard = await card(concurrent.id);
    const concurrentLesson = await lesson(concurrent.id);
    let release!: () => void, started!: () => void;
    const writable = new Promise<void>(resolve => { release = resolve; });
    const begun = new Promise<void>(resolve => { started = resolve; });
    const inserting = db.$transaction(async tx => {
      await tx.answer.create({ data: {
        lessonInstanceId: concurrentLesson.id, studentId: learner.id, taskId: concurrentCard.id, status: "DRAFT", payload: { marked: 0 },
      } });
      started();
      await writable;
    }, builderTransactionOptions);
    await begun;
    const modifying = actions.saveTask(concurrent.id, concurrentCard.id, input("Wrong new question?\nYes*\nNo"));
    await new Promise(resolve => setTimeout(resolve, 100));
    release();
    await inserting;
    assert.deepEqual(await modifying, protectedResult);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: concurrentCard.id } })).content, concurrentCard.content);

    // New versions fork only open attempts. Published reviews remain bound
    // to their original question on another instance of the shared template.
    const courseCopy = await template("Copy");
    const prompt = input("One [old].\nTwo [before].\nThree [keep].", "gap");
    const duplicate = await card(courseCopy.id, prompt);
    const shared = await template("Revision");
    const sourceCard = await card(shared.id, prompt);
    const group = await db.group.create({data:{teacherId:primary.id,title:"Pair"}});
    const slotId=randomUUID();
    const pair = await Promise.all([learner,learner2].map(x=>db.lessonInstance.create({data:{
      teacherId:primary.id,studentId:x.id,templateId:shared.id,startsAt:new Date(),groupId:group.id,slotId,
    }})));
    const marked=await lesson(shared.id,learner.id,"DONE");
    const submitted=await db.answer.create({data:{lessonInstanceId:marked.id,studentId:learner.id,taskId:sourceCard.id,
      payload:{val:{"0:1":"old"},checked:true},status:"REVIEWED",teacherReview:{ok:true},shownToStudent:true,attempts:3}});
    const originalWork=await Promise.all(pair.map((l,i)=>db.answer.create({data:{lessonInstanceId:l.id,studentId:l.studentId!,
      taskId:sourceCard.id,payload:{val:{"0:1":i?"other":"correct","1:1":"before","2:1":"keep"}}}})));
    const issue = (lessonInstanceId:string)=>db.homework.create({data:{lessonInstanceId,taskIds:[sourceCard.id],extraTaskIds:[],wordTraining:[]}});
    const fixed=await issue(marked.id), available=await issue(pair[1].id);
    const next=input("Two [after].\nThree [keep].\nOne [correct].","gap");
    const preview=()=>actions.previewRevision(shared.id,sourceCard.id,prompt,next);
    actor=foreign;
    await assert.rejects(preview);
    actor=primary;
    const summary=await preview();
    assert(summary && "proof" in summary);
    assert.deepEqual(summary.changed,[1,3]);
    assert.equal(summary.frozen,1);
    assert.equal(summary.homework,1);
    const change=(proof:string)=>actions.saveTask(shared.id,sourceCard.id,{...next,revision:{proof,homework:true,clear:[1],blank:false}});
    assert.equal((await change("stale")).ok,false);
    const savedRevision=await change(summary.proof);
    assert(savedRevision.ok && savedRevision.id);
    assert.equal((await change(summary.proof)).ok,false);
    const copies=await db.answer.findMany({where:{taskId:savedRevision.id}});
    assert.equal(copies.length,2);
    assert.deepEqual(copies.find(a=>a.studentId===learner.id)?.payload,{val:{"1:1":"keep","2:1":"correct"},revisionMatches:{"2:1":"correct"}});
    assert.deepEqual(copies.find(a=>a.studentId===learner2.id)?.payload,{val:{"1:1":"keep","2:1":"other"}});
    for (const a of [...originalWork,submitted]) assert.deepEqual(await db.answer.findUnique({where:{id:a.id}}),a);
    assert.deepEqual(await db.homework.findUnique({where:{id:fixed.id}}),fixed);
    assert.deepEqual((await db.homework.findUniqueOrThrow({where:{id:available.id}})).taskIds,[savedRevision.id]);
    assert.deepEqual(await db.task.findUnique({where:{id:duplicate.id}}),duplicate);
    assert.deepEqual(await db.task.findUnique({where:{id:sourceCard.id}}),{...sourceCard,section:"archived:lesson"});
    // #647 publishes independently of Answer.teacherReview and aiDraft.
    const writing = input("How was your day?", "open", "Writing");
    const writingCard = await card(shared.id, writing);
    const revisedWriting = { ...writing, title: "Writing plan" };
    const scope = { lessonInstanceId: pair[0].id, studentId: learner.id, taskId: writingCard.id };
    const original = await db.answer.create({data:{...scope, payload:{val:{"0":"Good"}}}});
    const check = () => actions.previewRevision(shared.id,writingCard.id,writing,revisedWriting);
    const revise = (proof:string) => actions.saveTask(shared.id,writingCard.id,{...revisedWriting,
      revision:{proof,homework:false,clear:[],blank:false}});
    const beforeReview = await check();
    assert(beforeReview && "proof" in beforeReview && beforeReview.open===1);
    const published = await db.aiReview.create({data:{...scope,teacherId:primary.id,taskType:"lesson_writing",
      status:"published",input:{source:"synthetic"},model:"teacher",draft:{},approvedAt:new Date(),
      final:{"0":{text:"Good",spans:[{start:0,end:4,kind:"comment",note:"Explain"}]}}}});
    assert.equal((await revise(beforeReview.proof)).ok,false);
    const reviewedImpact = await check();
    assert(reviewedImpact && "proof" in reviewedImpact && reviewedImpact.frozen===1 && reviewedImpact.open===0);
    const replacement = await revise(reviewedImpact.proof);
    assert(replacement.ok && replacement.id);
    assert.equal(await db.answer.count({where:{taskId:replacement.id}}),0);
    assert.deepEqual(await db.task.findUnique({where:{id:writingCard.id}}),{...writingCard,section:"archived:lesson"});
    assert.deepEqual(await db.answer.findUnique({where:{id:original.id}}),original);
    assert.deepEqual(await db.aiReview.findUnique({where:{id:published.id}}),published);
    console.log("PASS independent lesson writing publication freezes draft and invalidates preview");
    // The fork contract applies to the entire catalog, including legacy
    // materials with empty prompts. No content is reinterpreted on retype.
    const { ALL_TYPES, SAMPLE } = load("../src/lib/tasks/catalog") as typeof import("../src/lib/tasks/catalog");
    const { revisionSlots } = load("../src/lib/tasks/revision-slots") as typeof import("../src/lib/tasks/revision-slots");
    const matrix = await template("Catalog");
    await lesson(matrix.id);
    for (const type of ALL_TYPES) {
      const oldInput = input(SAMPLE[type] ?? "Legacy exercise",type,"Original title");
      const row = await card(matrix.id,oldInput);
      const update = {...oldInput,title:"Fixed title"};
      const impact = await actions.previewRevision(matrix.id,row.id,oldInput,update);
      assert(impact && "proof" in impact,type);
      const result = await actions.saveTask(matrix.id,row.id,{...update,revision:{proof:impact.proof,blank:false,clear:[],homework:false}});
      assert(result.ok && result.id,type);
      assert.deepEqual(await db.task.findUnique({where:{id:row.id}}),{...row,section:"archived:lesson"});
      const revised = await db.task.findUniqueOrThrow({where:{id:result.id}});
      assert.equal(revised.type,type);
      assert.equal(revised.title,update.title);
    }
    const choiceA=input("Colour?\nRed*\nGreen\n\nTime?\nDay\nNight*");
    const choiceB=input("Time?\nNight*\nDay\n\nColour?\nGreen*\nRed");
    assert.deepEqual(revisionSlots(choiceA,choiceB).carry({ans:{0:[1],1:[0]}},[]),
      {ans:{0:[1],1:[0]},revisionMatches:{1:[0]}});
    assert.deepEqual(revisionSlots(choiceA,input("Colour?\nYellow\nRed*")).carry({ans:{0:[1]}},[]),{});
    assert.deepEqual(revisionSlots(choiceA,input("Colour?\nYellow\nRed*\n\nColour?\nRed*\nGreen")).carry({ans:{0:[0]}},[]),{});
    assert.deepEqual(revisionSlots(prompt,choiceB).carry({val:{"0:1":"correct"}},[]),{});
    const pictureInput={...input("Look","image"),options:{images:[{src:"/api/files/a"},{src:"/api/files/b"}],answer:true}};
    assert.deepEqual(revisionSlots(pictureInput,{...pictureInput,options:{...pictureInput.options,images:[...pictureInput.options.images].reverse()}}).carry({val:{0:"first"}},[]),{});
    assert.deepEqual(revisionSlots(input("Hello — F","tf"),input("Hello — T","tf")).carry({ans:{0:"T"}},[]),
      {ans:{0:"T"},revisionMatches:{0:"T"}});
    console.log("Card revisions: catalog",ALL_TYPES.length,"group, copies, reordering, stale writes, preview, immutable history passed");

    // Verify whole-template guard in the same transaction used by the importer.
    assert.equal(await db.$transaction(async tx => {
      await lockBuilderTemplates(tx, [used.id]);
      return builderHistoryProtected(tx, primary.id, [used.id]);
    }, builderTransactionOptions), true);
    assert.equal(await db.$transaction(async tx => {
      await lockBuilderTemplates(tx, [unused.id]);
      return builderHistoryProtected(tx, primary.id, [unused.id]);
    }, builderTransactionOptions), false);

    actor = foreign;
    await assert.rejects(() => actions.deleteTask(task.id));
    await assert.rejects(() => actions.saveTask(used.id, task.id, input("Another?\nYes*\nNo")));
    actor = primary;
    assert.deepEqual(await db.answer.findUnique({ where: { id: reviewed.id } }), reviewed);
    assert.equal((await db.lessonInstance.findUniqueOrThrow({ where: { id: old.id } })).templateId, used.id);
    // Opt-in is the only permitted change, even if an old slot has a saved answer.
    const options = { images: [{ src: "https://example.invalid/a.png" }], teacherKey: "private",
      builderRevision: randomUUID(), answer: false, legacy: ["keep"] };
    const image = { ...input("Original", "image"), options };
    const picture = await card(used.id, image);
    const existing = await db.answer.create({ data: {
      lessonInstanceId: oldDraft.id, taskId: picture.id, studentId: learner2.id,
      payload: { val: { 0: "previous" } }, attempts: 2, lessonMs: 125,
    } });
    const on = { ...image, options: { ...options, answer: true } };
    const issued = await card(used.id, image);
    const legacyIssued = await card(used.id, image);
    const hwLesson = await lesson(null);
    await db.homework.create({ data: { lessonInstanceId: hwLesson.id, taskIds: [], extraTaskIds: [issued.id], wordTraining: [] } });
    await db.lessonInstance.update({ where: { id: hwLesson.id }, data: { live: {
      hwByTemplate: { [used.id]: { taskIds: [legacyIssued.id] } },
    } } });
    for (const assigned of [issued, legacyIssued]) {
      assert.equal((await actions.saveTask(used.id, assigned.id, on)).ok, false);
      assert.deepEqual(await db.task.findUnique({ where: { id: assigned.id } }), assigned);
    }
    const enable = () => actions.saveTask(used.id, picture.id, on);
    actor = foreign;
    await assert.rejects(enable);
    actor = primary;
    for (const change of [
      { ...on, content: "Changed" }, { ...on, title: "Changed" }, { ...on, type: "text" },
      { ...on, rubricId: "b" }, { ...on, section: "homework" as const },
      ...[{ teacherKey: "other" }, { images: [{ src: "https://example.invalid/b.png" }] },
        { hidden: true }, { teacherOnly: true }, { builderRevision: randomUUID() }, { limitWords: 42 },
        { aipre: true }, { legacy: [] }].map(patch => ({ ...on, options: { ...on.options, ...patch } })),
    ]) assert.deepEqual(await actions.saveTask(used.id, picture.id, change), protectedResult);
    assert.deepEqual(await actions.saveTask(used.id, task.id, { ...input(), options: { answer: true } }), protectedResult);
    assert.deepEqual(await db.task.findUnique({ where: { id: picture.id } }), picture);
    assert.equal((await enable()).ok, true);
    const after = await db.task.findUniqueOrThrow({ where: { id: picture.id } });
    const slotRevision = builderRevision(after.options);
    assert.ok(slotRevision && slotRevision !== options.builderRevision);
    assert.deepEqual(after.options, { ...on.options, builderRevision: slotRevision });
    assert.deepEqual(await actions.saveTask(used.id, picture.id, image), protectedResult);
    assert.deepEqual(await actions.saveTask(used.id, picture.id, { ...image, options: { ...options, builderRevision: slotRevision } }), protectedResult);
    assert.deepEqual(await db.answer.findUnique({ where: { id: existing.id } }), existing);
    assert.deepEqual(await db.task.findUnique({ where: { id: picture.id } }), after);

    const restoreTemplate = await template("Undo");
    const free = await card(restoreTemplate.id);
    const removed = await actions.deleteTask(free.id, true, { ...free, options: {} });
    assert(removed.ok && removed.token);
    const undo = () => actions.undoCardRemoval(restoreTemplate.id, free.id, removed.token!);
    actor = foreign;
    await assert.rejects(undo);
    actor = primary;
    const race = await Promise.all([undo(), undo()]);
    assert.equal(race.filter(r => r.ok).length, 1);
    const restored = await db.task.findUniqueOrThrow({ where: { id: free.id } });
    assert.deepEqual({ ...restored, options: {} }, free);
    assert.equal((await actions.deleteTask(free.id, true, { ...free, options: {} })).ok, false);
    const second = await actions.deleteTask(free.id, true);
    assert(second.ok && second.token);
    assert.equal((await undo()).ok, false);
    await card(restoreTemplate.id);
    assert.equal((await actions.undoCardRemoval(restoreTemplate.id, free.id, second.token)).ok, false);
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: free.id } })).section, "archived:lesson");
    const deletedUsed = await actions.deleteTask(task.id, true);
    assert(deletedUsed.ok && deletedUsed.token);
    assert.equal((await actions.undoCardRemoval(used.id, task.id, deletedUsed.token)).ok, true);
    assert.deepEqual(await db.answer.findUnique({ where: { id: reviewed.id } }), reviewed);
    assert.deepEqual(await db.answer.findUnique({ where: { id: draft.id } }), draft);

    const emptyCourse = await db.course.create({ data: { teacherId: actor.id, title: "Empty" } });
    await assert.rejects(() => actions.deleteCourse(emptyCourse.id), Redirect);
    assert.equal(await db.course.findUnique({ where: { id: emptyCourse.id } }), null);
    console.log("Builder history: protected prompt/keys/retype/delete/hide/move/section/merge/cascades; draft/review IDs preserved; previous homework/archive/question/revision refs; normal live edits/additions and unused merge; concurrent answer wins; ownership passed.");
  } finally {
    await db.user.deleteMany({ where: { id: { in: [primary.id, foreign.id] } } });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => db.$disconnect());
