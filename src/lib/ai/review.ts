"use server";
// Проверка работ ученика ИИ в уроке (домашка): запуск, сравнение двух моделей, сохранение правок учителя.
// «ОК, показать ученику» — в /api/class/[id]/act (review): там итог учителя попадает ученику и считается «Качество ИИ».
import { materialWriting, materialContext } from "@/lib/tasks/image-answer";
import { editableSpeech, moveRemarks } from "./homework-decisions";
import { homeworkDisplay, alignSpeechTimes, needsSpeechFormatting } from "./homework-transcript";
import type { WordTiming } from "./speechkit-transcript";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { classTaskCanBeUsed } from "../class/apply-homework-template";
import { classroomHomework } from "../class/homework-template";
import { isAssignedHomeworkTask } from "../homework-review";
import { requireUser } from "../auth/session";
import { getT } from "../i18n/server";
import { classAccess } from "../live/access";
import { publish, withLock } from "../live/bus";
import { rateLimit } from "../rate-limit";
import { parse } from "../tasks/parse";
import { cleanInfo } from "../tasks/teacher-info";
import { aiCtx, aiCode } from "./ctx";
import { llmFor, stt } from "./gateway";
import { modelLabel, modelsFor } from "./models";
import { prompt } from "./prompts";
import { teacherCriteria } from "./criteria";
import { speechAnswerSource } from "./speech-answer-source";
import { readHomeworkSpeechWav } from "./homework-speech-audio";
import { readableSpeechText } from "./speech-review";
import { checkWith, cleanFinal, editRevision, EXAMS, formatSpeakingTranscript, restoreSpeechDisplay, runCheck, scrubWithMap, unscrub, type CheckInput, type CheckMeta, type CheckResult, type CheckTaskType, type Edit, type Exam, type Summary } from "./check-core";
import { analyzeSpeakingFeedback } from "./speaking-analysis";

export type ReviewDTO = {
  times?: WordTiming[]; unplaced?: Edit[]; id: string; model: string; label: string; status: string; exam: Exam; taskType: CheckTaskType; text: string; rawText?: string;
  draft: CheckResult; final: CheckResult | null; meta: CheckMeta; compareGroup: string | null; chosen: boolean; at: string;
};
type Ok<T> = ({ ok: true } & T) | { ok: false; error: string };

const json = (v: unknown) => v as Prisma.InputJsonValue;
const TYPE_OF: Record<string, CheckTaskType> = { essay: "essay", open: "open_answer", record: "speech_transcript", speak: "speech_transcript" };
type StoredInput = CheckInput & { speech_source?: string; speech_raw?: string; speech_times?: WordTiming[]; dismissed?: Edit[]; unplaced?: Edit[] };
const reviewSource = (input: unknown) => (input as StoredInput | null)?.speech_source;
function currentSpeechReviews(fingerprint: string): Prisma.AiReviewWhereInput {
  return { taskType: "speech_transcript", input: { path: ["speech_source"], equals: fingerprint },
    draft: { path: ["speech", "mode"], equals: "grammar" } };
}
class StaleSpeech extends Error {}
const SPEECH_TEXT_LIMIT = 12_000;

/** Урок, задание и ответ ученика — только своему учителю. */
async function load(lessonInstanceId: string, taskId: string) {
  const user = await requireUser("TEACHER");
  const lesson = await db.lessonInstance.findUnique({ where: { id: lessonInstanceId }, include: { student: true, homework: true } });
  if (!lesson || lesson.teacherId !== user.id || !lesson.studentId || !lesson.student) throw new Error("not found");
  const task = await db.task.findUnique({
    where: { id: taskId },
    include: { template: { select: { teacherInfo: true, tasks: { where: { type: "vocab" }, select: { content: true } } } } },
  });
  if (!task || !await classTaskCanBeUsed(task, lessonInstanceId, true)) throw new Error("not found");
  const imageAnswer = task.type === "image" && (task.options as { answer?: boolean } | null)?.answer === true;
  const taskType = imageAnswer || materialWriting(task) ? "essay" : TYPE_OF[task.type];
  if (!taskType) throw new Error("type");
  if (taskType === "speech_transcript" && (!lesson.homework ||
      (task.type === "speak" && (task.options as { aiTalk?: boolean } | null)?.aiTalk) ||
      !isAssignedHomeworkTask(task, classroomHomework(lesson.homework, lesson.live, lesson.templateId)))) throw new Error("homework");
  const ans = await db.answer.findUnique({ where: { lessonInstanceId_taskId_studentId: { lessonInstanceId, taskId, studentId: lesson.studentId } } });
  const p = (ans?.payload ?? {}) as Record<string, unknown>;
  const source = taskType === "speech_transcript" ? speechAnswerSource(p) : null;
  const recording = taskType === "speech_transcript" && typeof p.recording === "string" ? p.recording : null;
  const storedSpeech = p.rec as { timings?: WordTiming[]; readable?: unknown; speech?: { text?: unknown } } | null;
  const proposed = storedSpeech?.readable ?? storedSpeech?.speech?.text;
  const formatted = source && typeof proposed === "string" ? readableSpeechText(source.transcript, proposed) : undefined;
  let text = "", taskPrompt = `${task.title}\n${task.content}`;
  if (task.type === "essay") text = String(p.text ?? "");
  else if (materialWriting(task)) {
    text = String((p.val as Record<string, string> | undefined)?.["0"] ?? "");
    taskPrompt = materialContext(task);
  }
  else if (imageAnswer) {
    const images = ((task.options as { images?: { caption?: string }[] } | null)?.images ?? []);
    const val = (p.val ?? {}) as Record<string, string>;
    text = images.map((_, i) => (val[i] ?? val[String(i)] ?? "").trim()).map((answer, i) => (images.length > 1 ? `${i + 1}) ${answer || "—"}` : answer)).join("\n");
    taskPrompt = `${task.title}\n${images.map((image, i) => image.caption || task.content || `Picture ${i + 1}`).join("\n")}`;
  }
  else if (taskType === "speech_transcript") text = source?.transcript ?? "";
  else {
    // открытый ответ: вопросы — в задании, ответы ученика — по номерам
    const q = parse("open", task.content);
    const items = q.kind === "lines" ? q.items : [task.content];
    const val = (p.val ?? {}) as Record<number, string>;
    text = items.map((_, i) => (val[i] ?? "").trim()).map((a, i) => (items.length > 1 ? `${i + 1}) ${a || "—"}` : a)).join("\n");
    taskPrompt = `${task.title}\n${items.map((x, i) => (items.length > 1 ? `${i + 1}) ${x}` : x)).join("\n")}`;
  }
  return { user, lesson, student: lesson.student, task, taskType, source, recording, formatted, times: Array.isArray(storedSpeech?.timings) ? storedSpeech.timings : [], answerId: ans?.id,
    text: text.slice(0, SPEECH_TEXT_LIMIT), taskPrompt: taskPrompt.slice(0, 4000) };
}

