import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { suggestWritingEdits } from "../src/lib/homework-writing-ai";
import sharp from "sharp";
import { fileUrl, removeStored, saveFile } from "../src/lib/storage";
import { db } from "../src/lib/db";
import { checkWith, cleanFinal } from "../src/lib/ai/check-core";
import { speaking4Condition, speaking4Draft } from "../src/lib/ege-speaking-4";
import { speaking4Scope, speaking4State, readSpeaking4, confirmSpeaking4 } from "../src/lib/ege-speaking-4-server";
import { sourceDetails } from "../src/lib/ege-condition-server";
import { lessonSourceId } from "../src/lib/ege-source";

import { aspectSections, joinAspectSections } from "../src/components/ai/speaking4-comments";
import { speaking4Payload, parseSpeaking4 } from "../src/lib/speaking4-analysis";
import { previewSpeaking4, recognitionId, speaking4Action, speaking4Report } from "../src/lib/speaking4-review";
import { currentSpeaking4Publication, changeSpeaking4, getSpeaking4Review } from "../src/lib/speaking4-review-server";
import { speechAnswerSource } from "../src/lib/ai/speech-answer-source";
import { readWritingWork } from "../src/lib/homework-writing";
import { changeWritingHomework, loadWritingHomework, writingView } from "../src/lib/homework-writing-server";
import { ege38Source } from "../src/lib/homework-writing-publication";

const prompt = [
  'Imagine that you and your friend are doing a project on “Outdoor activities”.',
  'Leave a voice message to your friend.',
  '• explain your choice of pictures;',
  '• mention advantages of each activity;',
  '• mention disadvantages;',
  '• express your opinion on which activity you prefer and why.',
  'You have 3 minutes to speak.',
].join("\n");

