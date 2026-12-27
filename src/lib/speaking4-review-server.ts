import { decisionIssue, groupCounts, type LanguageReview } from "./ege-language-groups";
import "server-only";
import { hasStoredRecording } from "./storage";
import { newAssessmentVersion, readOnlyAssessment } from "./assessment-profiles";
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { speechAnswerSource } from "./ai/speech-answer-source";
import { conditionTaskIds, lockConditionTasks } from "./ege-condition-server";
import { currentSpeaking4Condition, savedSpeaking4Condition, speaking4Scope } from "./ege-speaking-4-server";
import { criteriaSlot, criteriaSlots, criteriaWriting, readWritingWork, writingField, writingLiveKey, writingValues, type WritingWork } from "./homework-writing";
import { criteriaStoreKey, currentEge38Publication, ege38Source, slotLanguageField, writingLanguageRevision } from "./homework-writing-publication";
import { imageAnswerOn } from "./tasks/image-answer";
import {
  publishedSpeakingMarks, soundPositions, soundConflict,
  legacyPositions,
  audioLanguageMarks,
  acceptedMarks,
  previewSpeaking4,

  speaking4Report,
  speaking4WritingApproval,
  writtenLanguageMarks,
  type Speaking4Action,
  type Speaking4Draft,
  type Speaking4Mark,
  type Speaking4ReviewState,
} from "./speaking4-review";
import { analyzeSpeaking4 } from "./speaking4-analysis";

type Client = Prisma.TransactionClient;
type Task = { id: string; type: string; content: string; options?: unknown };
type Answer = { id: string; attempts: number; status?: string; payload: unknown };
type Selection = { taskId: string; batchId?: string; slot?: string };
type Language = { text: string; marks: Speaking4Mark[]; until: number; reviewId?: string };
export type Speaking4Workflow = Speaking4ReviewState & {
  language?: Language;
  binding?: string;
  pending?: { id: string; at: number };
  resolutions?: { author: string; at: string; binding: string; before: Speaking4Draft["input"]["aspects"];
    after: Speaking4Draft["input"]["aspects"]; readings: Speaking4Draft["readings"]; range: [number, number] }[];
};

