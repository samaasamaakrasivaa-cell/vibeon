import assert from "node:assert/strict";
import test from "node:test";
import type { StepInfo } from "../src/lib/homework-progress";
import { actionRequirements } from "../src/lib/tasks/action-requirements";
import { addPracticeDeferral, canOfferPracticeHelp, nextPracticeOccasion, practiceAfterHomework, practiceChoices, recentSessionEnd, waitingPracticeLimit } from "../src/lib/study/session-practice";

test("waiting window compares milliseconds before display rounding", () => {
  const startsAt = 50 * 60_000;
  for (const [seconds, limit] of [[1801, 0], [1800, 4], [600, 4], [599, 2], [420, 2], [300, 2], [299, 0], [180, 0], [0, 0]]) {
    assert.equal(waitingPracticeLimit(startsAt, startsAt - seconds * 1000), limit, String(seconds));
  }
});

test("only a fresh confirmed session end can trigger practice", () => {
  const endedAt = 60_000;
  assert.equal(recentSessionEnd(endedAt, endedAt - 1), false);
  assert.equal(recentSessionEnd(endedAt, endedAt), true);
  assert.equal(recentSessionEnd(endedAt, endedAt + 60_000), true);
  assert.equal(recentSessionEnd(endedAt, endedAt + 60_001), false);
});

function candidate(key: string, priority: StepInfo["priority"] = "essential", filled = 8) {
  const task = { id:key, type:"translate", content:"", options:{} };
  const missing = filled === 8 ? [3, 9] : [1, 2, 4, 5, 6, 8, 10];
  const step: StepInfo = { id:key, type:task.type, priority, phase:"incomplete", action:"fill",
    filled, count:10, missing, line:0, generation:0, help:false };
  return { key, options:task.options, step:{ ...step, requirements:actionRequirements(task, step) } };
}

test("prioritises required nearly complete work and yields bounded unique targets", () => {
  const first = candidate("a");
  const longer = candidate("b", "essential", 3);
  const optional = candidate("c", "extra");
  const other = candidate("d", "recommended");
  const restricted = {...candidate("e"), options:{limitSec:30}};
  const content = [restricted, optional, longer, first, other, first];
  const choices = practiceChoices(content, 2, new Set());
  assert.deepEqual(choices.map(c => c.key), ["a", "b", "d"]);
  assert.deepEqual(choices[0].items, [3, 9]);
  assert.deepEqual(choices[1].items, [1, 2]);
  assert.deepEqual(practiceChoices(content, 2, new Set(["a", "b"])).map(c => c.key), ["d", "c"]);
});

test("repeat deferrals require distinct local days and help waits at least 24 hours", () => {
  const monday = Date.parse("2026-12-21T02:00:00Z");
  const wednesday = Date.parse("2026-12-23T02:00:00Z");
  const thursday = Date.parse("2026-12-24T02:00:00Z");
  const first = addPracticeDeferral(undefined, "current", "UTC", monday);
  const sameDay = addPracticeDeferral(first, "current", "America/New_York", monday + 12 * 60 * 60_000);
  assert.deepEqual(sameDay.days, [monday]);
  const second = addPracticeDeferral(sameDay, "current", "America/New_York", wednesday);
  assert.deepEqual(second.days, [monday, wednesday]);
  assert.equal(canOfferPracticeHelp(second, "current", thursday - 1), false);
  assert.equal(canOfferPracticeHelp(second, "current", thursday), true);
  assert.equal(canOfferPracticeHelp({ ...second, helpShownAt:thursday }, "current", thursday), false);
});

test("progress or a new assignment version clears the signal, as does history expiry", () => {
  const monday = Date.parse("2026-12-21T02:00:00Z");
  const day = 24 * 60 * 60_000;
  const first = addPracticeDeferral(undefined, "before", "UTC", monday);
  const second = addPracticeDeferral(first, "before", "UTC", monday + 2 * day);
  assert.equal(canOfferPracticeHelp(second, "after", monday + 3 * day), false);
  assert.deepEqual(addPracticeDeferral(second, "after", "UTC", monday + 3 * day).days, [monday + 3 * day]);
  assert.equal(canOfferPracticeHelp(second, "before", monday + 14 * day + 1), false);
});

