import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkBatchKey } from "../src/lib/class/homework-batches";
import { readPracticeChoices, resolvePracticeChoice } from "../src/lib/study/session-practice-candidates";

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.pathname, /^\/[a-z_]+test$/);
  assert.equal(url.search, "");
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  const rollback = new Error("Discard synthetic records");
  try {
    await db.$transaction(async tx => {
      const teacher = await tx.user.create({ data:{
        name:"Practice test", email:randomUUID()+"@example.invalid", role:"TEACHER", teacherProfile:{ create:{} },
      } });
      const student = await tx.user.create({ data:{ name:"Learner", email:randomUUID()+"@example.invalid", role:"STUDENT" } });
      const other = await tx.user.create({ data:{ name:"Other learner", email:randomUUID()+"@example.invalid", role:"STUDENT" } });
      const learner = await tx.student.create({ data:{
        name:"Learner", teacherId:teacher.id, userId:student.id, status:"ACTIVE",
      } });
      await tx.student.create({ data:{ name:"Other learner", teacherId:teacher.id, userId:other.id, status:"ACTIVE" } });
      const course = await tx.course.create({ data:{ teacherId:teacher.id, title:"Practice test" } });
      const unit = await tx.unit.create({ data:{ courseId:course.id, title:"Practice test" } });
      const template = await tx.lessonTemplate.create({ data:{ unitId:unit.id, title:"Synthetic exercises" } });
      const task = await tx.task.create({ data:{
        templateId:template.id, section:"homework", type:"gap", title:"Articles",
        content:"I saw [a] cat.\nLook at [the] dog.\nShe has [an] orange.",
      } });
      const now = Date.parse("2026-12-21T12:00:00Z");
      const issuedAt = new Date(now - 3_600_000).toISOString();
      const lesson = await tx.lessonInstance.create({ data:{
        teacherId:teacher.id, studentId:learner.id, templateId:template.id, startsAt:new Date(issuedAt),
        homework:{ create:{ taskIds:[task.id] } },
        live:{ [homeworkBatchKey]:[{ id:issuedAt, issuedAt, taskIds:[task.id] }] },
      } });
      const answer = await tx.answer.create({ data:{
        lessonInstanceId:lesson.id, studentId:learner.id, taskId:task.id,
        payload:{ val:{ "0:1":"a" } },
      } });
      const options = { userId:student.id, now, earlierThan:new Date(now), limit:2 as const, excludedKeys:new Set<string>() };
      const [choice] = await readPracticeChoices(tx, options);
      assert.equal(choice?.target.taskId, task.id);
      assert.deepEqual(choice.items, [2,3]);
      assert.match(choice.href, /[?&]item=2#/);
      assert.deepEqual(await readPracticeChoices(tx, { ...options, userId:other.id }), []);
      assert.deepEqual(await readPracticeChoices(tx, { ...options, userId:teacher.id }), []);
      assert.deepEqual(await readPracticeChoices(tx, { ...options, sourceLessonId:lesson.id }), []);
      assert.deepEqual(await readPracticeChoices(tx, { ...options, sessionStartedAt:Date.parse(issuedAt) }), []);
      await tx.answer.update({ where:{ id:answer.id }, data:{ payload:{ val:{ "0:1":"a", "1:1":"the" } } } });
      const [updated] = await readPracticeChoices(tx, options);
      assert.match(updated.href, /[?&]item=3#/);
      assert.notEqual(updated.progressVersion, choice.progressVersion);
      const destination = await resolvePracticeChoice(tx, student.id, choice.target, 2, now);
      assert.match(destination?.href ?? "", /[?&]item=3#/);
      assert.equal(await resolvePracticeChoice(tx, other.id, choice.target, 2, now), null);
      assert.equal(await resolvePracticeChoice(tx, student.id, { ...choice.target, version:"old" }, 2, now), null);
      await tx.lessonInstance.update({where:{id:lesson.id},data:{live:{}}});
      const [legacy] = await readPracticeChoices(tx,options);
      assert.equal(legacy.issuedAt,undefined);
      const after = {...options,sessionStartedAt:now-60000};
      assert.deepEqual(await readPracticeChoices(tx,after),[]);
      assert.deepEqual(await readPracticeChoices(tx,{...after,resume:choice.target}),[]);
      assert.deepEqual(await readPracticeChoices(tx,{...after,resume:{...legacy.target,version:"wrong"}}),[]);
      assert.equal((await readPracticeChoices(tx,{...after,resume:legacy.target}))[0]?.target.taskId,task.id);
      await tx.homework.update({ where:{ lessonInstanceId:lesson.id }, data:{ removedTaskIds:[task.id] } });
      assert.deepEqual(await readPracticeChoices(tx, options), []);
      assert.equal(await resolvePracticeChoice(tx, student.id, choice.target, 2, now), null);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

main().then(() => console.log("Session practice candidate checks passed"))
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => db.$disconnect());
