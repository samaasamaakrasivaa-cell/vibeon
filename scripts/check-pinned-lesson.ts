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