test("the session-end trigger wins, with a single active offer, a cooldown and a daily cap", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  const minute = 60_000;
  const options = {
    mode:"often" as const, now, timeZone:"UTC", nextLessonAt:now + 5 * minute,
    occasions:[
      { key:"homework", reason:"homeworkCompleted" as const, validUntil:now + minute },
      { key:"waiting", reason:"waiting" as const, validUntil:now + minute },
      { key:"ended", reason:"sessionEnded" as const, validUntil:now + minute },
    ],
    impressions:[],
  };
  assert.equal(nextPracticeOccasion(options)?.key, "ended");
  assert.equal(nextPracticeOccasion({ ...options, nextLessonAt: now + 5 * minute - 1 }), null);
  const earlier = { key:"ended", at:now - 15 * minute, visibleUntil:now - 1 };
  assert.equal(nextPracticeOccasion({ ...options, impressions:[earlier] })?.key, "waiting");
  assert.equal(nextPracticeOccasion({ ...options, impressions:[{ ...earlier, visibleUntil:now }] }), null);
  assert.equal(nextPracticeOccasion({ ...options, impressions:[{ ...earlier, at:earlier.at + 1 }] }), null);
  assert.equal(nextPracticeOccasion({ ...options, impressions:[earlier,
    { ...earlier,key:"previous-1" }, { ...earlier,key:"previous-2" },
  ] }), null);
});

test("practising again requires a confirmed homework transition without skipped answers", () => {
  const before = { essentialReady:false, remainingAll:1, skipped:0, needs:0 };
  const after = { ...before, essentialReady:true, remainingAll:0 };
  assert.equal(practiceAfterHomework(before, before, "autoSave", false), null);
  assert.equal(practiceAfterHomework(before, after, "other", false), null);
  assert.equal(practiceAfterHomework(before, after, "autoSave", true), null);
  assert.equal(practiceAfterHomework(before, { ...after, skipped:1 }, "autoSave", false), null);
  assert.equal(practiceAfterHomework(before, { ...after, needs:1 }, "autoSave", false), null);
  assert.equal(practiceAfterHomework(before, { ...before, needs:1 }, "submit", false), null);
  assert.equal(practiceAfterHomework(before, { ...after, needs:1 }, "submit", false), "sent");
  assert.equal(practiceAfterHomework(before, after, "autoSave", false), "ready");
  assert.equal(practiceAfterHomework(before, { ...after, remainingAll:3 }, "autoSave", false), "minimum");
});

test("Russian time and phrase copy distinguishes all plural classes", async () => {
  const { practiceTitle, sessionPracticeCopy } = await import("../src/lib/study/session-practice-copy");
  const input = {
    moment:"waiting" as const, type:"translate", action:"fill" as const, topic:"Артикли", optional:false,
  };
  assert.deepEqual([1, 2, 5, 11, 21].map(n => practiceTitle("waiting", "ru", n)), [
    "До урока ещё целая 1 минута", "До урока ещё целых 2 минуты", "До урока ещё целых 5 минут", "До урока ещё целых 11 минут", "До урока ещё целая 21 минута",
  ]);
  assert.deepEqual([1, 2, 5, 11, 21].map(n => sessionPracticeCopy("ru", { ...input, selected:n, missing:n }).detail.replace(". Успеем?", "")), [
    "Артикли · Осталась 1 фраза", "Артикли · Осталось 2 фразы", "Артикли · Осталось 5 фраз",
    "Артикли · Осталось 11 фраз", "Артикли · Осталась 21 фраза",
  ]);
  assert.equal(sessionPracticeCopy("en", { ...input, topic:"Articles", selected:2, missing:7 }).detail, "Articles · Try 2 phrases");
});

