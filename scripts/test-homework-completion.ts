import { draftWriting } from "../src/lib/class/lesson-writing";
import test from "node:test";
import assert from "node:assert/strict";
import { describeHomework, homeworkUrl, orderedActions, describeAction } from "../src/lib/homework-progress";
import { deadlines } from "../src/lib/homework-stats";
import { ALL_TYPES, SAMPLE, TYPES } from "../src/lib/tasks/catalog";
import { parseImport } from "../src/lib/tasks/import-json";
import { homeworkHints } from "../src/lib/homework-self-check";
import { homeworkTaskDone } from "../src/lib/homework-review";
import { teacherCanGradeWriting, withoutHomeworkDraft, writingHasCountedGrammar } from "../src/lib/homework-writing";
import { milestonesKey } from "../src/lib/homework-milestones";
import { autoTarget, currentDue, sameAttempt } from "../src/lib/homework-notices";
import { ege38Source } from "../src/lib/homework-writing-publication";
import { arrowErrorRowVisible, arrowKeyTexts, arrowRowDecision, currentCorrection, isHomeworkArrow } from "../src/lib/homework-arrow";

const task = (type:string, content="One", options={})=>({id:"ex",type,content,options});
for (const type of ALL_TYPES.filter(t=>TYPES[t].checkable)) test("Self check "+type,()=>{
  const t=task(type,SAMPLE[type] ?? "Apple — Fruit");
  assert.equal(homeworkTaskDone(t,{}),false);
  assert.equal(homeworkTaskDone(t,{checked:true}),true);
  assert.equal(homeworkTaskDone(t,{checked:true,hwDraft:true}),false);
  assert.equal(homeworkTaskDone({...t,options:{checkMode:"instant"}},{checked:true}),false);
  assert.ok(homeworkHints(t,{checked:true}).some(h=>h.skipped));
});
for (const type of ["translate","transform"]) test("A02 A03 B01 "+type,()=>{
  const t=task(type,Array.from({length:20},(_,i)=>"Q"+i+" → A"+i).join("\n"));
  const val=Object.fromEntries(Array.from({length:20},(_,i)=>[i,i===6?"  ":"A"+i]));
  const s=describeHomework(t,{val});
  assert.equal(s.phase,"incomplete");assert.equal(s.filled,19);assert.deepEqual(s.missing,[7]);
  assert.match(homeworkUrl("lesson",s),/item=7#task-ex/);
  assert.equal(describeHomework(t,{val,checked:true}).phase,"completed");
  assert.deepEqual(homeworkHints(t,{val,checked:true}),[{index:6,skipped:true,text:"A6"}]);
  val[6]="A6";
  assert.equal(describeHomework(t,{val}).action,"check");
  assert.equal(describeHomework(task(type,"A → Key\nB"),{val:{0:"Key"},checked:true}).phase,"incomplete");
});
test("Filled writing can be graded before the student submits", () => {
  const essay = task("essay");
  assert.equal(teacherCanGradeWriting(essay, { text: "Hello there", hwDraft: true }), true);
  assert.equal(teacherCanGradeWriting(essay, { text: "  ", hwDraft: true }), false);
  assert.equal(teacherCanGradeWriting(essay, { hwDraft: true }), false);
  assert.equal(homeworkTaskDone(essay, { text: "Hello there", hwDraft: true }), false);
  assert.equal(teacherCanGradeWriting(task("record"), { text: "Hello", hwDraft: true }), false);
  const open = task("open", "a\nb");
  assert.equal(teacherCanGradeWriting(open, { val: { 0: "one", 1: "two" }, hwDraft: true }), true);
  assert.equal(teacherCanGradeWriting(open, { val: { 0: "one", 1: "" }, hwDraft: true }), false);
  assert.deepEqual(withoutHomeworkDraft({ text: "Hello there", hwDraft: true }), { text: "Hello there" });
  assert.equal(withoutHomeworkDraft({ text: "Hello there" }), undefined);
});
test("Criteria stay available when a filled essay has no grammar errors", () => {
  const essay = { id: "essay", type: "essay", content: "Write" };
  const work = { version: 1, exercises: {} };
  const draft = { id: "a", attempts: 0, status: "DRAFT", payload: { text: "A complete essay.", hwDraft: true } };
  const source = ege38Source(work, essay, draft);
  assert.ok(source);
  assert.equal(ege38Source(work, essay, { ...draft, status: "NEEDS_REVIEW" }), source);
  assert.equal(ege38Source(work, essay, { ...draft, payload: { text: "  ", hwDraft: true } }), null);
  assert.equal(ege38Source(work, { ...essay, type: "open" }, draft), null);
  assert.equal(writingHasCountedGrammar({ spans: [] }), false);
  assert.equal(writingHasCountedGrammar({ spans: [{ start: 0, end: 1, kind: "grammar", note: "Fix", countsAsError: false }] }), false);
  assert.equal(writingHasCountedGrammar({ spans: [{ start: 0, end: 1, kind: "vocabulary", note: "Word" }] }), false);
  assert.equal(writingHasCountedGrammar({ spans: [{ start: 0, end: 1, kind: "grammar", note: "Agreement" }] }), true);
});
test("Only translation and transformation accept individual typed alternatives", () => {
  assert.deepEqual(ALL_TYPES.filter(isHomeworkArrow).sort(), ["transform", "translate"]);
});
test("A correction closes review without counting the original, even after publication", () => {
  const thread = { messages: [{ id: "1", author: "teacher" as const, text: "Why", correction: "Right" }] };
  for (const published of [false, true]) {
    assert.deepEqual(arrowRowDecision("Wrong", undefined, published, currentCorrection(thread)),
      { approved: false, manual: false, rejected: true });
    assert.deepEqual(arrowRowDecision("Wrong", "Wrong", published, currentCorrection(thread)),
      { approved: true, manual: true, rejected: false });
    assert.equal(arrowRowDecision("Wrong", null, published).approved, false);
    assert.equal(arrowRowDecision("Changed", "Wrong", published).manual, false);
  }
  assert.equal(arrowRowDecision("Alternative", undefined, true).approved, true, "legacy exercise approval");
  const next = { ...thread, attemptStart: thread.messages.length };
  assert.equal(arrowRowDecision("Retry", undefined, false, currentCorrection(next)).rejected, false);
  assert.equal(thread.messages[0].text, "Why");
});
test("Accepted arrow lines stay visible in error review", () => {
  const row = { hasKey: true, filled: true, keyMatch: false, wasWrong: false, manuallyAccepted: false, exerciseAccepted: false };
  assert.equal(arrowErrorRowVisible(row), true);
  assert.equal(arrowErrorRowVisible({ ...row, keyMatch: true }), false);
  assert.equal(arrowErrorRowVisible({ ...row, keyMatch: true, wasWrong: true }), true);
  assert.equal(arrowErrorRowVisible({ ...row, manuallyAccepted: true }), true);
  assert.equal(arrowErrorRowVisible({ ...row, keyMatch: true, manuallyAccepted: true }), true);
  assert.equal(arrowErrorRowVisible({ ...row, exerciseAccepted: true }), true);
  assert.equal(arrowErrorRowVisible({ ...row, keyMatch: true, exerciseAccepted: true }), false);
  assert.equal(arrowErrorRowVisible({ ...row, filled: false, exerciseAccepted: true }), true);
  assert.equal(arrowErrorRowVisible({ ...row, hasKey: false, manuallyAccepted: true }), false);
});
test("A correction field starts from the key, including several options", () => {
  assert.deepEqual(arrowKeyTexts(task("transform", "It seems that Nora does not enjoy it. | SEEM → Nora does not seem to enjoy it. / Nora doesn't seem to enjoy it.")), {
    "0": "Nora does not seem to enjoy it. / Nora doesn't seem to enjoy it.",
  });
  assert.equal(arrowKeyTexts(task("essay", "text")), undefined);
});
test("A04–A07 B03 Priority, explicit submission and dialogue",()=>{
  const partial=describeHomework(task("open","a\nb"),{val:{0:"ok",1:" "},hwDraft:true});
  const audio=describeHomework(task("record"),{recording:"file",hwDraft:true});
  const essay=describeHomework(task("essay"),{text:"ok",hwDraft:true});
  const rev=describeHomework(task("essay"),{text:"ok"},true,true);
  assert.equal(partial.phase,"incomplete");
  assert.deepEqual(orderedActions([partial,audio,essay,rev]).map(s=>s.phase),["revision","ready","ready","incomplete"]);
  const t=task("speak","talk",{aiTalk:true});
  const talk=[{role:"assistant",text:"hello"},{role:"user",text:" "}];
  assert.equal(describeHomework(t,{talk,talkFinished:true}).phase,"unstarted");
  talk[1].text="Hi";
  assert.equal(describeHomework(t,{talk}).action,"finish");
  assert.equal(describeHomework(t,{talk,talkFinished:true}).phase,"completed");
  assert.equal(describeHomework(task("speak"),{talk,talkFinished:true}).phase,"unstarted");
});
test("A08–A10 Broken content and optional materials",()=>{
  assert.equal(describeHomework(task("text","Read this",{markable:true}),{}).phase,"material");
  assert.equal(describeHomework(task("text","Read this",{markable:true,markRequired:true}),{}).phase,"unstarted");
  assert.equal(describeHomework(task("mark","Words",{markRequired:false}),{}).phase,"material");
  assert.equal(describeHomework(task("mark"),{sel:{1:true}}).phase,"completed");
  assert.equal(describeHomework(task("mark"),{sel:{1:false}}).phase,"unstarted");
  assert.equal(describeHomework(task("mark","  "),{}).phase,"blocked");
  const content="She [go / goes*] to work.\nNo markup";
  const bad=describeHomework(task("errors",content),{checked:true});
  assert.equal(bad.line,2);assert.equal(bad.phase,"blocked");
  assert.equal(parseImport(JSON.stringify({type:"errors",content})),null);
  assert.equal(parseImport(JSON.stringify({type:"mark",content:"One",markRequired:false}))?.units[0].lessons[0].tasks[0].options?.markRequired,false);
  assert.equal(orderedActions([bad,describeHomework(task("wordset"),{})]).length,0);
});
test("First completion survives a return. Unknown dates and blocked work excluded.",()=>{
  const row = (phase:"completed"|"revision"|"ready"|"unstarted"|"blocked",started?:number,completed?:number) => ({
    issued:1,due:10,steps:[{...describeHomework(task("essay"),{}),phase}],
    live:{[milestonesKey]:{"ex:0":{issued:1,started,completed,due:10}}}});
  const series=[row("completed",2,4),row("ready",4),row("revision",3,6),row("unstarted"),{...row("unstarted"),steps:[]},row("blocked")];
  const expected={total:4,started:3,timely:2,excluded:2};
  assert.deepEqual(deadlines(series,20),expected);
  series[1]=row("completed",4,15);
  assert.deepEqual(deadlines(series,20),expected);
});
test("B08 B11 B12 B13 No debt reminders on help, changed attempts or after two ignored messages",async()=>{
  const step = describeHomework(task("gap","[ok]"),{val:{"0:0":"ok"}});
  assert.match(describeAction(step,false)[0],/Проверить/);
  const now=new Date(500000000);
  const row={actions:[step],lesson:{id:"a",live:{},startsAt:now}} as unknown as Parameters<typeof autoTarget>[0][0];
  const link=homeworkUrl("a",step);
  const n={link,kind:"hw_due",createdAt:new Date(1)};
  assert.equal(autoTarget([row],[n,n],now),undefined);
  assert.equal(autoTarget([row],[n],now)?.step.id,"ex");
  assert.equal(autoTarget([row],[{...n,createdAt:now}],now),undefined);
  const retired = { kind: "hw_retired", link: "/class/other?tab=homework", createdAt: now };
  assert.equal(autoTarget([row],[{...retired,dedupe:"hw:student:next"}],now),undefined);
  assert.equal(autoTarget([row],[{...retired,dedupe:"manual:other:1:task:item"}],now)?.step.id,"ex");
  assert.equal(autoTarget([row],[{...retired,dedupe:"hw:student:next",createdAt:new Date(+now-86400000)}],now)?.step.id,"ex");
  assert.equal(sameAttempt(link,"a",{...step,generation:1}),false);
  assert.equal(sameAttempt(link,"b",step),false);
  assert.equal(autoTarget([{...row,actions:[{...step,help:true}]}],[],now),undefined);
  assert.equal(await currentDue("id","/student","other",now),undefined);
});

test("07-01,02: only a saved check closes keyed skips and leaves the original values empty",()=>{
  const ex=task("translate","A → One\nB → Two\nC → Three");
  const val={0:"One",1:"Two",2:"Three"};
  assert.equal(describeHomework(ex,{val}).phase,"readyToCheck");
  assert.equal(describeHomework(ex,{val,checked:true}).skipped,0);
  const partial={0:"One"};
  const after=describeHomework(ex,{val:partial,checked:true});
  assert.equal(after.skipped,2);
  assert.deepEqual(orderedActions([after]),[]);
  assert.deepEqual(partial,{0:"One"});
  assert.deepEqual(describeHomework(ex,{val:partial,checked:false}).missing,[2,3]);
});
test("07-05,06: minimum and optional work stay distinct on returns, skips and blocked work",async()=>{
  const {priorityProgress}=await import("../src/lib/homework-priority");
  const {firstMinimumAt}=await import("../src/lib/homework-stats");
  const step=describeHomework(task("gap","[A]"),{});
  const extra={...step,id:"more",priority:"extra" as const,phase:"revision" as const};
  const recommended={...step,id:"try",priority:"recommended" as const};
  assert.deepEqual(orderedActions([extra,recommended,step]).map(s=>s.id),["ex","try","more"]);
  const summary=priorityProgress([extra,recommended]);
  assert.equal(summary.essentialReady,false);
  assert.equal(summary.optional.remaining,2);
  assert.equal(summary.essential.remaining,0);
  const blocked=priorityProgress([extra,describeHomework(task("errors","broken"),{})]);
  assert.equal(blocked.essentialReady,false);
  assert.equal(blocked.essential.blocked,1);
  const live={[milestonesKey]:{"ex:0":{issued:1,started:2,completed:3}}};
  const finished={...step,phase:"completed" as const};
  assert.equal(firstMinimumAt({live,steps:[finished,extra]}),3);
  assert.equal(firstMinimumAt({live,steps:[finished,{...extra,priorityAt:4}]}),undefined);
});

test("Annotation of saved text is independent of completion, submission and grading", () => {
  const image = task("image", "", { answer: true, images: [{ src: "a" }, { src: "b" }] });
  for (const t of [image, task("open", "One\nTwo")]) {
    const payload = { val: { 0: " ", 1: "Saved" }, hwDraft: true };
    assert.equal(draftWriting(t, payload), true);
    assert.equal(draftWriting(t, { val: payload.val }), true);
    assert.equal(teacherCanGradeWriting(t, payload), false);
    assert.equal(homeworkTaskDone(t, payload), false);
    assert.equal(draftWriting(t, { val: { 0: " ", 2: "Unknown" }, hwDraft: true }), false);
  }
  for (const type of ["text", "mark", "audio", "video", "link", "wordset", "vocab"]) {
    const t = task(type, "Prompt", { answer: true });
    assert.equal(draftWriting(t, { val: { 0: "Letter" }, hwDraft: true }), true);
    assert.equal(draftWriting(t, { val: { 0: "Letter" } }), false);
  }
  for (const type of ["record", "speak", "translate", "transform", "gap"]) {
    assert.equal(draftWriting(task(type, "Prompt", { answer: true }), { val: { 0: "x" }, hwDraft: true }), false);
  }
  assert.equal(draftWriting(task("essay"), { text: "  ", hwDraft: true }), false);
  assert.equal(draftWriting(task("essay"), { text: "Essay", hwDraft: true }), true);
  assert.equal(draftWriting(task("essay"), { text: "Essay" }), false);
});