/** Экзамен по умолчанию — по маршруту ученика (ОГЭ, ЕГЭ, IELTS). */
async function guessExam(studentId: string, taskType: CheckTaskType): Promise<Exam> {
  const r = await db.roadmap.findFirst({ where: { studentId }, orderBy: { createdAt: "desc" }, select: { type: true } });
  if (r?.type === "oge") return "oge";
  if (r?.type === "ege") return "ege";
  if (r?.type === "ielts") return taskType === "speech_transcript" ? "ielts_speaking" : taskType === "essay" ? "ielts_writing_task2" : "none";
  return "none";
}

const dto = (r: { id: string; model: string; status: string; exam: string; taskType: string; input: unknown; draft: unknown; final: unknown; meta: unknown; compareGroup: string | null; chosen: boolean; createdAt: Date }, rawText?: string): ReviewDTO => ({
  id: r.id, model: r.model, label: modelLabel(r.model), status: r.status, exam: r.exam as Exam, taskType: r.taskType as CheckTaskType,
  text: (r.input as CheckInput).student_text, draft: editableSpeech(r.draft as CheckResult), final: r.final ? editableSpeech(r.final as CheckResult) : null, meta: r.meta as CheckMeta,
  ...(rawText ? { rawText: (r.input as StoredInput).speech_raw ?? rawText,
    times: alignSpeechTimes((r.input as StoredInput).speech_raw ?? rawText, (r.input as StoredInput).student_text, (r.input as StoredInput).speech_times ?? []),
    unplaced: (r.input as StoredInput).unplaced ?? [] } : {}),
  compareGroup: r.compareGroup, chosen: r.chosen, at: r.createdAt.toISOString(),
});

/** Последняя проверка этого ответа (в режиме сравнения — оба варианта) и экзамен по умолчанию. */
export async function aiReviewLoad(lessonInstanceId: string, taskId: string): Promise<Ok<{ reviews: ReviewDTO[]; exam: Exam; criteria: { oge: boolean; ege: boolean }; models: string[] }>> {
  try {
    const { user, student, taskType, source } = await load(lessonInstanceId, taskId);
    const where: Prisma.AiReviewWhereInput = {
      lessonInstanceId, taskId, studentId: student.id, teacherId: user.id, taskType,
      ...(source ? currentSpeechReviews(source.fingerprint) : {}),
    };
    const last = taskType !== "speech_transcript" || source
      ? await db.aiReview.findFirst({ where, orderBy: { createdAt: "desc" } }) : null;
    const rows = last?.compareGroup ? await db.aiReview.findMany({ where: { ...where, compareGroup: last.compareGroup }, orderBy: { createdAt: "asc" } }) : last ? [last] : [];
    const crit = await teacherCriteria(user.id);
    return { ok: true, reviews: rows.map((row) => dto(row, source?.transcript)), exam: (last?.exam as Exam) ?? (await guessExam(student.id, taskType)), criteria: { oge: !!crit.oge?.trim(), ege: !!crit.ege?.trim() }, models: modelsFor("check", student.level).map(modelLabel) };
  } catch (e) { return { ok: false, error: (e as Error).message }; }
}