async function main() {
  const local = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(local.hostname));
  assert.equal(process.env.AI_PROVIDER, "mock");
  const draft = speaking4Draft(prompt);
  assert.equal(draft.topic, "Outdoor activities");
  assert.equal(draft.plan.split("\n").length, 4);
  assert.equal(draft.question, "express your opinion on which activity you prefer and why.");
  assert.equal(speaking4Condition.safeParse(draft).success, false);
  assert.equal(speaking4Draft("Unknown").question, "");
  const condition = speaking4Condition.parse({ ...draft, photos: [
    { ...draft.photos[0], who: "two people", action: "They are cycling." },
    { ...draft.photos[1], who: "one person", action: "The person is running." },
  ] });
  assert.equal(speaking4Condition.safeParse({ ...condition, photos: condition.photos.slice(1) }).success, false);
  const text = "We was late. They do a decision. I borrowed him a bike. We saw a small drink.";
  let calls = 0;
  const { result } = await checkWith(async (model, messages, options) => {
    calls++;
    assert.match(messages[0].content, /collocation/);
    assert.equal(options?.dataLogging, false);
    return { model, tokensIn: 100, tokensOut: 120, text: JSON.stringify({
      edits: [
        ["We was", "We were", "grammar"], ["do a decision", "make a decision", "collocation"],
        ["borrowed", "lent", "vocabulary"], ["late", "Late.", "grammar"], ["drink", "ring", "vocabulary"],
      ].map(([original, corrected, category]) => ({ original, corrected, category, explanation: "Check." })),
      uncertain: [{ original: "small drink", corrected: "smart ring", explanation: "Listen again." }],
      scores: { overall: 9 }, summary: { comment_to_student: "Not approved" },
    }) };
  }, "synthetic", { task_type: "speech_transcript", level: "B1", exam: "none", task_prompt: "Speak.",
    student_text: text, teacher_notes: "", lesson_focus: "", exam_criteria: "" },
  { check: "", review: "", speechGrammarOnly: true, speaking4: true, readableSpeech: text });
  assert.equal(calls, 1);
  assert.equal(result.scores, null);
  assert.equal(result.summary.comment_to_student, "");
  assert.equal(result.speech?.uncertain[0]?.original, "small drink");
  assert.deepEqual(cleanFinal(result, text, result.speech)?.edits.map(e => e.category), ["grammar", "collocation", "vocabulary"]);
  const tag = randomUUID();
  const teacher = await db.user.create({ data: { email: tag + "@example.test", role: "TEACHER", name: "Synthetic", teacherProfile: { create: {} } } });
  assert.ok(process.env.UPLOAD_DIR);
  const files: string[] = [];
  const keys: string[] = [];
  const users = [teacher.id];
  try {
    const typed = await suggestWritingEdits({ text: "However the studnets make a photo of the enviroment." }, teacher.id, [], "ru", true, true);
    assert.deepEqual(typed.suggestions.text.filter(s => s.countsAsError !== false).map(s => s.kind), ["collocation"]);
    assert.equal(typed.suggestions.text.length, 4);
    const course = await db.course.create({ data: { teacherId: teacher.id, title: tag } });
    const unit = await db.unit.create({ data: { courseId: course.id, title: tag } });
    const template = await db.lessonTemplate.create({ data: { unitId: unit.id, title: tag } });
    const [material, essay, audio, record, hidden, dialog] = await Promise.all(["text", "essay", "speak", "record", "text", "speak"]
      .map((type, order) => db.task.create({ data: { type, order, templateId: template.id, section: "homework",
        title: "Test", content: order === 0 ? prompt : "Answer", options: order === 4 ? { teacherOnly: true } : { aiTalk: order === 5 } } })));
    const user = await db.user.create({ data: { email: tag + "-test@example.test", role: "STUDENT", name: "Test" } });
    users.push(user.id);
    const student = await db.student.create({ data: { userId: user.id, teacherId: teacher.id, name: "Test", status: "ACTIVE" } });
    const taskIds = [material, essay, audio, record, hidden, dialog].map(t => t.id);
    const lesson = await db.lessonInstance.create({ data: { teacherId: teacher.id, studentId: student.id, templateId: template.id,
      status: "DONE", startsAt: new Date(), homework: { create: { taskIds, taskOrder: taskIds, manual: true } } } });
    const scopeFor = (taskId: string, owner = teacher.id) => speaking4Scope(db, lesson.id, owner, { taskId });
    assert.equal(await scopeFor(audio.id, user.id), null);
    assert.equal(await scopeFor(dialog.id), null);
    const previous = [];
    const images: { src: string; caption: string }[] = [];
    for (const [index, color] of ["#e6ecff", "#dceefe"].entries()) {
      const png = await sharp({ create: { width: 360, height: 240, channels: 3, background: color } }).png().toBuffer();
      const path = await saveFile(png, "image/png");
      files.push(path);
      await db.upload.create({ data: { path, mime: "image/png", name: "test.png", size: png.length, ownerId: teacher.id } });
      images.push({ src: fileUrl(path), caption: "Scene " + (index + 1) });
    }
    const changePhotos = (list: typeof images) => db.task.update({ where: { id: material.id }, data: { options: { images: list } } });
    await changePhotos(images);
    const photoScope = (await scopeFor(audio.id))!;
    const photos = await readSpeaking4(db, photoScope, material.id);
    assert.deepEqual(photos?.originalImages, images.map(i => i.src));
    assert.deepEqual(photos?.draft.photos.map(item => item.details), ["Scene 1", "Scene 2"]);
    assert.equal(photos?.draft.photos[0].who, "");
    await changePhotos([...images].reverse());
    assert.equal((await db.$transaction(tx => confirmSpeaking4(tx, lesson.id, teacher.id, {
      taskId: audio.id, sourceId: material.id, sourceRevision: photos!.sourceRevision, condition,
    }))).status, 409);
    await changePhotos([{ src: "https://example.test/foreign.jpg", caption: "" }]);
    assert.equal(await readSpeaking4(db, (await scopeFor(audio.id))!, material.id), null);
    await changePhotos([]);
    const setTargetPhotos = (list: typeof images) => db.task.update({ where: { id: record.id }, data: { options: { images: list } } });
    await setTargetPhotos(images);
    const mixed = (await scopeFor(record.id))!;
    const mixedPreview = await readSpeaking4(db, mixed, material.id);
    assert.deepEqual(mixedPreview?.originalImages, images.map(i => i.src));
    assert.equal(mixedPreview?.draft.topic, "Outdoor activities");
    const bind = { taskId: record.id, sourceId: material.id, sourceRevision: mixedPreview!.sourceRevision, condition };
    keys.push(mixed.key);
    assert.equal((await db.$transaction(tx => confirmSpeaking4(tx, lesson.id, teacher.id, bind))).status, 200);
    await setTargetPhotos([...images].reverse());
    const changed = await speaking4State(db, (await scopeFor(record.id))!);
    assert.equal(changed.confirmed, undefined);
    assert.equal((await db.$transaction(tx => confirmSpeaking4(tx, lesson.id, teacher.id,
      { ...bind, expectedBinding: changed.previousBinding }))).status, 409);
    await setTargetPhotos([{ src: "https://example.test/foreign.jpg", caption: "" }]);
    assert.equal(await readSpeaking4(db, (await scopeFor(record.id))!, material.id), null);
    await setTargetPhotos(images);
    const explicit = (await scopeFor(record.id))!;
    const latest = await speaking4State(db, explicit);
    assert.deepEqual(latest.cards?.filter(({ recommended }) => recommended).map(({ taskId, slide }) => [taskId, slide]),
      [[record.id, 0], [record.id, 1]]);
    const selected = lessonSourceId([{ taskId: material.id, slide: -1 }, { taskId: record.id, slide: 1 }, { taskId: record.id, slide: 0 }]);
    const ordered = await readSpeaking4(db, explicit, selected);
    assert.deepEqual(ordered?.originalImages, [images[1].src, images[0].src]);
    assert.deepEqual(ordered?.draft.photos.map(({ details }) => details), ["Scene 2", "Scene 1"]);
    assert.equal(ordered?.draft.topic, "Outdoor activities");
    assert.match(ordered?.text ?? "", /Outdoor activities/u);
    assert.doesNotMatch(ordered?.text ?? "", /^Test\s+Answer/u);
    assert.ok(ordered);
    const confirm = { taskId: record.id, sourceId: selected, sourceRevision: ordered.sourceRevision, condition,
      expectedBinding: latest.previousBinding };
    assert.equal((await db.$transaction(tx => confirmSpeaking4(tx, lesson.id, teacher.id, confirm))).status, 200);
    await setTargetPhotos([...images].reverse());
    assert.equal((await speaking4State(db, (await scopeFor(record.id))!)).confirmed, undefined);
    await setTargetPhotos(Array.from({ length: 6 }, (_, index) => ({ ...images[index % 2], caption: `Slide ${index + 1}` })));
    const carousel = (await scopeFor(record.id))!;
    const sixSlides = lessonSourceId(Array.from({ length: 6 }, (_, slide) => ({ taskId: record.id, slide })));
    assert.equal((await sourceDetails(db, carousel, sixSlides))?.files.length, 6);
    assert.ok(!(await speaking4State(db, carousel)).cards?.some(({ taskId, recommended }) => taskId === record.id && recommended));
    await setTargetPhotos([]);
    await db.aiCache.delete({ where: { key: mixed.key } });
    for (const { id: taskId } of [essay, audio, record]) {
      const scope = await scopeFor(taskId);
      assert.ok(scope);
      keys.push(scope.key);
      assert.equal((await speaking4State(db, scope)).confirmed, undefined);
      assert.equal(await readSpeaking4(db, scope, hidden.id), null);
      const preview = await readSpeaking4(db, scope, material.id);
      assert.equal(preview?.draft.topic, draft.topic);
      const command = { taskId, sourceId: material.id, sourceRevision: preview!.sourceRevision, condition };
      const save = () => db.$transaction(tx => confirmSpeaking4(tx, lesson.id, teacher.id, command));
      const results = await Promise.all([save(), save()]);
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      const state = await speaking4State(db, scope);
      assert.deepEqual(state.confirmed?.condition, condition);
      previous.push({ ...command, expectedBinding: state.confirmed?.binding });
    }
    const sample = "Hello, Robin! I took a picture. My address is peer@example.test.";
    const marks = [{ start: 0, end: 5, kind: "grammar" as const, replacement: "Hi", note:"Private note", countsAsError:true }];
    assert.notEqual(recognitionId("a",marks[0]),recognitionId("b",marks[0]));
    assert.notEqual(recognitionId("a",marks[0]),recognitionId("a",{...marks[0],replacement:"Hey"}));
    assert.equal(speaking4Condition.safeParse({...condition,plan:"only one"}).success,false);
    const payload = speaking4Payload({ mode:"typed",teacherId:teacher.id,names:["Robin"],condition,text:sample,marks });
    assert.doesNotMatch(JSON.stringify(payload), /Robin|peer@|Private note|teacherId/u);
    assert.throws(()=>parseSpeaking4({},"typed",payload),/format/);
    const fact = { reason:"Проверено",refs:["A1S1"] };
    const generated = { phrases:15,volume:"Достаточно.",aspects:Array(4).fill({...fact,mark:"+"}),
      organization:{opening:true,closing:true,logicErrors:0,...fact},language:{gross:[],qualityCap:3,...fact},
      summary:"Достаточно.",recommendations:"Уточнить.",feedback:"Practise!",script:"Try this." };
    assert.throws(()=>parseSpeaking4({...generated,language:{...generated.language,refs:["A1S999"]}},"typed",payload),/evidence/);
    assert.throws(()=>parseSpeaking4({...generated,language:{...generated.language,gross:[2]}},"typed",payload),/evidence/);
    const example = parseSpeaking4(generated, "typed", payload);
    assert.deepEqual(previewSpeaking4(example)?.range, [4, 10]);
    const sections = aspectSections(example.comments[0]);
    assert.ok(sections);
    const { titles, bodies } = sections;
    assert.equal(bodies[4], generated.volume);
    assert.equal(joinAspectSections(titles, bodies, example.input.aspects), example.comments[0]);
    bodies[1] = "Уточнить пример.\nВторой абзац.";
    const edited = joinAspectSections(titles, bodies, ["+", "±", "−", "+"]);
    assert.ok(edited.includes("Аспект 2. Преимущества · ±\n" + bodies[1]));
    assert.ok(edited.endsWith(generated.volume));
    assert.equal(aspectSections("Произвольный комментарий"), null);
    assert.equal(aspectSections(example.comments[0] + "\n\nЕщё один абзац."), null);
    for (const task of [essay, audio]) {
      const typed = task === essay;
      const taskId=task.id;
      const answer = await db.answer.create({ data:{lessonInstanceId:lesson.id,taskId,studentId:student.id,status:"NEEDS_REVIEW",
        payload:typed?{text:sample}:{recording:"latest",rec:{recording:"latest",transcript:sample}}} });
      const binding=(await speaking4State(db,(await scopeFor(taskId))!)).confirmed!.binding;
      const reviewId=typed?undefined:(await db.aiReview.create({data:{lessonInstanceId:lesson.id,teacherId:teacher.id,studentId:student.id,
        taskId,taskType:"speech_transcript",model:"mock",draft:{edits:[{start:0,end:5,category:"grammar",corrected:"Hi",explanation:"Private note",type:"error"}],speech:{mode:"grammar"}},
        input:{student_text:sample,speech_source:speechAnswerSource(answer.payload)!.fingerprint}}})).id;
      const load=async()=> (await getSpeaking4Review(lesson.id,teacher.id,{taskId}))!;
      const post=(command:unknown)=>changeSpeaking4(lesson.id,teacher.id,speaking4Action.parse(command));
      const readWork=async()=>readWritingWork((await db.lessonInstance.findUniqueOrThrow({where:{id:lesson.id}})).live);
      const view=async()=>currentSpeaking4Publication(await readWork(),
        task,await db.answer.findUniqueOrThrow({where:{id:answer.id}}));
      const publishWriting=async(spans: import("../src/lib/homework-writing").WritingSpan[]) => {
        const work=await readWork();
        const attemptKey=ege38Source(work,task,answer);
        assert.ok(attemptKey);
        return changeWritingHomework(lesson.id,teacher,{
          type:"publishLanguage",taskId,attemptKey,version:work.version,feedback:{correct:false,fields:{text:{text:sample,spans}}},
        });
      };
      assert.equal(await getSpeaking4Review(lesson.id,user.id,{taskId}),undefined);
      const {version,source}=await load();
      const language={action:"language",taskId,source,version,reviewId,text:sample,until:sample.length,marks};
      assert.equal((await post({...language,text:sample+"!"})).status,409);
      if (typed) {
        assert.equal((await post(language)).status,409);
        assert.equal((await load()).approved,undefined);
        const writingSpans = [
          ...marks,
          ...(["punctuation", "spelling", "typo", "register"] as const).map(kind => ({ ...marks[0], kind })),
          { ...marks[0], replacement:"hello," },
        ];
        assert.equal((await publishWriting(writingSpans)).status,200);
        assert.deepEqual((await readWork()).ege38ByTask?.[taskId]?.language.fields.text.spans,writingSpans);
        assert.deepEqual((await load()).marks,marks);
        assert.equal((await readWork()).speaking4ByTask?.[taskId],undefined);
      } else {
        assert.equal((await post(language)).status,200);
        assert.equal((await post(language)).status,409);
      }
      const approved=await load();
      const screenRevision = async () => {
        const data = await loadWritingHomework(db, lesson.id, teacher, { taskId });
        assert.ok(data);
        return writingView(data, true).tasks.find(entry => entry.id === taskId)?.ege38?.languageRevision;
      };
      if (typed) assert.equal(await screenRevision(), approved.approved);
      const analyze={action:"analyze",binding,taskId,source,version:approved.version,approved:approved.approved};
      assert.equal((await post({...analyze,binding:randomUUID()})).status,409);
      assert.equal((await post(analyze)).status,200);
      assert.equal(await view(),undefined);
      const checked=await load();
      const draft=checked.draft!;
      if (!typed) {
        draft.input.audioReviewed=true;
        draft.input.language.phonetics={total:0,gross:0};
      }
      draft.input.aspects=["+","+","+","+"];
      const publish={...analyze,action:"publish",draft,version:checked.version};
      assert.equal((await post(publish)).status,200);
      const report=await view();
      assert.deepEqual(report?.range,typed?[4,10]:[10,10]);
      assert.equal(report?.k3,typed?null:3);
      const visible=speaking4Report.parse({...report,marks:[{...marks[0],kind:"transcription",replacement:"",suggestion:"REJECTED_ASR"}]});
      assert.ok(!JSON.stringify(visible).includes("REJECTED_ASR"));
      assert.equal((await post(publish)).status,409);
      if (reviewId) {
        await db.aiReview.update({where:{id:reviewId},data:{final:{edits:[],speech:{mode:"grammar"}}}});
        assert.equal((await post({...language,version:(await load()).version})).status,409);
      }
      if (typed) {
        assert.equal((await publishWriting([])).status,200);
        assert.deepEqual((await load()).marks,[]);
        assert.notEqual(await screenRevision(), approved.approved);
        assert.equal(await screenRevision(), (await load()).approved);
        assert.equal((await post({...publish,version:(await load()).version})).status,409);
      } else {
        const replace={...language,version:(await load()).version,marks:[]};
        assert.equal((await post(replace)).status,200);
      }
      assert.deepEqual(await view(),report);
      const changed=await load();
      const manual={...publish,approved:changed.approved,version:changed.version,
        draft:{...draft,manual:{k1:0,k2:3,k3:3},comments:["","",""]}};
      assert.equal((await post(manual)).status,200);
      assert.deepEqual((await view())?.range,[0,0]);
      const old=await load();
      await db.answer.update({where:{id:answer.id},data:typed?{attempts:{increment:1}}:{payload:{recording:"new",rec:{transcript:sample,recording:"new"}}}});
      assert.equal(await view(),undefined);
      assert.equal((await load()).approved,undefined);
      if (typed) assert.equal((await publishWriting(marks)).status,409);
      assert.equal((await post({...manual,version:old.version})).status,409);
      await db.answer.delete({where:{id:answer.id}});
      if(reviewId) await db.aiReview.delete({where:{id:reviewId}});
    }
    await db.task.update({ where: { id: material.id }, data: { content: "Other project" } });
    for (const input of previous) {
      assert.equal((await speaking4State(db, (await scopeFor(input.taskId))!)).confirmed, undefined);
      assert.equal((await db.$transaction(tx => confirmSpeaking4(tx, lesson.id, teacher.id, input))).status, 409);
    }
    assert.equal(await db.aiReview.count({ where: { lessonInstanceId: lesson.id } }), 0);
    assert.equal(await db.answer.count({ where: { lessonInstanceId: lesson.id } }), 0);
  } finally {
    await db.upload.deleteMany({ where: { ownerId: teacher.id } });
    await Promise.all(files.map(removeStored));
    await db.aiCache.deleteMany({ where: { key: { in: keys } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
  }
}
main().then(() => console.log("Speaking 4: language, uncertain audio, sources, isolation and conflicts passed."))
  .catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