function sourceKey(work: WritingWork, task: Task, answer?: Answer, slot?: string) {
  if (!answer) return;
  const field = criteriaWriting(task) ? criteriaSlot(task, slot) : undefined;
  if (criteriaWriting(task) && !field) return;
  if (!criteriaWriting(task) && !["record", "speak"].includes(task.type)) return;
  const payload = answer.payload as { text?: unknown; val?: unknown; rounds?: { at?: unknown }[]; recording?: unknown } | null;
  const identity = field ? writingValues(task, answer.payload)[field] : speechAnswerSource(payload)?.fingerprint;
  // Audio still needs an explicit submit. A filled typed essay can be checked before it.
  if (answer.status === "DRAFT" && !criteriaWriting(task)) return;
  if (typeof identity !== "string" || !identity.trim()) return;
  const parts = task.type === "essay"
    ? [task.id, task.type, task.content, answer.id, answer.attempts, Array.isArray(payload?.rounds) ? payload.rounds.at(-1)?.at : null, work.exercises[task.id]?.attempts?.length ?? 0, identity]
    : [task.id, task.type, field ?? null, task.content, answer.id, answer.attempts, Array.isArray(payload?.rounds) ? payload.rounds.at(-1)?.at : null, work.exercises[task.id]?.attempts?.length ?? 0, identity];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// Only for an authorized snapshot, after scoping the assignment to this learner.
export function currentSpeaking4Publication(work: WritingWork, task: Task, answer?: Answer, slot?: string) {
  const field = criteriaWriting(task) ? criteriaSlot(task, slot) : undefined;
  if (criteriaWriting(task) && !field) return;
  const storeKey = field ? criteriaStoreKey(task, field) : task.id;
  const record = work.speaking4ByTask?.[storeKey];
  if (!record?.published || !record.source || record.source !== sourceKey(work, task, answer, field)) return;
  const report = speaking4Report.safeParse(record.published);
  return report.success ? report.data : undefined;
}

export function currentSpeaking4Publications(work: WritingWork, task: Task, answer?: Answer) {
  if (task.type !== "image" || !criteriaWriting(task)) return;
  const reports = Object.fromEntries(criteriaSlots(task).flatMap((slot) => {
    const report = currentSpeaking4Publication(work, task, answer, slot);
    return report ? [[slot, report] as const] : [];
  }));
  return Object.keys(reports).length ? reports : undefined;
}

function typedWorkflow(row: Speaking4Workflow, work: WritingWork, task: Task, answer: Answer, slot?: string): Speaking4Workflow {
  const fieldKey = criteriaSlot(task, slot) ?? "text";
  const approval = currentEge38Publication(work, task, answer, fieldKey)?.language;
  const field = writingField.safeParse(slotLanguageField(approval, fieldKey));
  const text = writingValues(task, answer.payload)[fieldKey];
  if (!field.success || field.data.text !== text) {
    // Keep an approval saved by the previous teacher workflow for this exact attempt.
    if (!speaking4WritingApproval.safeParse(row.approved).success) return row;
    return { assessmentVersion: row.assessmentVersion, source: row.source, version: row.version, published: row.published };
  }
  const language = { text, marks: writtenLanguageMarks(field.data), until: text.length };
  const approved = writingLanguageRevision(ege38Source(work, task, answer, fieldKey), field.data);
  if (row.approved === approved) return { ...row, language };
  return { assessmentVersion: row.assessmentVersion, source: row.source, version: row.version, published: row.published, approved, language };
}

async function context(client: Client, id: string, teacherId: string, selection: Selection, lock = false) {
  const { taskId, slot } = selection;
  if (lock)
    await client.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${id} AND "teacherId" = ${teacherId} FOR UPDATE`;
  const lesson = await client.lessonInstance.findFirst({
    where: { id, teacherId },
    select: { live: true, student: { select: { id: true, name: true, lastName: true, teacherId: true } } },
  });
  if (!lesson?.student || lesson.student.teacherId !== teacherId) return;
  const studentId = lesson.student.id;
  let scope = await speaking4Scope(client, id, teacherId, selection);
  if (!scope) return;
  const candidate = lock ? await savedSpeaking4Condition(client, scope) : undefined;
  if (lock) {
    // Keep the confirm lock order. Re-read all source Tasks after their locks are held.
    const ids = conditionTaskIds(taskId, candidate?.sourceId ?? taskId);
    await lockConditionTasks(client, teacherId, ids ?? [taskId]);
    scope = await speaking4Scope(client, id, teacherId, selection);
    if (!scope) return;
    await client.$queryRaw`SELECT id FROM "Answer" WHERE "lessonInstanceId"=${id} AND "studentId"=${studentId} AND "taskId"=${taskId} FOR UPDATE`;
    await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.key},0))`;
  }
  const answer = await client.answer.findUnique({
    where: { lessonInstanceId_taskId_studentId: { lessonInstanceId: id, studentId, taskId } },
  });
  const work = readWritingWork(lesson.live);
  const field = criteriaWriting(scope.essay) ? criteriaSlot(scope.essay, slot) : undefined;
  if (criteriaWriting(scope.essay) && !field) return;
  const source = sourceKey(work, scope.essay, answer ?? undefined, field);
  if (!source || !answer) return;
  const speechWorkflow = !criteriaWriting(scope.essay);
  const mode = speechWorkflow && speechAnswerSource(answer.payload)?.recording ? ("audio" as const) : ("typed" as const);
  const storeKey = field ? criteriaStoreKey(scope.essay, field) : taskId;
  const prior = work.speaking4ByTask?.[storeKey];
  const current: Speaking4Workflow = prior?.source === source ? prior : { source, version: "new" };
  // A typed submission in a record/speak task still uses the source-bound speech grammar workflow.
  // Preserve any historical publication, but do not reuse an old audio-scoring draft for text only.
  const row = !speechWorkflow ? typedWorkflow(current, work, scope.essay, answer, field)
    : mode === "typed" && current.draft?.input.mode === "audio"
      ? { ...current, draft: undefined, review: undefined, binding: undefined }
      : current;
  const saved = await savedSpeaking4Condition(client, scope);
  const confirmed = !lock || candidate?.binding === saved?.binding
    ? await currentSpeaking4Condition(client, scope, saved)
    : undefined;
  const teacher = await client.user.findUnique({ where: { id: teacherId }, select: { name: true, lastName: true } });
  const names = [lesson.student.name, lesson.student.lastName, teacher?.name, teacher?.lastName].flatMap((n) =>
    n ? [n, ...n.split(/\s+/u)] : [],
  );
  const save = async (value: Speaking4Workflow) => {
    value.assessmentVersion = row.assessmentVersion ?? (row.version === "new" ? newAssessmentVersion("speaking4") : undefined);
    value.version = randomUUID();
    work.speaking4ByTask = { ...work.speaking4ByTask, [storeKey]: value };
    await client.lessonInstance.update({
      where: { id },
      data: {
        live: JSON.parse(
          JSON.stringify({
            ...(lesson.live as object),
            [writingLiveKey]: work,
          }),
        ) as Prisma.InputJsonValue,
      },
    });
  };
  return { mode, speechWorkflow, answer, confirmed, row, names, save };
}