/** An explicit teacher action on the currently assigned recording. No grade or published review is written. */
export async function aiReviewTranscribe(lessonInstanceId: string, taskId: string, expectedRecording: string): Promise<Ok<{
  rec: { recording: string; transcript: string; readable: string };
}>> {
  const { t } = await getT();
  const initial = await load(lessonInstanceId, taskId).catch(() => null);
  if (!initial || initial.taskType !== "speech_transcript") return { ok: false, error: t("ai.err.fail") };
  if (typeof expectedRecording !== "string" || !expectedRecording || initial.recording !== expectedRecording)
    return { ok: false, error: t("air.speechRecordingChanged") };
  return withLock(`speech-prepare:${lessonInstanceId}:${taskId}`, async () => {
    try {
      const current = async () => {
        const c = await load(lessonInstanceId, taskId).catch(() => null);
        if (!c?.answerId || c.recording !== expectedRecording || c.taskType !== "speech_transcript") throw new StaleSpeech();
        return c;
      };
      let c = await current();
      if (c.source && c.formatted) return { ok: true, rec: { recording: expectedRecording, transcript: c.source.transcript, readable: c.formatted } };
      if (!(await rateLimit("ai-stt:" + c.user.id, 40))) return { ok: false, error: t("ai.err.limit") };
      const ctx = await aiCtx(c.user);
      let transcript = c.source?.transcript;
      let timings = c.times;
      if (!transcript) {
        const wav = await readHomeworkSpeechWav(lessonInstanceId, expectedRecording);
        if (wav === "too-long") return { ok: false, error: t("air.speechAudioTooLong") };
        if (wav === "busy") return { ok: false, error: t("air.speechAudioBusy") };
        if (!wav) return { ok: false, error: t("air.speechAudioReadFailed") };
        c = await current();
        if (c.source) transcript = c.source.transcript;
        else {
          const result = await stt(wav, "en-US", ctx, "homework");
          transcript = result.text.trim();
          timings = result.words;
        }
      }
      c = await current();
      if (c.source && c.formatted) return { ok: true, rec: { recording: expectedRecording, transcript: c.source.transcript, readable: c.formatted } };
      transcript = c.source?.transcript ?? transcript;
      if (!transcript) return { ok: false, error: t("ai.notHeard") };
      if (transcript.length > SPEECH_TEXT_LIMIT) return { ok: false, error: t("air.speechReviewLimit") };
      const readable = await prepareDisplay(transcript,c);
      const rec = { recording: expectedRecording, transcript, readable, timings };
      const fresh = await current();
      if (fresh.source && fresh.source.transcript !== transcript) throw new StaleSpeech();
      const saved = await db.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ payload: Prisma.JsonObject }[]>`SELECT "payload" FROM "Answer" WHERE "id" = ${fresh.answerId} FOR UPDATE`;
        if (row?.payload?.recording !== expectedRecording) throw new StaleSpeech();
        const source = speechAnswerSource(row.payload);
        if (source && source.transcript !== transcript) throw new StaleSpeech();
        const prior = source ? row.payload.rec as Prisma.JsonObject : {};
        const value = { ...prior, ...rec };
        await tx.answer.update({ where: { id: fresh.answerId }, data: { payload: json({ ...row.payload, rec: value }) } });
        return { value, transcriptChanged: !source };
      });
      const access = await classAccess(lessonInstanceId, c.user);
      if (access) publish(`class:${access.host.id}`, "answer", { taskId, key: "rec", value: saved.value, by: c.user.id, sid: c.student.id, persisted: true,
        ...(saved.transcriptChanged ? { writingChangedAt: Date.now() } : {}) });
      return { ok: true, rec };
    } catch (e) {
      return { ok: false, error: e instanceof StaleSpeech ? t("air.speechRecordingChanged") : t(`ai.err.${aiCode(e)}`) };
    }
  });
}

type ReviewRow = Pick<Prisma.AiReviewGetPayload<{}>, "id" | "input" | "draft" | "final" | "status">;
const effective = (r: ReviewRow) => editableSpeech((r.final ?? r.draft) as CheckResult);
function sameReview(a: ReviewRow | null, b: ReviewRow | null) {
  if (!a || !b) return a === b;
  return a.id === b.id && a.status === b.status && JSON.stringify(a.final) === JSON.stringify(b.final);
}

export type SpeechBase = { id: string | null; source: string; edits: Edit[]; confirmed?: boolean };
type RefreshRequest = SpeechBase & ({ action: "recognize" | "format" | "classic" } |
  { action: "replace"; start: number; original: string; replacement: string });

