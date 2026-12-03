import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const database = new URL(process.env.DATABASE_URL ?? "");
assert.equal(database.hostname, "127.0.0.1");
assert.equal(database.searchParams.get("schema"), "assignment_219");

const require = createRequire(import.meta.url);
function stub(module: string, exports: unknown) {
  require.cache[require.resolve(module)] = { exports } as NodeModule;
}
let actor: { id: string; role: string; email: string };
stub("next/cache", { revalidatePath() {} });
stub("../src/lib/auth/session", {
  requireUser: async (role: string) => { assert.equal(role, actor.role); return actor; },
});
stub("../src/lib/i18n/server", { getT: async () => ({ t: (key: string) => key }) });
const { db } = require("../src/lib/db") as typeof import("../src/lib/db");
stub("../src/lib/notify", {
  notify: (data: { userId: string; kind: string; title: string; link: string }) => db.notification.create({ data }),
});
const { assignTest, cancelTestAssignment, submitTest } = require("../src/lib/roadmap/actions") as typeof import("../src/lib/roadmap/actions");
const { assignPlacement } = require("../src/lib/placement/actions") as typeof import("../src/lib/placement/actions");

async function main() {
  const user = (role: "TEACHER" | "STUDENT") => db.user.create({ data: {
    email: `${randomUUID()}@example.invalid`, role, name: "Synthetic",
    ...(role === "TEACHER" ? { teacherProfile: { create: {} } } : {}),
  } });
  const teacher = await user("TEACHER"), outsider = await user("TEACHER"), pupil = await user("STUDENT");
  try {
    actor = teacher;
    const student = await db.student.create({ data: { name: "Synthetic", userId: pupil.id, teacherId: teacher.id, level: "B1" } });
    const roadmap = await db.roadmap.create({ data: { studentId: student.id, type: "ge", goal: "B2", approvedAt: new Date(),
      stages: [{ lvl: "B1", title: "First stage", hours: 10, points: [] }],
    } });
    const entry = await db.checkpoint.create({ data: { studentId: student.id, roadmapId: roadmap.id, kind: "entry",
      source: "placement", status: "done", level: "B1", takenAt: new Date(), results: { skills: { grammar: 80 } },
    } });
    const report = await db.placementAttempt.create({ data: { teacherId: teacher.id, studentId: student.id,
      checkpointId: entry.id, mode: "student", status: "reviewed", token: randomUUID(), review: { report: { sent: true } },
    } });
    assert.equal((await assignTest(student.id, "slice", 9, roadmap.id)).ok, false);
    assert.equal(await db.notification.count({ where: { userId: pupil.id } }), 0);
    const slices = await Promise.all([assignTest(student.id, "slice", 0, roadmap.id), assignTest(student.id, "slice", 0, roadmap.id)]);
    assert.equal(slices.filter((result) => result.ok).length, 1);
    const slice = slices.find((result) => result.ok)!;
    assert.ok(slice.id);
    const link = `/student/test/${slice.id}`;
    assert.equal(await db.notification.count({ where: { userId: pupil.id, link } }), 1);
    actor = outsider;
    assert.equal((await cancelTestAssignment(slice.id)).ok, false);
    actor = teacher;
    assert.equal((await cancelTestAssignment(entry.id)).ok, false);
    assert.equal((await cancelTestAssignment(slice.id)).ok, true);
    assert.equal(await db.checkpoint.findUnique({ where: { id: slice.id } }), null);
    assert.ok((await db.notification.findFirst({ where: { userId: pupil.id, link } }))?.doneAt);
    actor = pupil;
    assert.equal((await submitTest(slice.id, {}, "")).ok, false);
    actor = teacher;
    const replacement = await assignTest(student.id, "slice", 0, roadmap.id);
    assert.ok(replacement.ok && replacement.id);
    actor = pupil;
    const submit = submitTest(replacement.id, {}, "");
    actor = teacher;
    const [submission, withdrawal] = await Promise.all([submit, cancelTestAssignment(replacement.id)]);
    assert.notEqual(submission.ok, withdrawal.ok);
    const remaining = await db.checkpoint.findUnique({ where: { id: replacement.id } });
    assert.equal(remaining?.status, submission.ok ? "done" : undefined);

    const full = await assignPlacement(student.id, null, "adult", null);
    assert.ok(full.ok && full.id);
    assert.equal((await assignPlacement(student.id, null, "adult", ["core"])).ok, false);
    assert.equal((await cancelTestAssignment(full.id)).ok, true);
    assert.equal(await db.placementAttempt.findUnique({ where: { checkpointId: full.id } }), null);
    const grammar = await assignPlacement(student.id, null, "adult", ["core"]);
    assert.ok(grammar.ok && grammar.id);
    const started = await db.placementAttempt.update({ where: { checkpointId: grammar.id }, data: { status: "active", startedAt: new Date() } });
    assert.equal((await cancelTestAssignment(grammar.id)).ok, false);
    assert.deepEqual(await db.placementAttempt.findUnique({ where: { id: started.id } }), started);
    assert.deepEqual(await db.placementAttempt.findUnique({ where: { id: report.id } }), report);
    assert.deepEqual(await db.checkpoint.findUnique({ where: { id: entry.id } }), entry);
    assert.deepEqual(await db.roadmap.findUnique({ where: { id: roadmap.id } }), roadmap);
    console.log("PASS assignment, duplicate, withdrawal, reassignment, old link, owned access, and preserved roadmap and Placement history");
  } finally {
    await db.user.deleteMany({ where: { id: { in: [teacher.id, outsider.id, pupil.id] } } });
  }
}

void main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
