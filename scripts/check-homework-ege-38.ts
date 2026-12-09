import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import {
  ege38Communication, ege38Language, ege38Organization, ege38Result, ege38Rows, ege38Volume, type Ege38Condition,
} from "../src/lib/ege-writing-38";
import {
  acceptedEge38Language, ege38AssessmentMessages, insufficientEge38, parseEge38Assessment,
} from "../src/lib/homework-ege-assessment";
import { suggestWritingEdits } from "../src/lib/homework-writing-ai";
import { changeWritingHomework, loadWritingHomework, startHomeworkEge38, writingView } from "../src/lib/homework-writing-server";
import type { WritingFeedback } from "../src/lib/homework-writing";

const condition = {
  variant: "38.1", text: "38.1 You are doing a project on how to improve Planet Z libraries. You found survey data and should comment on it.\n"
    + "The survey question: What should libraries prioritise? Choose one option.\n"
    + "Use the following plan:\n– make an opening statement on the subject of the project;\n– select and report two or three facts;\n"
    + "– make comparisons and give comments;\n– outline a possible problem and suggest a solution;\n– conclude with your opinion and reasons.",
  data: "Opening hours — 52%\nStudy spaces — 30%\nFiction collection — 18%",
} satisfies Ege38Condition;
const answer = ("However the synthetic library is useful. I has facts on the enviroment. "
  + "The survey has different responses and this paragraph explains them with a simple illustration. ").repeat(7).trim();
const feedback: WritingFeedback = { correct: false, fields: { text: { text: answer, spans: [
  { start: 0, end: 11, kind: "punctuation", note: "PRIVATE_TEACHER_CANARY", replacement: "However, the" },
] } } };

function core() {
  assert.equal(ege38Rows(condition)?.length, 3);
  assert.equal(ege38Rows({ ...condition, data: "Opening hours — 101%\nStudy spaces — 13%" }), null);
  const word = (n: number) => "one ".repeat(n).trim();
  assert.equal(ege38Volume(word(179)).volume, "short");
  assert.equal(ege38Volume(word(180)).volume, "whole");
  assert.equal(ege38Volume(word(275)).evaluatedWords, 275);
  assert.equal(ege38Volume(word(276)).evaluatedWords, 250);
  assert.equal(ege38Volume("can't 126 204 25 % English-speaking he / she").words, 5);
  assert.equal(insufficientEge38(word(179))?.total, 0);
  assert.equal(ege38Result({ k1: 0, k2: 3, k3: 3, k4: 3, k5: 2 }).total, 0);
  assert.equal(ege38Result({ k1: 3, k2: 0, k3: 3, k4: 3, k5: 2 }).total, 11);
  assert.equal(ege38Communication(["full", "full", "full", "full", "partial"], 1), 3);
  assert.equal(ege38Communication(["full", "full", "full", "partial", "partial"], 0), 2);
  assert.equal(ege38Communication(["full", "full", "full", "missing", "missing"], 0), 1);
  assert.equal(ege38Organization(1, { intro: false, conclusion: true, plan: true, paragraphs: true }), 1);
  const adequate = { grammar: "adequate", vocabulary: "adequate" } as const;
  assert.equal(ege38Language(3, 5, 1, 1, adequate).k4, 2);
  assert.equal(ege38Language(2, 4, 1, 1, adequate).k3, 1);
  assert.equal(ege38Language(0, 0, 4, 1, adequate).k5, 1);
  assert.match(ege38Language(0, 0, 4, 1, adequate).ambiguity!, /ФИПИ 2027/u);
  assert.equal(ege38Language(0, 0, 5, 0, adequate).k5, 0);
  assert.equal(acceptedEge38Language(answer, 6, feedback).counts.punctuation, 0);
  assert.equal(acceptedEge38Language(answer, answer.length, feedback).counts.punctuation, 1);
  const input = ege38AssessmentMessages(answer + " Test Learner.", condition, feedback, ["Test Learner"])!;
  assert.doesNotMatch(JSON.stringify(input.payload), /PRIVATE_TEACHER_CANARY|Test Learner/u);
  const validQuote = "the synthetic library";
  const comment = { text: "A grounded explanation.", quotes: [validQuote] };
  const draft = { aspects: Array(5).fill({ status: "full", quote: validQuote, note: "Synthetic evidence." }), style: [],
    structure: { intro: true, conclusion: true, plan: true, paragraphs: true }, organization: [], ranges: adequate,
    comments: { k1: comment, k2: comment, k3: comment, k4: comment, k5: comment } };
  assert.equal(parseEge38Assessment(draft, input).total, 14);
  assert.throws(() => parseEge38Assessment({ ...draft, aspects: [] }, input));
  assert.throws(() => parseEge38Assessment({ ...draft, comments: { ...draft.comments,
    k2: { ...comment, quotes: ["That was never written."] } } }, input), /unverified evidence/u);
}