// Never change Answer.rec on a retry. The private candidate stays bound to
// the submitted audio + original transcript, like any other teacher review.
export async function aiReviewRefresh(lessonId: string, taskId: string, recording: string, request: RefreshRequest):
  Promise<Ok<{ review: ReviewDTO }>> {
  const { t } = await getT();
  return withLock(`speech-prepare:${lessonId}:${taskId}`, async () => {
    try {
      const c = await load(lessonId, taskId);
      const { source, answerId, user, student } = c;
      if (!answerId || !source || !recording || recording !== c.recording || source.transcript !== request.source ||
          !["recognize","classic","format","replace"].includes(request.action)) throw new StaleSpeech();
      const where = { lessonInstanceId: lessonId, taskId, studentId: student.id, teacherId: user.id,
        ...currentSpeechReviews(source.fingerprint) };
      const last = await db.aiReview.findFirst({ where, orderBy: { createdAt: "desc" } });
      const work = last && effective(last);
      if ((last?.id ?? null) !== request.id || (work && (!Array.isArray(request.edits) ||
          editRevision(work.edits) !== editRevision(request.edits) || !!work.speech?.confirmed !== !!request.confirmed))) throw new StaleSpeech();
      const checkCurrent = async () => {
        const fresh = await load(lessonId, taskId);
        if (fresh.answerId !== answerId || fresh.source?.fingerprint !== source.fingerprint ||
            !sameReview(last, await db.aiReview.findFirst({ where, orderBy: { createdAt: "desc" } }))) throw new StaleSpeech();
      };
      const prior = last?.input as StoredInput | undefined;
      const before = prior?.student_text ?? c.formatted ?? source.transcript;
      let raw = prior?.speech_raw ?? source.transcript;
      let times = prior?.speech_times ?? c.times;
      let text: string;
      const replace = request.action === "replace" ? request : null;
      if (replace) {
        const { start, original, replacement } = replace;
        if (!Number.isInteger(start) || start < 0 || typeof original !== "string" || !original.trim() ||
            typeof replacement !== "string" || replacement.length > 1000 || before.slice(start,start+original.length) !== original)
          throw new StaleSpeech();
        text = before.slice(0,start) + replacement + before.slice(start+original.length);
      } else {
        if (!await rateLimit("ai-stt:" + user.id, 40)) return { ok:false, error:t("ai.err.limit") };
        const ctx = await aiCtx(user);
        if (request.action !== "format") {
          const wav = await readHomeworkSpeechWav(lessonId, recording);
          if (!Buffer.isBuffer(wav)) return { ok:false, error:t(wav === "busy" ? "air.speechAudioBusy" :
            wav === "too-long" ? "air.speechAudioTooLong" : "air.speechAudioReadFailed") };
          await checkCurrent();
          const result = await stt(wav, "en-US", ctx, request.action === "classic" ? undefined : "homework");
          raw = result.text.trim();
          times = result.words;
          if (!raw) return { ok:false, error:t("ai.notHeard") };
          if (raw.length > SPEECH_TEXT_LIMIT) return { ok:false, error:t("air.speechReviewLimit") };
          await checkCurrent();
        }
        // Formatting alone preserves teacher corrections to the visible transcript.
        text = await prepareDisplay(request.action === "format" ? before : raw, c);
        if (needsSpeechFormatting(text)) return {ok:false,error:t("air.speechImproveFirst")};
      }
      if (!text.trim() || text.length > SPEECH_TEXT_LIMIT + 1000) return { ok:false, error:t("air.speechReviewLimit") };
      if (replace && work?.edits.some(e => e.start < replace.start + replace.original.length && e.end > replace.start &&
          (e.start !== replace.start || e.original !== replace.original))) return { ok:false,error:t("air.overlap") };
      const retain = (e: Edit) => !replace || e.end <= replace.start || e.start >= replace.start + replace.original.length;
      const move = (rows: Edit[]) => {
        if (!replace) return moveRemarks(before,text,rows);
        const delta = replace.replacement.length - replace.original.length;
        return {placed: rows.filter(retain).map(e => e.start < replace.start ? e :
          {...e,start:e.start+delta,end:e.end+delta}),unplaced:[]};
      };
      const { placed, unplaced } = move(work?.edits.filter(e=>replace || e.by==="teacher" || e.accepted || e.type==="improvement") ?? []);
      const input: StoredInput = {task_type:"speech_transcript",level:student.level??"",exam:"none",exam_criteria:"",
        task_prompt:c.taskPrompt,lesson_focus:"",teacher_notes:"",student_text:text,speech_source:source.fingerprint,
        speech_raw:raw,speech_times:times, dismissed:move(prior?.dismissed ?? []).placed,
        unplaced:[...(prior?.unplaced ?? []),...unplaced].slice(-200)};
      const summary = work?.summary ?? {strengths:[],main_issues:[],next_steps:[],task_achievement:"",estimated_level:"",comment_to_student:""};
      const draft = cleanFinal({edits:placed,summary},text,{mode:"grammar",workflow:true,uncertain:[],
        ...(work?.speech?.speaking4 ? {speaking4:true} : {}), prepared:!replace || !!work?.speech?.prepared})!;
      if (draft.edits.length !== placed.length) throw new StaleSpeech();
      if (work && last) draft.summary = updateSpeakingEvidence(work,draft,last.meta as AnalysisMeta,true).final.summary;
      await checkCurrent();
      const row = await db.$transaction(async tx => {
        const [answer] = await tx.$queryRaw<{payload:unknown}[]>`SELECT "payload" FROM "Answer" WHERE "id" = ${answerId} FOR UPDATE`;
        if (speechAnswerSource(answer?.payload)?.fingerprint !== source.fingerprint ||
            !sameReview(last,await tx.aiReview.findFirst({where,orderBy:{createdAt:"desc"}}))) throw new StaleSpeech();
        return tx.aiReview.create({data:{lessonInstanceId:lessonId,taskId,studentId:student.id,teacherId:user.id,
          taskType:"speech_transcript",model:last?.model ?? "speechkit",exam:"none",input:json(input),draft:json(draft),
          meta:json({model:last?.model ?? "speechkit",ms:0,tokensIn:0,tokensOut:0,retries:0,dropped:0,selfCheck:false})}});
      });
      return {ok:true,review:dto(row,raw)};
    } catch (e) {
      return {ok:false,error:e instanceof StaleSpeech ? t("air.speechReviewChanged") : t(`ai.err.${aiCode(e)}`)};
    }
  });
}

