import Link from "next/link";
import { notFound } from "next/navigation";
import { HidePublishedReport } from "@/components/placement/HidePublishedReport";
import { ReviewFlags } from "@/components/placement/Flag";
import { PlacementReview } from "@/components/placement/PlacementReview";
import { WsAssessmentStatus, wsAssessmentView } from "@/components/placement/WsAssessmentStatus";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { lastPublication, publicationStamp, reportDraft, storedReport } from "@/lib/placement/report-publication";
import { getT } from "@/lib/i18n/server";
import { getBank, RUBRICS, trackOf } from "@/lib/placement/bank";
import { skillTeacherText } from "@/lib/placement/production-feedback";
import { teacherReview } from "@/lib/placement/teacher-review";
import { PL_LEVELS, SECTIONS, STEPS, summarize } from "@/lib/placement/engine";
import { speechTranscript, transcriptDisplays } from "@/lib/placement/speech-transcript";
import { currentSpeakingLanguage } from "@/lib/placement/speaking-language";
import { approvedFinal } from "@/lib/placement/final-analysis";
import { wsReviewVersion } from "@/lib/placement/ws-review-confirmation";
import { manualCreditControls, withManualCredit } from "@/lib/placement/manual-credit";
import { reviewData } from "@/lib/placement/review";
import { doneOf, partsOf, stateOf } from "@/lib/placement/run";
import { PlacementParts } from "@/components/placement/AssignParts";
import { attemptHref, resultFilter, resultsHref } from "@/lib/placement/results-filter";

export const metadata = { title: "Placement test — проверка" };

