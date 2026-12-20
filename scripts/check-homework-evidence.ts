// Run against a disposable migrated loopback PostgreSQL and a local instance using the same DB.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { loadHomeworkEvidence, recordHomeworkActions } from "../src/lib/homework-evidence";
import { loadWritingHomework } from "../src/lib/homework-writing-server";
import { publicClassState } from "../src/lib/class/public-state";
import { homeworkFor } from "../src/lib/homework";

async function main() {
  const base = new URL(process.env.APP_URL!);
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(base.hostname, "127.0.0.1");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.search, "");
  assert.match(url.pathname, /^\/(test_hw\w*|homework_synthetic)$/);
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  const people: string[] = [];
  async function person(name: string, teacher = false) {
    const token = randomUUID();
    const user = await db.user.create({ data: {
      name, email: randomUUID() + "@example.invalid", role: teacher ? "TEACHER" : "STUDENT",
      sessions: { create: { tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now()+3600000) } },
      ...(teacher ? { teacherProfile: { create: { trialUntil: new Date(Date.now()+86400000) } } } : {}),
    } });
    people.push(user.id);
    async function post(path: string, data: object, status = 200) {
      const result = await fetch(base.origin + path, { method: "POST", redirect: "error",
        headers: { cookie: "vo_session=" + token, origin: base.origin, ...(data instanceof FormData ? {} : { "content-type": "application/json" }) },
        body: data instanceof FormData ? data : JSON.stringify(data) });
      assert.equal(result.status, status, path + " " + (data as { type?: string }).type + ": " + result.status);
      return result.json();
    }
    return { user, post };
  }

  try {
    const teacher = await person("Teacher", true), other = await person("Other", true);
    const a = await person("One"), b = await person("Two");
    const teacherId = teacher.user.id, slotId = randomUUID();
    const group = await db.group.create({ data: { teacherId, title: "Synthetic" } });
    const course = await db.course.create({ data: { teacherId, title: "Course" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Unit" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Lesson" } });
    async function lesson(userId: string) {
      const student = await db.student.create({ data: { userId, teacherId, name: "Synthetic", status: "ACTIVE",
        groups: { create: { groupId: group.id } } } });
      return db.lessonInstance.create({ data: { teacherId, studentId: student.id, groupId: group.id, slotId,
        templateId: template.id, startsAt: new Date(Date.now()-86400000), status: "DONE" } });
    }
    const x = await lesson(a.user.id), y = await lesson(b.user.id);
    const tasks = await Promise.all(["translate", "transform", "essay", "record", "gap"].map((type, order) =>
      db.task.create({ data: { type, order, title: type, section: "homework", templateId: template.id,
        content: ["A → KeyA\nB → KeyB", "A → KeyA\nB → KeyB", "Write", "Speak", "Try [more]"][order] } })));
    const ids = tasks.map(t => t.id);
    const [translation, rewrite, essay, audio, extra] = ids;
    const act = "/api/class/" + x.id + "/act";
    const read = () => loadHomeworkEvidence(db, teacher.user, [x.id, y.id], x.studentId!);
    const facts = async (id: string) => (await read()).facts.filter(f => f.exerciseId === id);
    const answer = (taskId: string, key: string, value: unknown) => a.post(act, { type: "answer", taskId, key, value, homework: true });
    const submit = (taskId: string, value: string, status = 200) => a.post(act, { type: "hwSubmit", generation: 0, taskId, value }, status);
    const issue = { type: "hw", ids: ids.slice(0, 4), on: true };
    await teacher.post(act, issue);
    await teacher.post(act, issue);
    const [first] = (await read()).issues;
    assert.equal(first.observed, true);
    assert.deepEqual(first.exercises.map(t => t.id), issue.ids);
    assert.equal((await read()).issues.length, 1);
    assert.equal((await loadHomeworkEvidence(db, a.user, [x.id])).issues.length, 0);
    assert.equal((await loadHomeworkEvidence(db, other.user, [x.id])).issues.length, 0);
    assert.equal((await loadHomeworkEvidence(db, teacher.user, [y.id], x.studentId!)).issues.length, 0);
    await teacher.post(act, { type: "hw", taskId: extra, recipient: x.studentId, on: true });
    await teacher.post(act, { type: "hwPriority", lessonId: x.id, studentId: x.studentId,
      selection: [{ id: extra, generation: 0, version: 0, batch: first.seriesId }], priority: "extra" });
    await teacher.post(act, { type: "hwRemove", taskId: extra, recipient: x.studentId });
    await teacher.post(act, { type: "hw", taskId: extra, recipient: x.studentId, on: true });
    const versions = (await read()).issues;
    assert.deepEqual(versions.map(v => v.exercises.length), [4,5,5,4,5]);
    assert.deepEqual(versions[0], first);
    assert.equal(versions.at(-1)?.exercises.at(-1)?.priority, "optional");
    for (const id of [translation, rewrite]) {
      await answer(id, "val", { 0: "KeyA" });
      assert.ok(!(await facts(id)).some(f => f.action === "completed"));
      await Promise.all([answer(id, "checked", true), answer(id, "checked", true)]);
      const done = () => facts(id).then(list => list.filter(f => f.action === "completed").map(f => [f.attempt, f.filled, f.skipped]));
      assert.deepEqual(await done(), [[1,1,1]]);
      await answer(id, "checked", false);
      await answer(id, "val", { 0: "KeyA", 1: "KeyB" });
      await answer(id, "checked", true);
      assert.deepEqual(await done(), [[1,1,1],[2,2,0]]);
    }
    const row = (await homeworkFor({ teacherId }, [x.id]))[0];
    assert.equal(row.needs, 0);
    assert.equal(row.essential.done, 2);
    async function writing(who: typeof a, command: object) {
      const data = (await loadWritingHomework(db, x.id, who.user, { taskId: essay }))!;
      return who.post("/api/homework/" + x.id, { ...command, version: data.work.version, answerKey: data.answerKey, batchId: data.batch?.id });
    }
    await answer(essay, "text", "Private synthetic text");
    await submit(essay, "Private synthetic text");
    for (const text of ["First revision", "Second revision"]) {
      await writing(teacher, { type: "return", only: essay, feedback: {}, allowMissing: true });
      const revision = { type: "revision", taskId: essay, values: { text } };
      await writing(a, { ...revision, submit: false });
      assert.equal((await facts(essay)).at(-1)?.action, "saved");
      await writing(a, { ...revision, submit: true });
    }
    await writing(teacher, { type: "accept", only: essay, feedback: {} });
    assert.deepEqual((await facts(essay)).filter(f => ["returned","resubmitted","accepted"].includes(f.action))
      .map(f => [f.action, f.cycle]), [["returned",1],["resubmitted",2],["returned",2],["resubmitted",3],["accepted",3]]);
    async function upload() {
      const data = new FormData();
      data.set("file", new Blob([new Uint8Array([0x1a,0x45,0xdf,0xa3,0x01])], { type: "audio/webm" }), "voice.webm");
      return (await a.post("/api/class/" + x.id + "/recording/" + audio, data)).recording as string;
    }
    const verdict = (recording: string, ok: boolean) => teacher.post(act,
      { type: "review", taskId: audio, studentId: x.studentId, generation: 0, recording, ok });
    const voice = await upload();
    await submit(audio, voice);
    await verdict(voice, false);
    await upload();
    const second = await upload();
    await submit(audio, voice, 409);
    assert.equal((await facts(audio)).at(-1)?.action, "saved");
    await submit(audio, second);
    assert.ok(!(await facts(audio)).some(f => f.action === "accepted"));
    await verdict(second, true);
    assert.deepEqual((await facts(audio)).filter(f => ["returned","resubmitted","accepted"].includes(f.action))
      .map(f => [f.action,f.attempt,f.cycle]), [["returned",1,1],["resubmitted",3,2],["accepted",3,2]]);
    const before = await read();
    for (const f of before.facts) {
      const edition = before.issues.find(i => i.seriesId === f.seriesId && i.version === f.version);
      assert.ok(edition && edition.issuedAt <= f.at && edition.exercises.some(t => t.id === f.exerciseId && t.generation === f.generation));
    }
    assert.equal(before.issues.at(-1)?.exercises.find(e => e.id === essay)?.planVersion, 2);
    assert.equal(before.issues.at(-1)?.exercises.find(e => e.id === audio)?.planVersion, 1);
    await assert.rejects(db.$transaction(async tx => {
      await recordHomeworkActions(tx, x.id, [{ exerciseId: extra, action: "started" }]);
      throw new Error("rollback");
    }), /rollback/);
    assert.deepEqual(await read(), before);
    const payload = (await db.answer.findFirstOrThrow({ where: { lessonInstanceId: x.id, taskId: audio } })).payload;
    await teacher.post(act, { type: "hwAgain", studentId: x.studentId, taskId: audio, value: payload, generation: 0 });
    assert.equal((await read()).issues.at(-1)?.exercises[0].generation, 1);
    assert.deepEqual((await read()).facts, before.facts);
    const independent = await loadHomeworkEvidence(db, teacher.user, [y.id]);
    assert.equal(independent.issues.length, 1);
    assert.equal(independent.facts.length, 0);
    assert.doesNotMatch(JSON.stringify(await read()), /KeyA|Private synthetic|revision|webm|recording\//);
    const raw = await db.lessonInstance.findUniqueOrThrow({ where: { id: x.id } });
    assert.ok(!Object.hasOwn(publicClassState(raw.live), "homeworkObservationV1"));
    console.log("HTTP group, replay, first skips, revisions, replacement audio, approval, priorities, rollback, private projection passed");
  } finally {
    await db.user.deleteMany({ where: { id: { in: people } } });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => db.$disconnect());