async function prepareDisplay(raw: string, c: Awaited<ReturnType<typeof load>>) {
  const names = [c.student.name,c.student.lastName,c.user.name,c.user.lastName];
  const scrubbed = scrubWithMap(raw,names);
  const task = scrubWithMap(c.taskPrompt,names).text;
  const mask = await formatSpeakingTranscript(llmFor("check",await aiCtx(c.user)),modelsFor("check",c.student.level)[0],
    scrubbed.text,undefined,task).catch(()=>homeworkDisplay(scrubbed.text,null,task));
  return restoreSpeechDisplay(mask,raw,scrubbed,names).text;
}

/** «Проверить через ИИ» (compare — сразу двумя моделями, рядом). Черновик видит только учитель. */
export async function aiReviewRun(lessonInstanceId: string, taskId: string, opts: { exam?: string; compare?: boolean; speaking4?: boolean }): Promise<Ok<{ reviews: ReviewDTO[] }>> {
  const { t } = await getT();
  let c;
  try { c = await load(lessonInstanceId, taskId); } catch { return { ok: false, error: t("ai.err.fail") }; }
  const { user, student, task, taskType, taskPrompt, source, formatted, answerId } = c;
  let { text } = c;
  if (!text.replace(/[\d)\s—-]/g, "")) return { ok: false, error: t("ai.err.noAnswer") };
  if (source && source.transcript.length > SPEECH_TEXT_LIMIT) return { ok: false, error: t("air.speechReviewLimit") };
  const speaking = taskType === "speech_transcript";
  const exam: Exam = speaking || materialWriting(task) ? "none" : (EXAMS as readonly string[]).includes(opts.exam ?? "") ? (opts.exam as Exam) : await guessExam(student.id, taskType);
  const crit = await teacherCriteria(user.id);
  const criteria = exam === "oge" ? crit.oge ?? "" : exam === "ege" ? crit.ege ?? "" : "";
  // в фокусе урока — слова и грамматика урока (цели из конструктора, рамки Useful vocabulary)
  const aims = cleanInfo(task.template.teacherInfo).aims;
  const focus = materialWriting(task) ? "" : [aims?.vocabulary && `Vocabulary: ${aims.vocabulary}`, aims?.grammar && `Grammar: ${aims.grammar}`, ...task.template.tasks.map((x) => `Useful vocabulary: ${x.content.replace(/\n+/g, "; ")}`)].filter(Boolean).join("\n").slice(0, 2000);
  const notes = materialWriting(task) || taskType === "speech_transcript" ? "" :
    Object.values((student.privateNotes ?? {}) as Record<string, string>).filter((x) => typeof x === "string" && x.trim()).join("\n").slice(0, 1500);
  // личные данные — заменяем; позиции правок потом возвращаются к исходному тексту
  const names = [student.name, student.lastName, user.name, user.lastName];
  const where: Prisma.AiReviewWhereInput = { lessonInstanceId, taskId, studentId: student.id, teacherId: user.id,
    ...(source ? currentSpeechReviews(source.fingerprint) : {}) };
  const latest = source && await db.aiReview.findFirst({ where, orderBy: { createdAt: "desc" } });
  const prior = latest?.input as StoredInput | undefined;
  if (speaking) text = prior?.student_text ?? formatted ?? text;
  if (speaking && c.recording && needsSpeechFormatting(text))
    return {ok:false, error:t("air.speechImproveFirst")};
  const reviewText = speaking ? text : null;
  const sc = scrubWithMap(text, names);
  const clean = (s: string) => scrubWithMap(s, names).text;
  const input: CheckInput = { task_type: taskType, level: student.level ?? "", exam, exam_criteria: criteria.slice(0, 12000), task_prompt: clean(taskPrompt), lesson_focus: clean(focus), teacher_notes: clean(notes), student_text: sc.text };
  const llm = llmFor("check", { ...(await aiCtx(user)) });
  const P = { check: prompt("check-1"), review: prompt("check-2-review"), speechGrammarOnly: speaking, homeworkLanguage: speaking, speaking4: speaking && opts.speaking4 === true,
    ...(reviewText ? { readableSpeech: clean(reviewText) } : {}) };
  const models = modelsFor("check", student.level);
  const stored = { ...input, exam_criteria: criteria ? "(критерии учителя)" : "", task_prompt: materialWriting(task) ? task.title : taskPrompt, lesson_focus: focus, teacher_notes: notes ? "(заметки учителя)" : "", ...(source ? { speech_source: source.fingerprint,
      speech_raw: prior?.speech_raw ?? source.transcript, speech_times: prior?.speech_times ?? c.times,
      dismissed: prior?.dismissed ?? [], unplaced: prior?.unplaced ?? [] } : {}) };
  const save = async (result: CheckResult, meta: CheckMeta, modelSource: string | undefined, group: string | null, chosen: boolean) => {
    const formatted = source && modelSource ? restoreSpeechDisplay(modelSource, text, sc, names) : { text, map: sc };
    const draft = editableSpeech(unscrub(result, formatted.map, formatted.text));
    const data = { teacherId: user.id, studentId: student.id, lessonInstanceId, taskId, taskType, exam,
      input: json({ ...stored, student_text: formatted.text }), model: meta.model, draft: json(draft), meta: json(meta), compareGroup: group, chosen };
    if (!source) return db.aiReview.create({ data });
    return db.$transaction(async (tx) => {
      const [current] = await tx.$queryRaw<{ payload: unknown }[]>`SELECT "payload" FROM "Answer" WHERE "id" = ${answerId} FOR UPDATE`;
      if (speechAnswerSource(current?.payload)?.fingerprint !== source.fingerprint) throw new StaleSpeech();
      const previous = await tx.aiReview.findFirst({ where, orderBy: { createdAt: "desc" } });
      if (!sameReview(latest, previous)) throw new StaleSpeech();
      if (!previous) return tx.aiReview.create({ data });
      const old = effective(previous);
      const manual = old.edits.filter(edit => edit.by === "teacher" || edit.accepted || edit.type === "improvement");
      const reserved = [...manual, ...(prior?.dismissed ?? [])];
      const fresh = draft.edits.filter(edit => !reserved.some(note => edit.start < note.end && edit.end > note.start));
      const final = cleanFinal({ ...draft, edits: [...manual, ...fresh] }, formatted.text, draft.speech);
      if (!final || final.edits.length !== manual.length + fresh.length) throw new StaleSpeech();
      final.summary = updateSpeakingEvidence(old,{...final, summary:old.summary},previous.meta as AnalysisMeta,true).final.summary;
      return tx.aiReview.create({ data: { ...data, ...(final ? { final: json(final) } : {}) } });
    });
  };
  try {
    if (!speaking && opts.compare && models.length > 1) {
      const group = randomUUID();
      const runs = await Promise.allSettled(models.map((m) => checkWith(llm, m, input, P)));
      const rows = [];
      let first = true;
      for (let i = 0; i < runs.length; i++) {
        const r = runs[i];
        if (r.status === "fulfilled") { rows.push(await save(r.value.result, r.value.meta, r.value.source, group, first)); first = false; }
        else console.error(`[ai:compare] ${models[i]}`, r.reason);
      }
      if (!rows.length) return { ok: false, error: t("ai.err.fail") };
      return { ok: true, reviews: rows.map((row) => dto(row, source?.transcript)) };
    }
    const r = await runCheck(llm, models, input, P);
    const row = await save(r.result, r.meta, r.source, null, true);
    return { ok: true, reviews: [dto(row, source?.transcript)] };
  } catch (e) {
    if (e instanceof StaleSpeech) return { ok: false, error: t("air.speechRecordingChanged") };
    console.error("[ai:review]", e);
    return { ok: false, error: t(`ai.err.${aiCode(e)}`) };
  }
}

