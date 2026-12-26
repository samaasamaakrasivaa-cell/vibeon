import "server-only";
import { publishedAnnotations, teacherPlacementNote, type PlacementScore } from "./ai-feedback";
import { approvedFinal } from "./final-analysis";
import { wsReviewLocked } from "./ws-review-confirmation";
import type { SkillTeacherNotes } from "./production-feedback";
import { teacherReview } from "./teacher-review";
import { getBank, trackOf } from "./bank";
import { finalHint, STEPS, summarize, type PLevel, type PState, type V6Topic } from "./engine";
import { assessedSkill, rubricOf, weakAt } from "./rubric";
import { withManualCredit } from "./manual-credit";
import { reviewData } from "./review";
import type { RInput, RSkill } from "./report";
import { reportDraft, storedReport } from "./report-publication";
import { speechSource } from "./speech-transcript";

type Attempt = Parameters<typeof withManualCredit>[0] & { mode: string; level: string | null; state?: unknown; review: unknown; guestName: string | null; student?: { name: string; lastName?: string | null } | null; submittedAt: Date | null; startedAt: Date | null; createdAt: Date };
type Marks = Record<string, number>;
const reportTopic = ({ id, name, nameEn, level, c, n, verdict }: V6Topic) => ({ id, name, nameEn, level, c, n, verdict });