function state(row: Speaking4Workflow, binding?: string): Speaking4ReviewState {
  return {
    assessmentVersion: row.version === "new" ? newAssessmentVersion("speaking4") : row.assessmentVersion,
    readOnly: readOnlyAssessment("speaking4", row.assessmentVersion),
    source: row.source,
    version: row.version,
    approved: row.approved,
    published: row.published,
    soundReview: binding && binding === row.binding && row.language && row.draft?.input.mode === "audio"
      ? soundPositions(row.language.text.slice(0,row.language.until),row.language.marks) : undefined,
    review: binding && binding === row.binding ? row.review : undefined,
    legacy: binding && binding === row.binding && row.draft && row.language && !row.review
      ? legacyPositions(row.language.text.slice(0, row.language.until), row.language.marks) : undefined,
    draft: binding && binding === row.binding ? row.draft : undefined,
    marks: row.language?.marks,
    until: row.language?.until,
    reviewId: row.language?.reviewId,
  };
}
export async function getSpeaking4Review(id: string, teacherId: string, selection: Selection) {
  const data = await context(db, id, teacherId, selection);
  return data && state(data.row, data.confirmed?.binding);
}

async function validSpeechLanguage(
  client: Client,
  teacherId: string,
  answer: Answer & { lessonInstanceId: string; studentId: string },
  command: Extract<Speaking4Action, { action: "language" }>,
) {
  const { text, marks, until } = command;
  const asr = marks.filter((m) => m.kind === "transcription");
  if (asr.some((m, index) => asr.slice(index + 1).some((other) => m.start < other.end && m.end > other.start))) return false;
  if (
    !text.slice(0, until).trim() ||
    until > text.length ||
    marks.some((m) => m.end > text.length || m.start >= m.end || (m.start < until && m.end > until))
  )
    return false;
  const speech = speechAnswerSource(answer.payload);
  const fingerprint = speech?.fingerprint;
  if (!command.reviewId || !fingerprint || !speech) return false;
  if (speech.recording && !await hasStoredRecording(answer.lessonInstanceId, speech.recording)) return false;
  if (!speech.recording && (until !== text.length || marks.some(m => m.kind === "pronunciation" || m.kind === "transcription"))) return false;
  const row = await client.aiReview.findFirst({
    where: {
      teacherId,
      lessonInstanceId: answer.lessonInstanceId,
      studentId: answer.studentId,
      taskId: command.taskId,
      taskType: "speech_transcript",
      draft: { path: ["speech", "mode"], equals: "grammar" },
      input: { path: ["speech_source"], equals: fingerprint },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, input: true, draft:true, final:true },
  });
  if (row?.id !== command.reviewId || (row.input as { student_text?: string }).student_text !== text) return false;
  const current = (row.final ?? row.draft) as unknown as import("./ai/check-core").CheckResult;
  if (!Array.isArray(current?.edits) || (current.speech?.workflow && !current.speech.confirmed)) return false;
  const expected = acceptedMarks(audioLanguageMarks(current).filter(m => !!speech.recording || (m.kind !== "pronunciation" && m.kind !== "transcription")), text, until);
  return expected.length===marks.length && expected.every((m,i)=>{
    const choice=marks[i];
    return m.start===choice.start && m.end===choice.end && m.kind===choice.kind && m.note===choice.note &&
      m.countsAsError===choice.countsAsError && (m.kind==="transcription" ?
        choice.suggestion===m.replacement && (!choice.replacement || choice.replacement===m.replacement) :
        choice.replacement===m.replacement);
  });
}