/** Своя проверка учителя: сохранить правки (до «ОК»). */
async function matchesReviewAnswer(r: { taskType: string; lessonInstanceId: string | null; taskId: string | null; studentId: string | null; input: unknown }) {
  if (r.taskType !== "speech_transcript") return true;
  const fingerprint = reviewSource(r.input);
  if (!fingerprint || !r.lessonInstanceId || !r.taskId || !r.studentId) return false;
  const current = await load(r.lessonInstanceId, r.taskId).catch(() => null);
  return current?.student.id === r.studentId && current.source?.fingerprint === fingerprint;
}

export async function aiReviewSave(id: string, final: unknown, previousEdits?: Edit[], decision?: {confirm: boolean; wasConfirmed: boolean; clearUnplaced?: boolean}): Promise<Ok<{ final: CheckResult; reopened?: ReviewDTO }>> {
  const user = await requireUser("TEACHER");
  const r = await db.aiReview.findUnique({ where: { id, taskType: { notIn: ["lesson_writing", "ege37"] } } });
  if (!r || r.teacherId !== user.id) return { ok: false, error: "not found" };
  const draft = r.draft as CheckResult;
  const text = (r.input as CheckInput).student_text;
  const f = cleanFinal(final, text, editableSpeech(draft).speech);
  if (!f) return { ok: false, error: "bad" };
  if (r.taskType === "speech_transcript" && draft.speech?.mode === "grammar") {
    const c = r.lessonInstanceId && r.taskId ? await load(r.lessonInstanceId, r.taskId).catch(() => null) : null;
    if (!c?.answerId || !c.source || c.student.id !== r.studentId || c.source.fingerprint !== reviewSource(r.input))
      return { ok: false, error: "not found" };
    const { answerId, source } = c;
    return db.$transaction(async (tx): Promise<Ok<{ final: CheckResult; reopened?: ReviewDTO }>> => {
      const [answer] = await tx.$queryRaw<{ payload: unknown }[]>`SELECT "payload" FROM "Answer" WHERE "id" = ${answerId} FOR UPDATE`;
      if (speechAnswerSource(answer?.payload)?.fingerprint !== source.fingerprint) return { ok: false, error: "stale recording" };
      const latest = await tx.aiReview.findFirst({ where: {
        lessonInstanceId: r.lessonInstanceId, taskId: r.taskId, studentId: r.studentId, teacherId: r.teacherId,
        ...currentSpeechReviews(source.fingerprint),
      }, orderBy: { createdAt: "desc" } });
      if (latest?.id !== id) return { ok: false, error: "review already changed" };
      const current = effective(latest);
      if (current.speech?.workflow && previousEdits !== undefined &&
          (!decision || !!current.speech.confirmed !== decision.wasConfirmed ||
          !Array.isArray((final as CheckResult).edits) || f.edits.length !== (final as CheckResult).edits.length))
        return {ok:false,error:"remarks already changed"};
      // The summary and the explicit annotation editor save independently.
      const expected = previousEdits === undefined ? f.edits : previousEdits;
      if (!Array.isArray(expected) || expected.length !== current.edits.length
        || expected.some((edit) => !edit || typeof edit !== "object") || editRevision(current.edits) !== editRevision(expected))
        return { ok: false, error: "remarks already changed" };
      const input = latest.input as StoredInput;
      if (previousEdits && f.speech) {
        const confirm = decision?.confirm === true;
        if (confirm && (current.speech?.prepared || input.unplaced?.length || editRevision(current.edits) !== editRevision(f.edits)))
          return {ok:false,error:"review not ready"};
        f.speech.confirmed = confirm;
        if (confirm) f.edits = f.edits.map(e=>({...e,accepted:true}));
        if (decision?.clearUnplaced) input.unplaced = [];
        const removed = current.edits.filter(e=>!f.edits.some(n=>n.start===e.start && n.end===e.end));
        input.dismissed = [...(input.dismissed ?? []), ...removed].slice(-200);
      }
      const { final: next, meta } = previousEdits === undefined
        ? { final: { ...current, summary: f.summary }, meta: latest.meta }
        : updateSpeakingEvidence(current, { ...f, summary: latest.status === "draft" ? current.summary : f.summary }, latest.meta as AnalysisMeta);
      if (latest.status === "draft") {
        await tx.aiReview.update({ where: { id }, data: { input: json(input), final: json(next), meta: json(meta) } });
        return { ok: true, final: next };
      }
      if (latest.status !== "approved" || previousEdits === undefined) return { ok: false, error: "review already published" };
      const row = await tx.aiReview.create({ data: {
        lessonInstanceId: r.lessonInstanceId, taskId: r.taskId, studentId: r.studentId, teacherId: r.teacherId,
        taskType: r.taskType, model: r.model, exam: r.exam, input: json(input), draft: json(editableSpeech(draft)),
        meta: json(meta), final: json(next), chosen: true,
      } });
      return { ok: true, final: next, reopened: dto(row, source.transcript) };
    });
  }
  if (!await matchesReviewAnswer(r)) return { ok: false, error: "not found" };
  await db.aiReview.update({ where: { id }, data: { final: json(f) } });
  return { ok: true, final: f };
}