test("the teacher sets a cap per active learner, with no automatic escalation", async () => {
  const { practiceMode, withinPracticeLimit } = await import("../src/lib/study/practice-frequency");
  const notify = { practiceFrequencyV1:{teacherId:"teacher",studentId:"a",mode:"often"} };
  assert.equal(practiceMode(null, "teacher", "a"), "gentle");
  assert.equal(practiceMode(notify, "teacher", "b"), "gentle");
  assert.equal(practiceMode(notify, "other", "a"), "gentle");
  assert.equal(practiceMode(notify, "teacher", "a"), "often");
  const day = 86400000;
  const now = Date.parse("2026-12-21T00:05:00Z");
  const recent = [{at:now - day}, {at:now - 7*day + 1}];
  assert.equal(withinPracticeLimit("off", [], now, "UTC"), false);
  assert.equal(withinPracticeLimit("gentle", recent, now, "UTC"), false);
  assert.equal(withinPracticeLimit("gentle", recent, now + 1, "UTC"), true);
  assert.equal(withinPracticeLimit("daily", [{at:now-3600000}], now, "UTC"), true);
  assert.equal(withinPracticeLimit("daily", [{at:now-3600000}], now, "Europe/Moscow"), false);
  assert.equal(withinPracticeLimit("often", [{at:now-3600000}], now, "Europe/Moscow"), true);
});

test("motivation varies with the real assignment, local issue date and next action", async () => {
  const { sessionPracticeCopy } = await import("../src/lib/study/session-practice-copy");
  const input = {
    moment:"waiting" as const, type:"gap", action:"fill" as const, topic:"Артикли", optional:false,
    selected:2, missing:2, filled:8, count:10, issuedAt:Date.parse("2026-12-17T22:00Z"), timeZone:"Europe/Moscow", minutes:7,
  };
  const options = [0,1,2].map(variant=>sessionPracticeCopy("ru",{...input,variant}));
  assert.equal(new Set(options.map(o=>o.motivation)).size,3);
  assert.match(options[0].detail,/18\sдекабря.*две фразы/);
  assert.match(options[2].detail,/8 из\s10/);
  assert.equal(options[0].title,"До урока ещё целых 7 минут");
  assert.equal(options[0].secondary,"Другое задание");
  assert.equal(options[0].later,"Сделаю позже");
  const part = sessionPracticeCopy("ru",{...input, missing:7,filled:3});
  assert.doesNotMatch(part.detail,/осталось 2/i);
  assert.doesNotMatch(part.motivation,/закончим домашку/i);
  assert.match(sessionPracticeCopy("ru",{...input,action:"check"}).motivation,/проверить/);
  assert.match(sessionPracticeCopy("en",{...input,topic:"Articles"}).detail,/18\sDecember/);
  assert.match(sessionPracticeCopy("ru",{...input,optional:true}).detail,/По желанию/);
});

test("returning after class names the remaining task without promising completion", async () => {
  const { sessionPracticeCopy } = await import("../src/lib/study/session-practice-copy");
  const input = {moment:"resume",topic:"Артикли",type:"gap",issuedAt:Date.UTC(2026,11,18,12),
    timeZone:"Europe/Moscow",action:"fill",selected:1,missing:1,optional:false} as const;
  const ru = sessionPracticeCopy("ru",input);
  assert.match(ru.detail,/18\sдекабря осталась всего одна фраза с артиклями/);
  assert.equal(ru.primary,"Продолжить");
  assert.equal(ru.secondary,"");
  assert.match(sessionPracticeCopy("ru",{...input,missing:6}).detail,/Для начала/);
  assert.match(sessionPracticeCopy("ru",{...input,optional:true}).detail,/По желанию/);
  assert.equal(sessionPracticeCopy("ru",{...input,action:"check"}).primary,"К проверке");
  assert.equal(sessionPracticeCopy("en",{...input,action:"submit"}).primary,"Go to draft");
  assert.equal(sessionPracticeCopy("en",input).primary,"Continue");
});