const conflict = { status: 409, error: "stale" } as const;
export async function changeSpeaking4(id: string, teacherId: string, cmd: Speaking4Action) {
  const first = await db.$transaction(async (tx) => {
    const data = await context(tx, id, teacherId, cmd, true);
    if (!data) return { status: 404 } as const;
    const { row, mode, speechWorkflow, answer, confirmed, save } = data;
    if (readOnlyAssessment("speaking4", row.assessmentVersion) || cmd.source !== row.source || cmd.version !== row.version) return conflict;
    if (cmd.action === "language") {
      if (!speechWorkflow || !(await validSpeechLanguage(tx, teacherId, answer, cmd))) return conflict;
      const language = {
        text: cmd.text,
        marks: acceptedMarks(cmd.marks, cmd.text, cmd.until),
        until: cmd.until,
        reviewId: cmd.reviewId,
      };
      const next = { source: row.source, version: row.version, published: row.published, language, approved: randomUUID() };
      await save(next);
      return { status: 200, data: state(next) } as const;
    }
    const language = row.language;
    if (!confirmed || cmd.binding !== confirmed.binding || !language || cmd.approved !== row.approved) return conflict;
    if (
      speechWorkflow &&
      !(await validSpeechLanguage(tx, teacherId, answer, {
        ...language,
        action: "language",
        taskId: cmd.taskId,
        source: row.source,
        version: row.version,
      }))
    )
      return conflict;
    const text = language.text.slice(0, language.until);
    if (cmd.action === "publish") {
      const draft = cmd.draft;
      if (
        draft.input.mode !== mode ||
        (mode === "typed" && draft.input.audioReviewed) ||
        draft.input.alternatives?.length ||
        (!draft.manual && (!row.draft || row.binding !== cmd.binding))
      )
        return conflict;
      // AI depth belongs to the stored proposal. A teacher decision is explicit.
      if (draft.rubricMode && (!row.draft || row.binding !== cmd.binding)) return conflict;
      if (draft.rubricMode && draft.depth !== undefined && draft.depth !== row.draft?.depth) return conflict;
      // Alternatives come only from the current proposal, never from a browser payload.
      draft.readings = row.binding === cmd.binding && (!draft.manual || draft.checkedReadings || draft.readings) ? row.draft?.readings : undefined;
      draft.depth = row.binding === cmd.binding ? row.draft?.depth : undefined;
      const review = row.binding === cmd.binding
        ? row.review ?? (draft.choices && row.draft ? legacyPositions(text, language.marks) : undefined)
        : undefined;
      const score = previewSpeaking4(draft);
      if (!score) return { status: 422, error: "incomplete" } as const;
      if (review && !draft.manual && !draft.choices) draft.choices = review.confirmed ?? review.suggested;
      if (draft.choices) {
        if (!review || (score.k1 > 0 && decisionIssue(review,draft.choices,true))) return conflict;
        const counts = groupCounts(review, draft.choices);
        const lg = draft.input.language.lg;
        if (!counts || !lg || counts.total !== lg.total || counts.gross !== lg.gross) return conflict;
      }
      const sound = mode === "audio" ? soundPositions(text,language.marks) : undefined;
      if (draft.soundChoices) {
        if (!sound || !draft.input.audioReviewed || draft.input.language.phoneticsCap != null ||
            (score.k1 > 0 && decisionIssue(sound,draft.soundChoices,true))) return conflict;
        const actual = groupCounts(sound,draft.soundChoices);
        const f = draft.input.language.phonetics;
        if (!actual || !f || f.total !== actual.total || f.gross !== actual.gross) return conflict;
      } else if (score.k1 > 0 && soundConflict(sound,draft.input) && !draft.soundNote?.trim()) return conflict;
      const marks = publishedSpeakingMarks(text, language.marks, {
        choices: draft.choices ?? review?.confirmed,
        soundChoices: draft.soundChoices,
      });
      const published = speaking4Report.parse({ ...draft, ...score, mode, text, marks,
        estimated: draft.input.spokenSource === "estimate" && score.k1 > 0 ? true : undefined });
      const keepProposal = draft.manual && !draft.choices && !!review;
      const next = { ...row, published, draft: keepProposal ? row.draft : draft,
        review: score.k1 > 0 && review && draft.choices ? { ...review, confirmed: draft.choices } : review,
        binding: cmd.binding, pending: undefined };
      if (draft.readings?.length && row.draft && draft.checkedReadings) {
        next.resolutions = [...(row.resolutions ?? []), { author:teacherId, at:new Date().toISOString(), binding:cmd.binding,
          before:row.draft.input.aspects, after:draft.input.aspects, readings:draft.readings, range:score.range }];
      }
      await save(next);
      return { status: 200, data: state(next, cmd.binding) } as const;
    }
    if (row.pending && Date.now() - row.pending.at < 65_000) return { status: 429 } as const;
    const pending = { id: randomUUID(), at: Date.now() };
    await save({ ...row, pending });
    return {
      status: 202,
      pending,
      params: { teacherId, mode, names: data.names, condition: confirmed.condition, text, marks: language.marks },
    } as const;
  });
  if (first.status !== 202 || cmd.action !== "analyze") return first;
  let review: LanguageReview | undefined;
  let draft: Speaking4Draft | undefined,
    error = "provider";
  try {
    draft = await analyzeSpeaking4(first.params, (value) => { review = value; });
  } catch (e) {
    if (e instanceof Error && /^(format|format_aspects|format_language|format_json|input_size|evidence|truncated|timeout|off|limit|tariff)$/.test(e.message)) error = e.message;
  }
  return db.$transaction(async (tx) => {
    const data = await context(tx, id, teacherId, cmd, true);
    if (
      !data ||
      readOnlyAssessment("speaking4", data.row.assessmentVersion) || data.row.source !== cmd.source ||
      data.row.pending?.id !== first.pending.id ||
      data.row.approved !== cmd.approved ||
      data.confirmed?.binding !== cmd.binding
    )
      return conflict;
    if (
      data.speechWorkflow &&
      (!data.row.language ||
        !(await validSpeechLanguage(tx, teacherId, data.answer, {
          ...data.row.language,
          action: "language",
          taskId: cmd.taskId,
          source: data.row.source,
          version: data.row.version,
        })))
    )
      return conflict;
    // Retain teacher decisions only for exactly the same binding and occurrences.
    const prior = data.row.review;
    if (draft && review && prior?.confirmed && prior.version === review.version && data.row.binding === cmd.binding &&
        review.entries.length === prior.entries.length && review.entries.every((item,i) => {
          const old = prior.entries[i];
          return item.start === old.start && item.kind === old.kind && item.quote === old.quote && item.correction === old.correction;
        }) && !decisionIssue(review,prior.confirmed,true)) {
      review.confirmed = prior.confirmed;
      const { total, gross } = groupCounts(review)!;
      draft.input.language.lg = { total, gross };
    }
    const next = { ...data.row, pending: undefined, ...(draft ? { draft, review, binding: cmd.binding } : {}) };
    await data.save(next);
    return { status: draft ? 200 : 422, data: state(next, cmd.binding), error: draft ? undefined : error };
  });
}