type SpeakingAnalysis = { status: "running"; token: string; startedAt: number } | { status: "ready"; summary: Summary };
type AnalysisMeta = CheckMeta & { speakingAnalysis?: SpeakingAnalysis };

function updateSpeakingEvidence(current: CheckResult, final: CheckResult, meta: AnalysisMeta, force = false) {
  const { speakingAnalysis, ...base } = meta;
  const evidence = (result: CheckResult) => JSON.stringify(result.edits.map(e => [e.category,e.type,e.start,e.end,e.corrected]));
  if (!speakingAnalysis || (!force && evidence(current) === evidence(final))) return { final, meta };
  const previous = speakingAnalysis.status === "ready" ? speakingAnalysis.summary : null;
  if (!previous) return { final, meta: base };
  const summary = { ...final.summary };
  if (summary.comment_to_student === previous.comment_to_student) summary.comment_to_student = "";
  for (const key of ["strengths", "main_issues", "next_steps"] as const) {
    if (JSON.stringify(summary[key]) === JSON.stringify(previous[key])) summary[key] = [];
  }
  return { final: { ...final, summary }, meta: base };
}

function fillSpeakingSummary(review: CheckResult, suggested: Summary): CheckResult {
  const { summary } = review;
  return { ...review, summary: {
    ...summary,
    comment_to_student: summary.comment_to_student.trim() ? summary.comment_to_student : suggested.comment_to_student,
    strengths: summary.strengths.length ? summary.strengths : suggested.strengths,
    main_issues: summary.main_issues.length ? summary.main_issues : suggested.main_issues,
    next_steps: summary.next_steps.length ? summary.next_steps : suggested.next_steps,
  } };
}

