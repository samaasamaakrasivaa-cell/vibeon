import { decisionIssue, languageReview, groupCounts, movePosition, ruleHints, type LanguageReview } from "../src/lib/ege-language-groups";
import { scoreSpeaking4 } from "../src/lib/speaking4-score";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { suggestWritingEdits } from "../src/lib/homework-writing-ai";
import sharp from "sharp";
import { fileUrl, removeStored, saveFile } from "../src/lib/storage";
import { db } from "../src/lib/db";
import { checkWith, cleanFinal } from "../src/lib/ai/check-core";
import { comparisonPayload, suggestSpeaking4 } from "../src/lib/speaking4-suggestions";
import { speaking4Condition, speaking4Draft, suggestionCommand } from "../src/lib/ege-speaking-4";
import { speaking4Scope, speaking4State, readSpeaking4, confirmSpeaking4 } from "../src/lib/ege-speaking-4-server";
import { sourceDetails } from "../src/lib/ege-condition-server";
import { lessonSourceId } from "../src/lib/ege-source";

import { aspectSections, joinAspectSections } from "../src/components/ai/speaking4-comments";
import { speaking4Payload, parseSpeaking4 } from "../src/lib/speaking4-analysis";
import { publishedSpeakingMarks, soundPositions, soundConflict, previewSpeaking4, recognitionId, speaking4Action, speaking4Report } from "../src/lib/speaking4-review";
import { currentSpeaking4Publication, changeSpeaking4, getSpeaking4Review } from "../src/lib/speaking4-review-server";
import { speechAnswerSource } from "../src/lib/ai/speech-answer-source";
import { readWritingWork, writingLiveKey } from "../src/lib/homework-writing";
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
      const edit = { ...command, expectedBinding: state.previousBinding,
        options:[{axis:"PRIVATE_AXIS",first:"A",second:"B",statement:"Private.",
          pros:["PRIVATE_ARGUMENT","P"] as [string,string],cons:["A","B"] as [string,string]}],
        condition: { ...condition, guide: { subject:"A", axis:"B", categories:"C", statement:"D" } } };
      if (taskId === essay.id) {
        const input = { taskId, sourceId: material.id, sourceRevision: preview!.sourceRevision,
          expectedBinding: state.previousBinding };
        const clean = comparisonPayload({ ...edit.condition, topic: "Robin https://example.test/secret a@b.test" }, ["Robin"]);
        assert.doesNotMatch(JSON.stringify(clean), /PRIVATE_|Robin|example|a@b|situation|question|guide/);
        assert.equal(suggestionCommand.safeParse({ ...input, draft: edit.condition }).success, false);
        let calls = 0;
        const axis = "Group size " + tag;
        const answer = { subject:"outdoor activities", options:[null, {
          axis, first:"paired exercise",second:"individual exercise",statement:"One is done in pairs whereas the other is done alone.",
          pros:["Share ideas","Choose your pace"],cons:["Wait for others","Less support"],
        }] };
        const run = (args = input) => suggestSpeaking4(lesson.id, teacher.id, args, async (model,messages,opts) => {
          calls++;
          assert.equal(opts?.dataLogging,false);
          assert.equal(opts?.store,false);
          assert.deepEqual(Object.keys(JSON.parse(messages[1].content)),["topic","plan","photos"]);
          assert.doesNotMatch(messages[1].content,/PRIVATE_|guide|options|studentId/);
          return { text:JSON.stringify(answer),model,tokensIn:5,tokensOut:4 };
        });
        assert.equal((await run({ ...input, sourceRevision:"0".repeat(64) })).status,409);
        assert.equal((await run({ ...input, expectedBinding: randomUUID() })).status,409);
        assert.equal((await suggestSpeaking4(lesson.id, teacher.id, { ...input, batchId:"wrong" })).status,409);
        assert.equal(calls,0);
        const parallel = await Promise.all([run(),run()]);
        assert.ok(parallel.some(row => row.status === 200));
        const again = await run();
        assert.equal(again.data?.options.length,1);
        assert.equal(again.data?.options[0].axis,axis);
        assert.equal(calls,1);
        const row = await db.aiCache.findFirstOrThrow({where:{value:{path:["options","0","axis"],equals:axis}}});
        keys.push(row.key);
        const manual = { ...input, draft: {topic:condition.topic,plan:condition.plan,photos:condition.photos} };
        assert.equal((await suggestSpeaking4(lesson.id, teacher.id, manual, async () => { throw new Error("timeout"); })).status,502);
        assert.equal((await run()).data?.options[0].axis,axis);
        assert.equal(calls,1);
        assert.equal((await run(manual)).status,200);
        assert.equal(calls,2);
        const hint = "independent and teacher-based";
        assert.equal(suggestionCommand.safeParse({ ...input, hint }).success, false);
        assert.equal(suggestionCommand.safeParse({ ...manual, hint:"   " }).success, false);
        assert.equal(suggestionCommand.safeParse({ ...manual, hint:"A".repeat(301) }).success, false);
        const idea = suggestionCommand.parse({ ...manual, hint: "  " + hint + " Synthetic a@b.test +7 999 999 99 99 https://example.test/secret " });
        assert.equal(comparisonPayload(manual.draft, ["Teacher"], "Teacher: independent vs teacher-based").hint,
          "[имя]: independent vs instructor-guided");
        const customAxis = "Autonomy " + randomUUID();
        const option = { axis:customAxis, first:"self-directed learning", second:"teacher-guided learning",
          statement:"One approach lets learners choose, whereas the other relies on teacher guidance.",
          pros:["Freedom","Support"],cons:["Less guidance","Less choice"] };
        const proposed = await suggestSpeaking4(lesson.id,teacher.id,idea,async (model,messages) => {
          calls++;
          const sent = JSON.parse(messages[1].content);
          assert.deepEqual(Object.keys(sent),["topic","plan","photos","hint"]);
          assert.match(sent.hint,/independent and instructor-guided/);
          assert.doesNotMatch(sent.hint,/Synthetic|999|example.test|secret|a@b/);
          assert.match(messages[0].content,/self-directed vs teacher-guided/);
          return { text:JSON.stringify({subject:hint, options:[...answer.options,option]}),model,tokensIn:5,tokensOut:4 };
        });
        assert.equal(calls,3);
        assert.deepEqual(proposed.data?.options,[option]);
        assert.equal(await db.aiCache.count({where:{value:{path:["options","0","axis"],equals:customAxis}}}),0);
        assert.equal((await run()).data?.options[0].axis,axis);
        assert.equal(calls,3);
        assert.deepEqual((await speaking4State(db,scope)).confirmed,state.confirmed);
      }
      const update = () => db.$transaction(tx => confirmSpeaking4(tx, lesson.id, teacher.id, edit));
      assert.equal((await update()).status,200);
      const refreshed = await speaking4State(db,scope);
      assert.equal(refreshed.confirmed?.binding,state.confirmed?.binding);
      assert.deepEqual(refreshed.confirmed?.condition.guide,edit.condition.guide);
      assert.deepEqual(refreshed.confirmed?.options,edit.options);
      const safe = speaking4Payload({ mode:"typed", teacherId:teacher.id, names:[], marks:[],
        text:"Synthetic.",condition:refreshed.confirmed!.condition });
      assert.doesNotMatch(JSON.stringify(safe), /PRIVATE_|guide|options/);
      assert.equal((await suggestSpeaking4(lesson.id, teacher.id, {
        taskId, sourceId: material.id, sourceRevision: preview!.sourceRevision, expectedBinding: refreshed.previousBinding,
      })).status,409);
      assert.notEqual(refreshed.previousBinding,state.previousBinding);
      assert.equal((await update()).status,409);
      previous.push({ ...command, expectedBinding: refreshed.previousBinding });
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
    const description = { ...fact, mark: "+", observation: "Описаны обе сцены.", coaching: "Раскройте характер опыта." };
    const pair = { mark: "+", sides: [fact, fact] };
    const opinion = { ...fact, mark: "+" };
    const generated = { phrases:15,volume:"Достаточно.",aspects:[description, pair, pair, opinion],
      organization:{opening:true,closing:true,logicErrors:0,...fact},language:{gross:[],qualityCap:3,...fact},
      summary:"Достаточно.",recommendations:"Уточнить.",feedback:"Practise!",script:"Try this." };
    assert.throws(()=>parseSpeaking4({...generated,language:{...generated.language,refs:["A1S999"]}},"typed",payload),/evidence/);
    assert.throws(()=>parseSpeaking4({...generated,language:{...generated.language,gross:[2]}},"typed",payload),/evidence/);
    const numeric = parseSpeaking4({...generated, phrases:"14", language:{...generated.language,qualityCap:"3",gross:["LG1"]},
      aspects:[{...description,mark:" + ",refs:"A1S1",example:null},pair,pair,opinion]}, "typed",payload);
    assert.equal(numeric.input.language.lg?.gross,0); // An ID alone is not evidence.
    assert.throws(()=>parseSpeaking4({...generated,language:{...generated.language,gross:[null]}},"typed",payload),/format_language/);
    const trio = ["allows a person work", "may occur less accessible", "enjoy explore", "allows teenagers choose"];
    const fixes = ["allows a person to work", "may be less accessible", "enjoy exploring", "allows teenagers to choose"];
    const scriptText = trio.join(". ");
    const positions = trio.map((quote,i) => ({ ...marks[0], start:scriptText.indexOf(quote),
      end:scriptText.indexOf(quote)+quote.length, replacement:fixes[i] }));
    const trioPayload = speaking4Payload({ mode:"typed", teacherId:teacher.id, names:[], condition, text:scriptText, marks:positions });
    let proposal: LanguageReview | undefined;
    const overcalled = { ...generated, rules:[{ids:[1,2,3,4], rule:"Verb patterns"}],
      language:{ ...generated.language, gross:[1,2,3,4], reason:"Все ошибки грубые." } };
    const provisional = parseSpeaking4(overcalled,"typed",trioPayload, r => { proposal=r; },positions);
    assert.ok(proposal);
    assert.doesNotMatch(provisional.comments[2],/Все ошибки грубые/u);
    assert.deepEqual(proposal.entries.map(p=>p.start),positions.map(p=>p.start));
    assert.deepEqual(proposal.entries.map(p=>p.rule?.slice(0,3)),["G29","L06","G18","G29"]);
    assert.deepEqual(proposal.suggested.map(c=>c.group),[0,1,2,0]);
    assert.deepEqual(provisional.input.language.lg,{total:3,gross:0});
    assert.equal(previewSpeaking4(provisional)?.k3,null);
    const spoken = { ...provisional,input:{ ...provisional.input, spokenSource:"live" as const,
      language:{...provisional.input.language,phoneticsCap:3 as const} } };
    assert.equal(previewSpeaking4(spoken)?.k3,3);
    for (const zero of [
      { ...spoken, input:{ ...spoken.input, phrases:7 } },
      { ...spoken, manual:{ k1:0,k2:0,k3:0 } },
    ]) {
      const cascaded = previewSpeaking4(zero)!;
      assert.deepEqual(cascaded.range,[0,0]);
      assert.doesNotMatch(cascaded.formal,/грубых|Фонетика|подтвердил предел|Лексика и грамматика/u);
    }
    const uncertain = proposal.suggested.map(c=>({...c}));
    uncertain[0]={group:0,gross:false,severity:"?"};
    assert.ok(decisionIssue(proposal,uncertain,true));
    uncertain[0]={group:0,gross:true,severity:"C"};
    assert.ok(decisionIssue(proposal,uncertain,true));
    uncertain[0].reason="В контексте потерян смысл действия";
    assert.ok(decisionIssue(proposal,uncertain,true));
    uncertain[0].mixed=true;
    assert.equal(decisionIssue(proposal,uncertain,true),undefined);
    assert.equal(groupCounts(proposal,uncertain)?.gross,1);
    assert.equal(groupCounts(proposal,movePosition(uncertain,0,-1))?.gross,0);
    assert.equal(groupCounts(proposal,movePosition(uncertain,0,-1))?.total,3);
    const writtenReview = languageReview(proposal.entries);
    assert.equal(groupCounts(writtenReview)?.grammar,2);
    assert.equal(groupCounts(writtenReview)?.vocabulary,1);
    assert.ok(writtenReview.entries.every(entry=>entry.severity===undefined && entry.basis===undefined));
    assert.ok(decisionIssue(writtenReview,uncertain,false));
    const unresolved = languageReview([{start:0,kind:"grammar",quote:"a phrase",correction:"another",gross:true}],undefined,true);
    assert.equal(unresolved.suggested[0].severity,"?");
    assert.equal(groupCounts(unresolved)?.gross,0);
    assert.ok(decisionIssue(unresolved,unresolved.suggested,true));
    const ignored = movePosition(unresolved.suggested,0,-1);
    ignored[0].excluded="repair";
    assert.equal(decisionIssue(unresolved,ignored,true),undefined);
    assert.equal(groupCounts(unresolved,ignored)?.total,0);
    const repeatedRecording = "telescope telescope microscope group";
    const sounds = soundPositions(repeatedRecording, [0,10,20,31].map((start,i) => ({
      ...marks[0],kind:"pronunciation" as const, start, end:start+[9,9,10,5][i],
      replacement:"correct stress", note:"Same stress shift",
    })))!;
    assert.equal(groupCounts(sounds)?.total,3);
    assert.ok(decisionIssue(sounds,sounds.suggested,true));
    const confirmedSound = sounds.suggested.map(c=>({...c,severity:"N" as const}));
    assert.equal(decisionIssue(sounds,confirmedSound,true),undefined);
    assert.equal(groupCounts(sounds,movePosition(confirmedSound,1,1))?.total,4);
    assert.equal(groupCounts(sounds,movePosition(confirmedSound,2,0)),null);
    assert.ok(soundConflict(sounds,{ ...provisional.input, mode:"audio", audioReviewed:true,
      language:{...provisional.input.language,phoneticsCap:3} }));
    const repeatedText = "He work here. She play chess. It rain every day.";
    const repeatedPayload = speaking4Payload({ mode: "audio", teacherId: teacher.id, names: [], condition, text: repeatedText,
      marks: ["He work", "She play", "It rain"].map(quote => ({ ...marks[0], start: repeatedText.indexOf(quote),
        end: repeatedText.indexOf(quote) + quote.length, replacement: quote + "s" })) });
    let groups: LanguageReview | undefined;
    const repeatedResult = parseSpeaking4({ ...generated, language: { ...generated.language, gross: [1, 2, 3] } },
      "audio", repeatedPayload, review => { groups = review; });
    assert.ok(groups);
    assert.deepEqual(repeatedResult.input.language.lg, { total: 1, gross: 1 });
    assert.equal(previewSpeaking4({ ...repeatedResult, input: { ...repeatedResult.input, audioReviewed: true,
      language: { ...repeatedResult.input.language, phoneticsCap: 3 } } })?.k3, 2);
    const remaining = movePosition(groups.suggested, 0, -1);
    assert.equal(groupCounts(groups, remaining)?.total, 1);
    assert.equal(groupCounts(groups, movePosition(remaining, 2, 2))?.gross, 2);
    const separate = languageReview([
      { start: 0, quote: "However I", correction: "However, I", kind: "punctuation" },
      { start: 34, quote: "In conclusion I", correction: "In conclusion, I", kind: "punctuation" },
      { start: 92, quote: "However she", correction: "However, she", kind: "punctuation" },
      { start: 96, quote: "teh", correction: "the", kind: "spelling" },
      { start: 114, quote: "freind", correction: "friend", kind: "spelling" },
    ]);
    assert.deepEqual(separate.suggested.map(item => item.group), [0, 1, 0, 3, 4]);
    assert.equal(groupCounts(separate, movePosition(separate.suggested, 3, 0)), null);
    assert.equal(ruleHints([{ ids: [1, 99], rule: "Unsupported" }], 3).size, 0);
    const example = parseSpeaking4(generated, "typed", payload);
    assert.deepEqual(previewSpeaking4(example)?.range, [4, 10]);
    const maxMarks = { k1: 4, k2: 3, k3: 3 };
    for (const [restriction, ceiling] of [
      [{ qualityCap: 1 }, 1], [{ wordSalad: true }, 0], [{ lg: { total: 8, gross: 0 } }, 0],
    ] as const) {
      for (const heard of [true, false]) {
        const input = { ...example.input, mode: heard ? "audio" as const : "typed" as const, audioReviewed: heard,
          language: { ...example.input.language, phoneticsCap: heard ? 3 as const : undefined, ...restriction } };
        assert.equal(previewSpeaking4({ ...example, input, manual: maxMarks }), null);
        assert.equal(previewSpeaking4({ ...example, input, manual: { ...maxMarks, k3: ceiling } })?.range[1], 7 + ceiling);
      }
    }
    // Exercise the new provider contract, including an independently supported comparison.
    const contrast = "The main difference is that the former illustrates an independent way of exploring the natural world, whereas the latter shows students exploring it in\nsmall groups.";
    for (const mode of ["audio", "typed"] as const) {
      const science = speaking4Payload({
        mode, teacherId: teacher.id, names: [], marks: [],
        condition: { ...condition, topic: "Ways of exploring the natural world", differences: "Outdoors vs indoors",
          guide: { subject:"Private guide", axis:"Private axis", categories:"Private pair", statement:"Private sentence" },
          plan: "Describe.\nAdvantages of each way of exploring the natural world.\nDisadvantages of each way.\nYour opinion." },
        text: "Mr. Jones has a telescope, e.g. a 2.5 inch refractor. " + contrast,
      });
      assert.deepEqual(science.evaluationPlan, ["Advantages of each way of exploring the natural world.", "Disadvantages of each way."]);
      assert.doesNotMatch(JSON.stringify(science),/Outdoors vs indoors|Private/u);
      const argument = (n: number, link: string) => ({refs:["A1S"+n],reason:"Довод дан.",link});
      const answer = { ...science, passages:[...science.passages, ...[
        "I can work at my own pace.", "Group work lets us exchange ideas.",
        "Organising things alone is hard.", "Others may distract me in a group.",
      ].map((text,i)=>({text,id:"A1S"+(i+3)}))] };
      const evaluate = (alignment:string) => parseSpeaking4({...generated,aspects:[
        {...description,refs:["A1S2"],depth:"developed",basis:{axis:"Кто участвует?",first:"independent",second:"in a group",
          explanation:"Группа тоже может работать самостоятельно.",alignment},
          coaching:"Сопоставь форматы участия.",stronger:"One person explores alone, whereas the others explore in a group."},
        {mark:"+",sides:[argument(3,"Свой темп без согласования."),argument(4,"Можно обмениваться идеями.")]},
        {mark:"+",sides:[argument(5,"Вся организация на одном человеке."),argument(6,"Участники могут отвлекать.")]},opinion,
      ]},mode,answer);
      const mixed = evaluate("mixed");
      assert.equal(mixed.depth,"basic");
      assert.match(mixed.comments[0],/Группа тоже может работать самостоятельно/u);
      assert.match(mixed.comments[0],/One person explores alone/u);
      assert.equal(mixed.comments[0].match(/Связь с различием/gu)?.length,4);
      assert.deepEqual(mixed.input.aspects,["+","+","+","+"]);
      assert.equal(previewSpeaking4(mixed)?.k1,4);
      assert.equal(previewSpeaking4({...mixed,rubricMode:"vibeon"})?.k1,4);
      assert.equal(previewSpeaking4({...evaluate("clarified"),rubricMode:"vibeon"})?.k1,4);
      const visual = "One photo shows a person stargazing outdoors, while the other shows students working indoors.";
      const downgrade = { ...description, reason: "Различие не совпадает с видимым.", coaching: "Опереться на видимую обстановку.", example: visual };
      const guarded = parseSpeaking4({...generated,aspects:[downgrade,pair,pair,opinion],script:visual},mode,science);
      assert.match(guarded.comments[0], /степень самостоятельности/u);
      assert.doesNotMatch(guarded.comments[0], /видимую обстановку|не совпадает с видимым|stargazing/u);
      assert.equal(guarded.script,"");
      assert.equal(guarded.input.aspects[0],"+");
      const partialReason = "Не названа вторая сторона. Уточни место съёмки.";
      const partialComparison = { ...downgrade, mark: "±", reason: partialReason };
      const kept = parseSpeaking4({...generated, aspects:[partialComparison,pair,pair,opinion]},mode,science);
      assert.ok(kept.comments[0].includes(partialReason));
      assert.equal(kept.input.aspects[0], "±");
      const unrelated = { ...science, passages: [
        { id: "A1S1", text: "In both photos people are working together." },
        { id: "A1S2", text: "I never work alone." },
      ] };
      const noContrast = parseSpeaking4({...generated, aspects:[partialComparison,pair,pair,opinion]},mode,unrelated);
      assert.doesNotMatch(noContrast.comments[0], /степень самостоятельности/u);
      assert.ok(noContrast.comments[0].includes(partialReason));
      assert.equal(science.passages.length, 2);
      assert.equal(science.passages[1].text, contrast);
      const reasoning = { ...description, refs: ["A1S2"], reason: "Самостоятельное и совместное исследование.",
        example: "One person is outdoors, others are indoors." };
      const review = parseSpeaking4({ ...generated, aspects: [reasoning, pair, pair, opinion] }, mode, science);
      assert.ok(review.comments[0].includes(contrast));
      assert.doesNotMatch(review.comments[0], /others are indoors/u);
      assert.ok(aspectSections(review.comments[0]));
      const revised = { ...reasoning, mark: "±", example: "The students explore the natural world together." };
      assert.ok(parseSpeaking4({ ...generated, aspects: [revised, pair, pair, opinion] }, mode, science)
        .comments[0].includes(revised.example));
    }
    const film = speaking4Payload({
      mode: "typed", teacherId: teacher.id, names: [], marks: [],
      condition: { ...condition, topic: "Ways to watch films", differences: "Shared vs private viewing",
        situation: "Leave a voice message for a friend.",
        plan: "Describe and compare.\nBenefits to viewers.\nDrawbacks to viewers.\nWhich would you prefer and why?",
        question: "Which would you prefer and why?",
        photos: [{who:"Viewers",action:"Watching a film",place:"Cinema",details:""},
          {who:"Two viewers",action:"Watching a film",place:"Home",details:""}] },
      text: "Screenings start at a fixed time. At home we choose when to start. Both can help us relax. Tickets cost money. Home can be noisy. I prefer home because I can pause.",
    });
    const scene = { ...description, reason: "Фиксированное и свободное время начала.", refs: ["A1S1", "A1S2"] };
    const shared = { reason: "Даёт отдохнуть.", refs: ["A1S3"] };
    const pros = { mark: "+", sides: [shared, shared] };
    const cons = { mark: "+", sides: [{reason:"Цена билета.", refs:["A1S4"]}, {reason:"Шум.", refs:["A1S5"]}] };
    const check = (a1 = scene, a2 = pros, a3 = cons, a4 = {...opinion, refs:["A1S6"]}) =>
      parseSpeaking4({...generated, aspects:[a1,a2,a3,a4]}, "typed", film);
    const original = check();
    const stronger = "At a cinema the audience follows a shared schedule, whereas at home viewers control the timing.";
    const simple = { ...scene, depth:"basic", stronger, coaching:"Свяжи разницу мест с возможностью выбирать время." };
    const accepted = check(simple);
    assert.equal(accepted.depth,"basic");
    const disputed = check({...simple,...{alternative:{mark:"±",reason:"Ambiguous",refs:["A1S1"]}}});
    assert.equal(previewSpeaking4(disputed),null);
    assert.equal(previewSpeaking4({...disputed,checkedReadings:true})?.k1,4);
    assert.equal(previewSpeaking4({...disputed,checkedReadings:true,input:{...disputed.input,aspects:["±","+","+","+"]}})?.k1,3);
    const raw = {start:0,end:3,kind:"grammar" as const,replacement:"may be",note:"",countsAsError:true};
    const exclusionMarks = [raw,{...raw,kind:"pronunciation" as const},{...raw,countsAsError:false},
      {...raw,kind:"vocabulary" as const}];
    assert.deepEqual(publishedSpeakingMarks("may occur less accessible",exclusionMarks,{
      choices:[{group:-1,gross:false,excluded:"repair"},{group:1,gross:false}],
      soundChoices:[{group:-1,gross:false,excluded:"asr"}],
    }),exclusionMarks.slice(2));
    assert.deepEqual(publishedSpeakingMarks("may occur less accessible",exclusionMarks,{}),exclusionMarks);
    const strict = { ...accepted, rubricMode:"vibeon" as const };
    const fragment = { ...strict, input: { ...strict.input, response: "fragment" as const, phrases: 6 } };
    assert.equal(previewSpeaking4(fragment),null);
    assert.equal(scoreSpeaking4(fragment.input).range,null);
    assert.equal(scoreSpeaking4(fragment.input).k2Text,null);
    assert.equal(previewSpeaking4(strict)?.k1,4);
    const max = { k1:4, k2:3, k3:3 };
    assert.equal(previewSpeaking4({...strict,manual:max})?.k1,4);
    assert.equal(previewSpeaking4({...strict,manual:max,input:{...strict.input,phrases:{min:6,max:7}}}),null);
    assert.equal(previewSpeaking4({...strict,manual:max,input:{...strict.input,phrases:null,aspects:["unknown","+","+","+"]}}),null);
    assert.equal(previewSpeaking4({...strict,manual:max,input:{...strict.input,aspects:["unknown","+","+","+"]}}),null);
    assert.equal(previewSpeaking4({...strict,manual:max,input:{...strict.input,aspects:["−","+","+","+"]}}),null);
    assert.equal(previewSpeaking4({...strict,manual:{...max,k1:1},input:{...strict.input,phrases:7}}),null);
    assert.equal(previewSpeaking4({...strict,manual:{...max,k1:3}})?.k1,3);
    assert.equal(previewSpeaking4(accepted)?.k1,4);
    assert.equal(previewSpeaking4({...strict,depth:undefined})?.k1,4);
    assert.equal(previewSpeaking4({...strict,teacherDepth:"developed"})?.k1,4);
    assert.equal(previewSpeaking4({...strict,input:{...strict.input,aspects:["unknown","+","+","+"]}}),null);
    assert.deepEqual(strict.comments, accepted.comments);
    assert.deepEqual(accepted.input.aspects, original.input.aspects);
    assert.match(accepted.comments[0],/Как углубить сравнение/u);
    assert.ok(accepted.comments[0].includes(stronger));
    const noExample = { ...simple, stronger:"", example:"" };
    assert.match(check(noExample).comments[0],/The two approaches differ/u);
    assert.match(accepted.comments[0],/различие зачтено/u);
    assert.doesNotMatch(accepted.comments[0],/Пример улучшения/u);
    const good = { ...simple, depth:"developed", coaching:"Выбор времени объясняет возможность сделать паузу." };
    assert.match(check(good).comments[0],/Почему сравнение удачно/u);
    assert.ok(!check(good).comments[0].includes(stronger));
    const text = original.comments[0];
    assert.match(text, /Наблюдение — .*\nСмысловое различие — Фиксированное/u);
    assert.ok(text.includes("«At home we choose when to start.»"));
    assert.ok(text.includes("Фото 2 — Шум.\n«Home can be noisy.»"));
    assert.equal(original.evidence?.filter((q) => q === "Both can help us relax.").length, 1);
    assert.deepEqual(original.input, check({...scene, coaching:"Простой контраст достаточен."}).input);
    const absent = {reason:"Второй довод не приведён.", refs:[]};
    const partial = check(scene, {mark:"±", sides:[shared, absent]});
    assert.equal(partial.input.aspects[1], "±");
    assert.ok(partial.comments[0].includes("Фото 2 — Второй довод не приведён.\n\nАспект 3"));
    assert.equal(check(scene, {mark:"+", sides:[shared, absent]}).input.aspects[1], "unknown");
    assert.equal(previewSpeaking4(check({...scene, mark:"unknown"})), null);
    assert.equal(check({...scene, mark:"±"}).input.aspects.join(""), "±+++");
    assert.equal(check(scene, pros, cons, {...opinion, refs:[], mark:"−"}).input.aspects.join(""), "+++−");
    assert.throws(() => check(scene, {mark:"+", sides:[shared, {...shared, refs:["A1S888"]}]}), /evidence/);
    assert.throws(() => check(scene, {mark:"+", sides:[shared]}), /format/);
    const long = {reason:"А".repeat(780), refs:["A1S1","A1S2","A1S3","A1S4"]};
    const dense = check({...scene,...long}, {mark:"+",sides:[long,long]}, {mark:"+",sides:[long,long]},
      {...opinion, ...long});
    assert.ok(aspectSections(dense.comments[0]));
    assert.ok(dense.comments[0].length <= 6000 && dense.evidence?.includes("Tickets cost money."));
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
    // Optional real synthesised speech fixture. The offline fallback exercises the
    // file format and binding only. Neither route calls a speech recognition API.
    const wav = Buffer.alloc(16044);
    wav.write("RIFF"); wav.writeUInt32LE(wav.length-8,4); wav.write("WAVEfmt ",8);
    wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
    wav.writeUInt32LE(8000,24); wav.writeUInt32LE(16000,28); wav.writeUInt16LE(2,32);
    wav.writeUInt16LE(16,34); wav.write("data",36); wav.writeUInt32LE(16000,40);
    const bytes=process.env.SYNTHETIC_WAV ? await (await import("node:fs/promises")).readFile(process.env.SYNTHETIC_WAV) : wav;
    const voiceKey = await saveFile(bytes,"audio/wav","private/class-recordings/"+lesson.id);
    files.push(voiceKey);
    const recording="/api/class/"+lesson.id+"/recording/"+voiceKey.split("/").at(-1);
    const { readHomeworkSpeechWav } = await import("../src/lib/ai/homework-speech-audio");
    const decoded=await readHomeworkSpeechWav(lesson.id,recording);
    assert.ok(Buffer.isBuffer(decoded) && decoded.length>44);
    console.log("Verified private recording and decode",process.env.SYNTHETIC_WAV ? "speech fixture" : "PCM fixture");
    for (const task of [essay, audio]) {
      const typed = task === essay;
      const taskId=task.id;
      const answer = await db.answer.create({ data:{lessonInstanceId:lesson.id,taskId,studentId:student.id,status:"NEEDS_REVIEW",
        payload:typed?{text:sample}:{recording,rec:{recording,transcript:sample}}} });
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
      if (typed) {
        const original = await load();
        const raw = await db.lessonInstance.findUniqueOrThrow({where:{id:lesson.id}});
        const work = readWritingWork(raw.live);
        delete work.speaking4ByTask![taskId].review;
        await db.lessonInstance.update({where:{id:lesson.id},data:{live:JSON.parse(JSON.stringify({
          ...(raw.live as object), [writingLiveKey]: work,
        }))}});
        const previous = await load();
        assert.equal(previous.review,undefined);
        assert.ok(previous.legacy?.entries.length);
        assert.equal(previous.approved,original.approved);
        assert.equal((await post({...analyze,version:previous.version})).status,200);
        const refreshed = await load();
        assert.equal(refreshed.approved,original.approved);
        assert.deepEqual(refreshed.marks,original.marks);
        assert.equal(refreshed.legacy,undefined);
        assert.ok(refreshed.review?.entries.length);
        assert.equal(await view(),undefined);
      }
      const checked=await load();
      const draft=checked.draft!;
      if (!typed) {
        draft.input.audioReviewed=true;
        draft.input.language.phonetics={total:0,gross:0};
      }
      draft.input.aspects=["+","+","+","+"];
      const publish={...analyze,action:"publish",draft,version:checked.version};
      assert.ok(checked.review?.entries.length);
      assert.equal((await post({ ...publish, draft: { ...draft, choices: [{ group: 99, gross: false }] } })).status, 409);
      const unconfirmed = checked.review!.suggested.map(c=>({...c,severity:"?"}));
      assert.equal((await post({ ...publish, draft: { ...draft, choices: unconfirmed } })).status,409);
      assert.equal((await post(publish)).status,200);
      assert.deepEqual((await load()).review?.confirmed, checked.review!.suggested);
      assert.ok(!JSON.stringify(await view()).includes("suggested"));
      let report=await view();
      assert.deepEqual(report?.range,typed?[4,10]:[10,10]);
      assert.equal(report?.k3,typed?null:3);
      assert.doesNotMatch(JSON.stringify(report), /PRIVATE_AXIS|PRIVATE_ARGUMENT/);
      const visible=speaking4Report.parse({...report,marks:[{...marks[0],kind:"transcription",replacement:"",suggestion:"REJECTED_ASR"}]});
      assert.ok(!JSON.stringify(visible).includes("REJECTED_ASR"));
      assert.equal((await post(publish)).status,409);
      assert.equal(report?.rubricMode, undefined);
      const asTraining = { ...publish, version:(await load()).version, draft:{...draft,rubricMode:"vibeon"} };
      assert.equal((await post({...asTraining,draft:{...asTraining.draft,depth:"developed"}})).status,409);
      assert.equal((await post({...asTraining,draft:{...asTraining.draft,manual:max,input:{...draft.input,phrases:7}}})).status,422);
      assert.equal((await post(asTraining)).status,200);
      const training = await view();
      assert.equal(training?.rubricMode,"vibeon");
      assert.deepEqual(training?.range,typed?[4,10]:[10,10]);
      assert.equal(training?.k1,4);
      assert.equal((await load()).draft!.input.aspects[0],"+");
      assert.equal((await post(asTraining)).status,409);
      assert.equal((await post({...publish,version:(await load()).version})).status,200);
      assert.deepEqual(await view(),report);
      if (reviewId) {
        await db.aiReview.update({where:{id:reviewId},data:{final:{edits:[],speech:{mode:"grammar"}}}});
        assert.equal((await post({...language,version:(await load()).version})).status,409);
      }
      if (typed) {
        const withSource = (spokenSource: string, phoneticsCap?: number) => ({
          ...draft, input: { ...draft.input, spokenSource, language: { ...draft.input.language, phoneticsCap } },
        });
        for (const spokenSource of ["estimate","live"]) {
          const version = (await load()).version;
          const missing = { ...withSource(spokenSource), manual: { k1: 4, k2: 3, k3: 3 } };
          assert.equal((await post({...publish,draft:missing,version})).status,422);
          assert.equal((await post({...publish,draft:withSource(spokenSource,2),version})).status,200);
          report = await view();
          assert.deepEqual(report?.range,spokenSource === "live" ? [9,9] : [4,9]);
          assert.equal(report?.k3,spokenSource === "live" ? 2 : null);
          assert.equal(report?.estimated,spokenSource === "live" ? undefined : true);
          assert.match(report!.formal, spokenSource === "live" ? /слышал/ : /Ориентир/);
          assert.doesNotMatch(JSON.stringify(report),/spokenSource|choices|legacy|suggested/);
          assert.equal((await post({...analyze,version:(await load()).version})).status,200);
          assert.deepEqual(await view(), report);
        }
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
    // Text submitted in record/speak is not evidence that an audio recording exists.
    const textAnswer = await db.answer.create({data:{lessonInstanceId:lesson.id,taskId:audio.id,studentId:student.id,status:"DRAFT",payload:{rec:{transcript:sample}}}});
    assert.equal(await getSpeaking4Review(lesson.id,teacher.id,{taskId:audio.id}),undefined);
    await db.answer.update({where:{id:textAnswer.id},data:{status:"NEEDS_REVIEW"}});
    const textReview = await db.aiReview.create({data:{lessonInstanceId:lesson.id,teacherId:teacher.id,studentId:student.id,taskId:audio.id,taskType:"speech_transcript",model:"mock",draft:{edits:[{start:0,end:5,category:"grammar",corrected:"Hi",explanation:"Private note",type:"error"}],speech:{mode:"grammar"}},input:{student_text:sample,speech_source:speechAnswerSource(textAnswer.payload)!.fingerprint}}});
    const textLoad=async()=> (await getSpeaking4Review(lesson.id,teacher.id,{taskId:audio.id}))!;
    const textPost=(value:unknown)=>changeSpeaking4(lesson.id,teacher.id,speaking4Action.parse(value));
    const textView=async()=>currentSpeaking4Publication(readWritingWork((await db.lessonInstance.findUniqueOrThrow({where:{id:lesson.id}})).live),audio,await db.answer.findUniqueOrThrow({where:{id:textAnswer.id}}));
    const initialText=await textLoad();
    const textLanguage={action:"language",taskId:audio.id,source:initialText.source,version:initialText.version,reviewId:textReview.id,text:sample,until:sample.length,marks};
    assert.equal((await textPost({...textLanguage,until:5})).status,409);
    assert.equal((await textPost({...textLanguage,marks:[...marks,{...marks[0],kind:"pronunciation"}]})).status,409);
    assert.equal((await textPost(textLanguage)).status,200);
    const textApproved=await textLoad();
    const textBinding=(await speaking4State(db,(await scopeFor(audio.id))!)).confirmed!.binding;
    const textAnalyze={action:"analyze",binding:textBinding,taskId:audio.id,source:textApproved.source,version:textApproved.version,approved:textApproved.approved};
    assert.equal((await textPost(textAnalyze)).status,200);
    const textChecked=await textLoad(); const textDraft=textChecked.draft!;
    assert.equal(textDraft.input.mode,"typed"); textDraft.input.aspects=["+","+","+","+"];
    const textPublish={...textAnalyze,action:"publish",version:textChecked.version,draft:textDraft};
    assert.equal(speaking4Action.safeParse({...textPublish,draft:{...textDraft,input:{...textDraft.input,audioReviewed:true}}}).success,false);
    assert.equal((await textPost({...textPublish,draft:{...textDraft,input:{...textDraft.input,mode:"audio",audioReviewed:true,language:{...textDraft.input.language,phonetics:{total:0,gross:0}}}}})).status,409);
    assert.equal((await textPost(textPublish)).status,200);
    assert.equal((await textView())?.mode,"typed"); assert.equal((await textView())?.k3,null);
    const publishedText=await textView();
    await db.answer.update({where:{id:textAnswer.id},data:{payload:{recording,rec:{transcript:sample,recording}}}});
    assert.equal((await textPost({...textLanguage,source:(await textLoad()).source,version:(await textLoad()).version})).status,409);
    assert.equal(await textView(),undefined);
    assert.equal((await textLoad()).approved,undefined);
    assert.deepEqual(readWritingWork((await db.lessonInstance.findUniqueOrThrow({where:{id:lesson.id}})).live).speaking4ByTask?.[audio.id]?.published,publishedText);
    await db.answer.delete({where:{id:textAnswer.id}}); await db.aiReview.delete({where:{id:textReview.id}});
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