/** Всё, что нужно для отчёта: входные данные для текстов, разбор ответов, оценки письма и говорения. */
export async function reportData(a: Attempt, st: PState, audience: "teacher" | "student" = "teacher") {
  const { bank } = await getBank(trackOf(st.track));
  const scored = withManualCredit(a, st, audience);
  const sm = summarize(scored, bank);
  const d = reviewData(a.id, scored, true);
  const approval = audience === "teacher" ? approvedFinal(a.state ?? st, a.review) : null;
  const rv = (approval ? teacherReview(a).active : a.review ?? {}) as { writing?: Marks; speaking?: Marks; comment?: string; teacherObservation?: string; lesson?: { level: string; marks: Marks } | null; wNote?: string; sNote?: string; wc?: Record<string, string>; sc?: Record<string, string>; ai?: Partial<Record<"writing" | "speaking", PlacementScore & { source?: string; transcripts?: string[] }>> };
  const notes = a.review as { writingTeacherNotes?: SkillTeacherNotes; speakingTeacherNotes?: SkillTeacherNotes } | null;
  const needsApproval = (kind: "writing" | "speaking", skillNotes: SkillTeacherNotes | undefined) => {
    const task = st[kind];
    return !!(task && skillNotes?.[task.id]?.generated && !wsReviewLocked(st, a.review, kind));
  };
  const writingNeedsApproval = needsApproval("writing", notes?.writingTeacherNotes);
  const speakingNeedsApproval = needsApproval("speaking", notes?.speakingTeacherNotes);
  const showWritingAssessment = audience === "teacher" || !writingNeedsApproval;
  const showSpeakingAssessment = audience === "teacher" || !speakingNeedsApproval;
  const set = rubricOf(rv as never), W = set.writing, S = set.speaking, weak = weakAt(set);
  const w = showWritingAssessment ? rv.writing ?? {} : {};
  const s = showSpeakingAssessment ? rv.speaking ?? {} : {};
  const wStep = d.writing ? assessedSkill(set, "writing", w, d.writing.level as PLevel, st.track === "teen", st.assessmentVersion === "v1.3") : null;
  const sTask = d.speaking ? assessedSkill(set, "speaking", s, d.speaking.level as PLevel, st.track === "teen", st.assessmentVersion === "v1.3") : null;
  const sLesson = showSpeakingAssessment && rv.lesson ? assessedSkill(set, "speaking", rv.lesson.marks, rv.lesson.level as PLevel, st.track === "teen", st.assessmentVersion === "v1.3") : null;
  const sStep = sLesson ?? sTask;
  const speakingLesson = sLesson === null ? null : rv.lesson;
  const speakingMarks = speakingLesson?.marks ?? s;
  const grammarStep = Object.values(sm.core).some((row) => row.grammar[1] > 0) ? sm.coreStep : null;
  const parts = [grammarStep, sm.vstep, sm.readStep, sm.listenStep, wStep, sStep];
  const hint = finalHint(parts, st.assessmentVersion === "v1.3");
  const sub = (x: number | null | undefined) => (typeof x === "number" ? STEPS[x] : null);
  const skills: Record<RSkill, string | null> = { core: sub(grammarStep), vocab: sub(sm.vstep), reading: sub(sm.readStep), listening: sub(sm.listenStep), writing: sub(wStep), speaking: sub(sStep) };
  const name = a.mode === "student" ? `${a.student?.name ?? ""} ${a.student?.lastName ?? ""}`.trim() : a.guestName ?? "";
  const input: RInput = {
    ...(st.assessmentVersion && hint===null && {partial:true}), name, teen: st.track === "teen", level: approval?.level ?? a.level ?? sub(hint), skills, vweak: sm.vweak, comment: [audience === "teacher" ? rv.teacherObservation : undefined, rv.comment].filter(Boolean).join("\n\n"),
    families: sm.families.map((f) => { const r = f.lvl[1] >= 2 ? f.lvl : f.all; return { id: f.id, name: f.name, c: r[0], n: r[1] }; }),
    grammarDetail: sm.v6?.found ? { level: sm.v6.found, topics: sm.v6.topics.map(reportTopic), base: sm.v6.base.map(reportTopic), coverageKnown: sm.v6.coverageKnown, samples: sm.v6.samples } : undefined,
    // Для прежнего формата теста доступны итоги по группам.
    gweak: sm.v6?.found ? undefined : sm.groups.filter((g) => g.c < g.n && g.c / g.n < 0.8).sort((x, y) => (y.n - y.c) - (x.n - x.c)).map((g) => g.name),
    wsWeak: [
      ...W.filter((c) => typeof w[c.id] === "number" && w[c.id] <= weak).map((c) => ({ kind: "writing" as const, id: c.id, name: c.name_ru, v: w[c.id] })),
      ...S.filter((c) => typeof speakingMarks[c.id] === "number" && speakingMarks[c.id] <= weak).map((c) => ({ kind: "speaking" as const, id: c.id, name: c.name_ru, v: speakingMarks[c.id] })),
    ],
  };
  // комментарий преподавателя к оценке — рядом с баллами в отчёте
  const writingNote = showWritingAssessment
    ? (audience === "teacher" ? teacherPlacementNote(rv.wNote, rv.ai?.writing) : rv.wNote ?? "") : "";
  const writing = d.writing && {
    ...d.writing, note: writingNote,
    ...(audience === "teacher" && wsReviewLocked(st, a.review, "writing") ? {
      annotations: publishedAnnotations(rv.ai?.writing?.edits, d.writing.text, 0),
    } : {}),
    marks: W.map((c) => ({ id: c.id, name: c.name_ru, v: typeof w[c.id] === "number" ? w[c.id] : null,
      note: showWritingAssessment ? rv.wc?.[c.id] ?? "" : "" })),
  };
  const speakingLevel = speakingLesson?.level ?? d.speaking?.level;
  const speech = rv.ai?.speaking;
  const transcripts = audience === "teacher" && !speakingLesson && speech?.source === speechSource(st) && wsReviewLocked(st, a.review, "speaking")
    ? d.speaking?.questions.flatMap(({ q }, index) => {
      const text = speech?.transcripts?.[index];
      return text?.trim() ? [{ number: index + 1, question: q, text, annotations: publishedAnnotations(speech?.edits, text, index) }] : [];
    }) : undefined;
  const speaking = speakingLevel && showSpeakingAssessment ? {
    level: speakingLevel, ...(transcripts?.length ? { transcripts } : {}), note: audience === "teacher" ? teacherPlacementNote(rv.sNote, rv.ai?.speaking) : rv.sNote ?? "",
    marks: S.map((c) => ({ id: c.id, name: c.name_ru, v: typeof speakingMarks[c.id] === "number" ? speakingMarks[c.id] : null, note: rv.sc?.[c.id] ?? "" })),
  } : null;
  return { input, d, writing, writingNeedsApproval, speaking, speakingNeedsApproval, max: set.max, saved: reportDraft(storedReport(a.review)), finalLevel: a.level, date: (a.submittedAt ?? a.startedAt ?? a.createdAt).toISOString() };
}
export type ReportDataT = Awaited<ReturnType<typeof reportData>>;
