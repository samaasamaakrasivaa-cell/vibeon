import assert from "node:assert/strict";
import { pinnedLessonDecision } from "../src/lib/class/pinned-lesson";

const view = { templateId: "lesson-a", pinnedAt: 50 };

assert.equal(pinnedLessonDecision(view, { templateId: "lesson-b", pinnedAt: 10 }), "refresh");
assert.equal(pinnedLessonDecision(view, { templateId: "lesson-b", pinnedAt: 60 }), "refresh");
assert.equal(pinnedLessonDecision(view, { templateId: "lesson-b", pinnedAt: "60" }), "refresh");
assert.equal(pinnedLessonDecision(view, { templateId: "lesson-a", pinnedAt: 60 }), "refresh");
assert.equal(pinnedLessonDecision(view, { templateId: "lesson-a", pinnedAt: 40 }), "ignore");
assert.equal(pinnedLessonDecision(view, { templateId: "lesson-a", pinnedAt: 50 }), "current");
assert.equal(pinnedLessonDecision(view, { templateId: null, pinnedAt: 50 }), "refresh");
assert.equal(pinnedLessonDecision({ templateId: null, pinnedAt: 0 }, { templateId: null, pinnedAt: 0 }), "current");
assert.equal(pinnedLessonDecision(view, { templateId: 1, pinnedAt: 80 }), "ignore");
assert.equal(pinnedLessonDecision(view, { templateId: "lesson-a", pinnedAt: 1.5 }), "ignore");

console.log("Pinned lesson: student refresh decision passed.");

import { createHash } from "node:crypto";
import { materialRevision, type MaterialTask } from "../src/lib/class/material-revision";
import { classroomHomework } from "../src/lib/class/homework-template";

const materialA = "1".repeat(64), materialB = "2".repeat(64);
const materialView = { ...view, materialRevision: materialA };
assert.equal(pinnedLessonDecision(materialView, { ...materialView, materialRevision: materialA }), "current");
assert.equal(pinnedLessonDecision(materialView, { ...materialView, materialRevision: materialB }), "refresh");
assert.equal(pinnedLessonDecision(materialView, { ...materialView, pinnedAt: 40, materialRevision: materialB }), "ignore");
assert.equal(pinnedLessonDecision(materialView, { templateId: view.templateId, pinnedAt: view.pinnedAt }), "current", "older endpoint is compatible");
assert.equal(pinnedLessonDecision(materialView, { ...materialView, materialRevision: "invalid" }), "current");

const task = (id: string, extra: Partial<MaterialTask> = {}): MaterialTask => ({
  id, templateId: "lesson-a", section: "lesson", rubricId: "main", type: "gap",
  title: "Complete", content: "Try [one].", options: {}, hidden: false, order: 0, ...extra,
});
const template = { id: "lesson-a", title: "Lesson A", sections: [{ id: "main", title: "Main" }] };
const current = [task("visible"), task("second", { order: 1 }), task("private", { options: { teacherOnly: true }, content: "Private" }),
  task("hidden", { hidden: true, content: "Hidden" }), task("unassigned", { section: "homework" })];
