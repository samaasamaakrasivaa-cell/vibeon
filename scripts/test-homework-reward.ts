import assert from "node:assert/strict";
import test from "node:test";
import { homeworkRewardFromScore, homeworkRewardFromSteps } from "../src/lib/homework-reward";

test("a clean first check earns flames", () => {
  assert.equal(homeworkRewardFromScore(4, 4, false), "great");
  assert.equal(homeworkRewardFromSteps(["ok", "ok", "ok"], false), "great");
});

test("a previous mistake or a few remaining errors earn applause", () => {
  assert.equal(homeworkRewardFromScore(4, 4, true), "good");
  assert.equal(homeworkRewardFromScore(3, 4, false), "good");
  assert.equal(homeworkRewardFromSteps(["ok", "ok", "bad"], false), "good");
});

test("half or fewer correct answers earn a calm smile", () => {
  assert.equal(homeworkRewardFromScore(2, 4, false), "weak");
  assert.equal(homeworkRewardFromScore(0, 3, true), "weak");
  assert.equal(homeworkRewardFromSteps(["bad", "bad", "ok"], false), "weak");
});

test("writing without an automatic score uses the sent mark", () => {
  assert.equal(homeworkRewardFromScore(0, 0, false), "sent");
  assert.equal(homeworkRewardFromSteps(["done", "done"], false), "sent");
  assert.equal(homeworkRewardFromSteps(null, false), "sent");
});