export default async function PlacementReviewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ status?: string }> }) {
  const { t, lang } = await getT();
  const me = await requireUser("TEACHER");
  const { id } = await params;
  const filter = resultFilter((await searchParams).status);
  const back = resultsHref(filter);
  const reportHref = attemptHref(id, filter, "report");
  const a = await db.placementAttempt.findUnique({ where: { id }, include: { student: true } });
  if (!a || a.teacherId !== me.id) notFound();
  const st = stateOf(a.state);
  const flags = await db.placementFlag.findMany({
    where: { attemptId: id, userId: me.id, resolvedAt: null },
    select: { itemId: true, qid: true },
  });
  const { bank } = await getBank(trackOf(st.track));
  const scored = withManualCredit(a, st);
  const sm = summarize(scored, bank);
  const d = reviewData(id, scored, true);
  const manualCredits = manualCreditControls({ ...a, state: st, review: (a.review ?? {}) as Record<string, unknown> });
  // говорение на уроке: вопросы уровнем выше и ниже из заданий, которых ученик не видел
  const spLevel = st.speaking ? (st.items[st.speaking.id] as { level?: string })?.level : null;
  const usedSp = new Set([st.speaking?.id, ...(st.wsPrev ?? []).map((x) => x.id)]);
  const lessonQs = spLevel ? [-1, 1].map((dlt) => PL_LEVELS[PL_LEVELS.indexOf(spLevel as never) + dlt]).filter(Boolean).map((lv) => ({
    level: lv as string,
    questions: bank.speaking.filter((x) => x.level === lv && !usedSp.has(x.id)).flatMap((x) => x.questions.map((q) => q.q)).slice(0, 3),
  })).filter((x) => x.questions.length) : [];
  const studentHref = a.mode === "student" && a.student ? `/teacher/students/${a.student.id}?tab=tests` : null;
  const who = a.mode === "student" ? `${a.student?.name ?? ""} ${a.student?.lastName ?? ""}`.trim() : a.mode === "self" ? t("pl.you") : a.guestName ?? "";
  const loc = lang === "ru" ? "ru-RU" : "en-GB";
  const when = a.startedAt ?? a.createdAt;
  // разделы теста и даты: когда пройден каждый (тест можно дополнять разделами)
  const dfmt = (ms: number) => new Date(ms).toLocaleDateString(loc, { day: "numeric", month: "short", timeZone: me.timezone });
  // отчёт уже собран (сохранён) или отправлен ученику — «Редактировать отчёт» вместо «Сгенерировать»
  const stored = storedReport(a.review);
  const rep = reportDraft(stored);
  const canHidePublished = a.mode === "student" && a.status !== "new" && (a.status !== "reviewed" || !a.showResult)
    && stored.sent && stored.resultVisible === true && lastPublication(stored)?.schema === 1;
  const draft = teacherReview(a);
  const { wsAssessment: _wsAssessment, writingTeacherNotes: _writingTeacherNotes, speakingTeacherNotes: _speakingTeacherNotes, speechDisplay: _speechDisplay, ...editableReview } = draft.active;
  const wTeacherNote = skillTeacherText(draft.stored.writingTeacherNotes, st.writing?.id);
  const sTeacherNote = skillTeacherText(draft.stored.speakingTeacherNotes, st.speaking?.id);
  const rawTranscript = speechTranscript(st, draft);
  const transcript = { ...rawTranscript, displays: transcriptDisplays(draft.stored, rawTranscript.source) };
  const hasRep = !!(rep && (rep.sent || rep.student || rep.parent));
  const completionDates = SECTIONS.flatMap((section) => {
    const at = st.sdates?.[section];
    return typeof at === "number" && Number.isFinite(new Date(at).getTime()) ? [{ section, at }] : [];
  });
  const dates = Object.fromEntries(completionDates.map(({ section, at }) => [section, dfmt(at)]));
  const dayFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: me.timezone });
  const labelFormat = new Intl.DateTimeFormat(loc, { day: "numeric", month: "short", year: "numeric", timeZone: me.timezone });
  const byDay = new Map<string, { at: number; labels: string[] }>();
  const addDate = (at: number, label: string) => {
    if (!Number.isFinite(new Date(at).getTime())) return;
    const day = dayFormat.format(at);
    const entry = byDay.get(day);
    if (entry) entry.labels.push(label);
    else byDay.set(day, { at, labels: [label] });
  };
  if (a.submittedAt) addDate(a.submittedAt.getTime(), t("pl.reviewLastSubmission"));
  for (const { section, at } of completionDates) {
    addDate(at, t("pl.reviewSectionCompleted", { s: t(`pl.part.${section}`) }));
  }
  for (const extra of st.xs ?? []) {
    if (SECTIONS.includes(extra.kind) && PL_LEVELS.includes(extra.level) && typeof extra.at === "number") {
      addDate(extra.at, t("pl.reviewExtraAssigned", { s: t(`pl.part.${extra.kind}`), l: extra.level }));
    }
  }
  const dateGroups = [...byDay.values()].sort((a, b) => b.at - a.at);
  const final = approvedFinal(a.state, a.review);
  const teacherStatus = a.mode === "student" && a.status === "submitted" && final ? "reviewed" : a.status;
  const complete = a.status === "submitted" || a.status === "reviewed";
  const base = st.base !== undefined && !partsOf(st).includes("core") ? { sub: STEPS[st.base], from: st.baseFrom ?? "teacher" } : null;
  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <Link href={back} className="small muted">← {t("pl.backTests")}</Link>
      <div className="mt-2 mb-4 flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="m-0">Placement Test</h1>
            <span className={`pill ${teacherStatus === "reviewed" ? "green" : teacherStatus === "submitted" ? "orange" : "grey"}`}>{t(`pl.st.${teacherStatus}` as "pl.st.new")}</span>
          </div>
          {who && <h2 className="mt-1 mb-0 wrap-anywhere">
            {studentHref ? <Link className="alink" href={studentHref}>{who}</Link> : who}
          </h2>}
        </div>
        {(a.status === "submitted" || a.status === "reviewed") && (
          <span className="ml-auto flex flex-wrap items-center gap-2">
            {rep?.sent && <span className="small muted">{t("pl.repSent", { d: rep.sentAt ? new Date(rep.sentAt).toLocaleDateString(loc, { day: "numeric", month: "long", timeZone: me.timezone }) : "" })}</span>}
            {hasRep || final ? <Link href={reportHref} className="btn primary sm">{t(hasRep ? "pl.editReport" : "pl.genReport")}</Link>
              : <a href="#pl-final-review" className="btn secondary sm">{t("pl.final")}</a>}
          </span>
        )}
      </div>
      <div className="mb-5 flex flex-col gap-2">
        {!complete && <p className="muted m-0">{when.toLocaleDateString(loc, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: me.timezone })}</p>}
        {a.mode === "link" && a.guestContact && <p className="small muted m-0">{t("pl.contact")} · {a.guestContact}</p>}
        {dateGroups.length > 0 && <>
          <span className="small muted">{t("pl.reviewDates")}</span>
          <div className="flex flex-wrap items-start gap-2">
            {dateGroups.map(({ at, labels }) => <details key={at} className="min-w-0">
              <summary className="btn secondary sm" title={labels.join(" · ")}>{labelFormat.format(at)}</summary>
              <ul className="small muted my-2 ps-4">
                {labels.map((label, i) => <li key={i}>{label}</li>)}
              </ul>
            </details>)}
          </div>
        </>}
        {complete && completionDates.length === 0 && <p className="small muted m-0">{t("pl.reviewDatesUnknown")}</p>}
      </div>
      {canHidePublished && <HidePublishedReport id={id} expected={publicationStamp(stored)} />}
      {/* список разделов не нужен — даты выше; остаётся только «Добавить разделы» */}
      {a.mode === "student" && (a.status === "submitted" || a.status === "reviewed") && <div className="mb-5"><PlacementParts id={id} parts={partsOf(st)} done={doneOf(st)} dates={dates} canAdd compact /></div>}
      <div className="flex flex-col gap-6">
        <ReviewFlags key={id} initial={flags}>
        <PlacementReview master={st.assessmentVersion === "v1.3"} key={`${id}-${draft.regrading}-${st.writing?.id}-${transcript.source}`} transcript={transcript}
          speakingSubmitted={doneOf(st).includes("speaking")} speakingLanguage={currentSpeakingLanguage(st, draft.stored)}
          speakingAnnotationVersion={wsReviewVersion(st, draft.stored, "speaking")}
          regrading={draft.regrading} reportHref={reportHref} backHref={back}
          parts={partsOf(st)} dates={dates} base={base} who={who} reveal={a.reveal} manualCredits={manualCredits}
          wsReview={complete ? { writing: wsReviewVersion(st, draft.stored, "writing"), speaking: wsReviewVersion(st, draft.stored, "speaking") } : undefined} finalApproval={final ? { level: final.level, applied: !!final.appliedAt && (a.mode !== "student" || !a.studentId || !!a.checkpointId) } : undefined} hasStudentRecord={a.mode === "student" && !!a.studentId}
          id={id} teen={st.track === "teen"} lessonQs={lessonQs} mode={a.mode} status={a.status} level={a.level} showResult={a.showResult} tgSent={((a.review ?? {}) as { tgSentAt?: string }).tgSentAt ? new Date(((a.review ?? {}) as { tgSentAt: string }).tgSentAt).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: me.timezone }) : null} sm={sm} d={d}
          review={{ ...editableReview, writingTaskId: st.writing?.id, speakingTaskId: st.speaking?.id, wTeacherNote, sTeacherNote, report: rep } as never}
          assessment={{
            writing: d.writing && <WsAssessmentStatus kind="writing" view={wsAssessmentView(st, draft.stored, "writing")} lang={lang} timeZone={me.timezone} />,
            speaking: d.speaking && <WsAssessmentStatus kind="speaking" view={wsAssessmentView(st, draft.stored, "speaking")} lang={lang} timeZone={me.timezone} />,
          }}
          howTo={RUBRICS.how_to_decide_ru} sublevels={RUBRICS.sublevels_ru}
        />
        </ReviewFlags>
      </div>
    </div>
  );
}