const historical = task("prior-assigned", { templateId: "previous", options: { teacherKey: "Private key", help: { hidden: true, grammar: "Private help" } } });
const anotherHomework = task("other-pupil", { templateId: "previous" });
const selection = classroomHomework({
  manual: true, taskIds: [historical.id], extraTaskIds: [], removedTaskIds: [], wordTraining: [],
  taskOrder: [], teacherComment: null,
}, {}, template.id);
const args = { role: "student" as const, template, tasks: [...current, historical, anotherHomework], assignments: [selection] };
const baseline = materialRevision(args);
const change = (id: string, extra: Partial<MaterialTask>) => args.tasks.map(row => row.id === id ? { ...row, ...extra } : row);
const modify = (id: string, extra: Partial<MaterialTask>) => materialRevision({ ...args, tasks: change(id, extra) });
assert.notEqual(modify("visible", { content: "New [two]." }), baseline);
assert.notEqual(modify("visible", { order: 3 }), baseline);
assert.notEqual(modify("visible", { rubricId: "next" }), baseline);
assert.notEqual(modify("visible", { hidden: true }), baseline);
assert.notEqual(modify("visible", { options: { builderRevision: "replacement" } }), baseline);
assert.equal(modify("visible", { options: { tags: ["tag"] } }), baseline);
assert.notEqual(materialRevision({ ...args, tasks: [...args.tasks, task("added")] }), baseline);
assert.notEqual(materialRevision({ ...args, tasks: args.tasks.filter(row => row.id !== "second") }), baseline);
assert.notEqual(materialRevision({ ...args, template: { ...template, sections: [{ id: "main", title: "Changed section" }] } }), baseline);
assert.notEqual(materialRevision({ ...args, liveHidden: ["visible"] }), baseline);
// A learner's token is unaffected by invisible material/private text or another pupil's earlier assignment.
assert.equal(modify("private", { content: "Different private content" }), baseline);
assert.equal(modify("hidden", { content: "Different hidden content" }), baseline);
assert.equal(modify("unassigned", { content: "Different prepared homework" }), baseline);
assert.equal(modify("other-pupil", { content: "Another pupil's changed assignment" }), baseline);
assert.equal(modify("prior-assigned", { options: { teacherKey: "Other secret", help: { hidden: true, grammar: "Other secret" } } }), baseline);
assert.notEqual(modify("prior-assigned", { content: "Earlier homework edited [two]." }), baseline);
const teacherArgs = { ...args, role: "teacher" as const };
assert.notEqual(materialRevision(teacherArgs), materialRevision({ ...teacherArgs, tasks: change("private", { content: "Different content" }) }));
// The poll's compact SQL hashes and the exact page rows yield identical tokens.
const digests = args.tasks.map(row => {
  if ("content" in row) {
    const { content, ...meta } = row;
    return { ...meta, contentDigest: createHash("sha256").update(content, "utf8").digest("hex") };
  }
  return row;
});
assert.equal(materialRevision({ ...args, tasks: digests }), baseline);
assert.equal(materialRevision({ ...args, tasks: [...args.tasks].reverse() }), baseline, "database row order must not affect fingerprint");
console.log("Material revision: visible content/order/rubric, assignment scope, privacy, no-op tags and SQL/page parity passed.");

import { learnerRoomEvent, expiredRoomCommand } from "../src/lib/class/room-recovery";
import { navigationTime } from "../src/lib/class/navigation";

for (const event of ["writingPublished", "snote", "note", "word", "answer", "review", "retry", "notepoint"]) {
  assert.equal(learnerRoomEvent(event, { sid: "a" }, "a"), true);
  assert.equal(learnerRoomEvent(event, { sid: "b" }, "a"), false);
  assert.equal(learnerRoomEvent(event, {}, "a"), false);
}
assert.equal(learnerRoomEvent("note", { who: "teacher" }, "a"), true);
assert.equal(learnerRoomEvent("notepoint", { sid: null }, "a"), true);
assert.equal(learnerRoomEvent("classPosition", { sid: "a" }, "a"), false);
assert.equal(learnerRoomEvent("presence", {}, "a"), true);
const command = navigationTime({ spotlight: { at: 500 }, classNavigation: { at: 900, tab: "lesson", rubricId: "r1", templateId: "lesson-a" } });
assert.equal(command, 900);
assert.equal(expiredRoomCommand(command, 60_900), false);
assert.equal(expiredRoomCommand(command, 60_901), true);
console.log("Room recovery: wire isolation and command expiry passed.");

import { decodeReport, range } from "../src/lib/class/room-signals";
assert.equal(decodeReport(JSON.stringify(["abcdef123456", "", [[1, 200, 0, 0, "unexpected"]]])), undefined);
assert.equal(range("2026-12-27", "09:20", "09:30", Date.parse("2026-12-27T07:00Z"))?.from,
  Date.parse("2026-12-27T06:20Z"));

assert.equal(learnerRoomEvent("answer", { sid: "a", key: "corr" }, "a"), false);
assert.equal(learnerRoomEvent("answer", { sid: "a", key: "corrSent" }, "a"), true);