async function database() {
  const local = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(local.hostname), "Isolated fixture database required");
  assert.equal(process.env.AI_PROVIDER, "mock");
  const tag = randomUUID();
  const teacher = await db.user.create({ data: { name: "Synthetic teacher", email: `${tag}-t@example.test`, role: "TEACHER", teacherProfile: { create: {} } } });
  const actorIds = [teacher.id];
  try {
    const course = await db.course.create({ data: { teacherId: teacher.id, title: "Synthetic EGE writing" } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: "Synthetic EGE writing" } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: "Synthetic EGE writing" } });
    const task = await db.task.create({ data: { templateId: template.id, type: "essay", title: "EGE 38.1", order: 0, section: "homework", content: condition.text } });
    const ids = await Promise.all([0, 1].map(async (n) => {
      const pupil = await db.user.create({ data: { name: `Synthetic pupil ${n}`, email: `${tag}-${n}@example.test`, role: "STUDENT" } });
      actorIds.push(pupil.id);
      const student = await db.student.create({ data: { userId: pupil.id, teacherId: teacher.id, name: pupil.name, status: "ACTIVE" } });
      const lesson = await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: student.id, templateId: template.id,
        startsAt: new Date(), status: "DONE", finishedAt: new Date(), homework: { create: { taskIds: [task.id], manual: true } } } });
      await db.answer.create({ data: { lessonInstanceId: lesson.id, studentId: student.id, taskId: task.id, payload: { text: answer }, status: "NEEDS_REVIEW" } });
      return { pupil, student, lesson };
    }));
    const [a, b] = ids;
    const taskId = task.id;
    const view = async (item = a, staff = false) => writingView((await loadWritingHomework(db, item.lesson.id, staff ? teacher : item.pupil))!, staff);
    const credentials = async () => {
      const { version, answerKey, batchId } = await view(a, true);
      return { version, answerKey, batchId };
    };
    const generated = await suggestWritingEdits({ text: answer }, teacher.id, [], "ru", true);
    assert.ok(generated.text.some(({ kind }) => kind === "punctuation"));
    assert.ok(generated.text.some(({ kind }) => kind === "spelling"));
    assert.ok(generated.text.some(({ kind }) => kind === "grammar"));
    assert.equal(await loadWritingHomework(db, b.lesson.id, a.pupil), null);
    const language = { type: "publishLanguage" as const, taskId, feedback, ...await credentials() };
    assert.equal((await changeWritingHomework(a.lesson.id, a.pupil, language)).status, 403);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, language)).status, 200);
    assert.equal((await view()).tasks[0].published?.fields.text.spans[0].kind, "punctuation");
    assert.equal((await view()).tasks[0].state, undefined);
    const assessment = { type: "assessEge38" as const, taskId, condition, ...await credentials() };
    assert.equal((await startHomeworkEge38(a.lesson.id, teacher, { ...assessment, condition: { ...condition, data: "" } })).status, 422);
    const race = await Promise.all([startHomeworkEge38(a.lesson.id, teacher, assessment), startHomeworkEge38(a.lesson.id, teacher, assessment)]);
    assert.deepEqual(race.map(({ status }) => status).sort(), [200, 409]);
    const draft = (await view(a, true)).tasks[0].ege38?.draft;
    assert.ok(draft);
    assert.equal((await view()).tasks[0].ege38?.draft, undefined);
    assert.equal((await view()).tasks[0].ege38?.published, undefined);
    assert.equal((await view(b)).tasks[0].ege38, undefined);
    const approval = { type: "publishEge38" as const, taskId, assessmentId: draft.id, marks: { ...draft.marks, k3: 2 }, comments: draft.comments, ...await credentials() };
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, approval)).status, 200);
    assert.equal((await view()).tasks[0].ege38?.published?.total, 13);
    const review = { type: "return" as const, feedback: { [taskId]: feedback }, allowMissing: true, ...await credentials() };
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, review)).status, 200);
    assert.equal((await view()).tasks[0].ege38?.published?.total, 13);
    const revise = { type: "revision" as const, taskId, submit: true, values: { text: answer }, ...await credentials() };
    assert.equal((await changeWritingHomework(a.lesson.id, a.pupil, revise)).status, 200);
    const after = (await view()).tasks[0];
    assert.equal(after.ege38, undefined);
    assert.equal(after.attempts[0].ege38?.total, 13);
    assert.equal((await changeWritingHomework(a.lesson.id, teacher, { ...approval, ...await credentials() })).status, 409);
  } finally { await db.user.deleteMany({ where: { id: { in: actorIds } } }); }
}

core();
database().then(() => console.log("EGE Writing 38: rule bounds, evidence, approved language, group isolation, publication and identical resubmission passed."))
  .catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