/** Separate, explicit request. Reserve one result per review without changing the learner snapshot. */
export async function aiReviewAnalyze(id: string): Promise<Ok<{ final: CheckResult }>> {
  const { t, lang } = await getT();
  const user = await requireUser("TEACHER");
  const row = await db.aiReview.findFirst({ where: { id, teacherId: user.id, taskType: "speech_transcript" } });
  const speech = (row?.draft as CheckResult | undefined)?.speech;
  if (!row?.lessonInstanceId || !row.taskId || row.status !== "draft" || speech?.mode !== "grammar")
    return { ok: false, error: t("air.speechAnalysisUnavailable") };
  if (!effective(row).speech?.confirmed) return { ok:false,error:t("air.speechConfirmFirst") };
  const fingerprint = reviewSource(row.input);
  if (!fingerprint) return { ok: false, error: t("air.speechRecordingChanged") };
  const context = async () => {
    const c = await load(row.lessonInstanceId!, row.taskId!).catch(() => null);
    if (!c?.answerId || c.student.id !== row.studentId || c.source?.fingerprint !== fingerprint) throw new StaleSpeech();
    return c;
  };
  const lock = async (tx: Prisma.TransactionClient, answerId: string) => {
    const [answer] = await tx.$queryRaw<{ payload: unknown }[]>`SELECT "payload" FROM "Answer" WHERE "id" = ${answerId} FOR UPDATE`;
    if (speechAnswerSource(answer?.payload)?.fingerprint !== fingerprint) throw new StaleSpeech();
    await tx.$queryRaw`SELECT "id" FROM "AiReview" WHERE "id" = ${id} FOR UPDATE`;
    const current = await tx.aiReview.findFirst({ where: {
      lessonInstanceId: row.lessonInstanceId, taskId: row.taskId, studentId: row.studentId, teacherId: row.teacherId,
      ...currentSpeechReviews(fingerprint),
    }, orderBy: { createdAt: "desc" } });
    if (current?.id !== id || !effective(current).speech?.confirmed || current.status !== row.status || current.approvedAt?.getTime() !== row.approvedAt?.getTime()) throw new StaleSpeech();
    return current;
  };
  const token = randomUUID();
  let reserved = false;
  try {
    const c = await context();
    const claim = await db.$transaction(async (tx) => {
      const current = await lock(tx, c.answerId!);
      const meta = current.meta as AnalysisMeta;
      const cached = meta.speakingAnalysis;
      if (cached?.status === "ready") {
        const final = fillSpeakingSummary((current.final ?? current.draft) as CheckResult, cached.summary);
        await tx.aiReview.update({ where: { id }, data: { final: json(final) } });
        return { status: "ready", final } as const;
      }
      if (cached?.status === "running" && Date.now() - cached.startedAt < 120_000) return { status: "running" } as const;
      await tx.aiReview.update({ where: { id }, data: { meta: json({
        ...meta, speakingAnalysis: { status: "running", token, startedAt: Date.now() },
      }) } });
      return { status: "claimed" } as const;
    });
    if (claim.status === "ready") return { ok: true, final: claim.final };
    if (claim.status === "running") return { ok: false, error: t("air.speechAnalysisRunning") };
    reserved = true;
    const beforeSend = await context();
    const names = [c.student.name, c.student.lastName, user.name, user.lastName];
    const llm = llmFor("check", await aiCtx(user));
    const evidence = await db.$transaction(async (tx) => {
      const current = await lock(tx, beforeSend.answerId!);
      const meta = current.meta as AnalysisMeta;
      if (meta.speakingAnalysis?.status !== "running" || meta.speakingAnalysis.token !== token) throw new StaleSpeech();
      return (current.final ?? current.draft) as CheckResult;
    });
    const summary = await analyzeSpeakingFeedback(llm, modelsFor("check", c.student.level)[0],
      (row.input as StoredInput).student_text, evidence, names, lang);
    const fresh = await context();
    const final = await db.$transaction(async (tx) => {
      const current = await lock(tx, fresh.answerId!);
      const meta = current.meta as AnalysisMeta;
      if (meta.speakingAnalysis?.status !== "running" || meta.speakingAnalysis.token !== token) throw new StaleSpeech();
      const final = fillSpeakingSummary((current.final ?? current.draft) as CheckResult, summary);
      await tx.aiReview.update({ where: { id }, data: { final: json(final), meta: json({ ...meta, speakingAnalysis: { status: "ready", summary } }) } });
      return final;
    });
    return { ok: true, final };
  } catch (e) {
    if (reserved) await db.$executeRaw`
      UPDATE "AiReview" SET "meta" = "meta" - 'speakingAnalysis'
      WHERE "id" = ${id} AND "meta" #>> '{speakingAnalysis,token}' = ${token}
    `.catch(() => undefined);
    return { ok: false, error: e instanceof StaleSpeech ? t("air.speechRecordingChanged") : t(`ai.err.${aiCode(e)}`) };
  }
}

/** Режим сравнения: какой вариант учитель взял в работу. */
export async function aiReviewChoose(id: string): Promise<Ok<object>> {
  const user = await requireUser("TEACHER");
  const r = await db.aiReview.findUnique({ where: { id, taskType: { notIn: ["lesson_writing", "ege37"] } } });
  if (!r || r.teacherId !== user.id || !await matchesReviewAnswer(r)) return { ok: false, error: "not found" };
  if (r.compareGroup) {
    await db.$transaction([
      db.aiReview.updateMany({ where: { compareGroup: r.compareGroup, teacherId: user.id }, data: { chosen: false } }),
      db.aiReview.update({ where: { id }, data: { chosen: true } }),
    ]);
  }
  return { ok: true };
}
