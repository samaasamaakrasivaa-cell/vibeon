"use client";
import type { TranscriptDisplay } from "@/lib/placement/speech-transcript";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { addSpeakingToLesson, aiScore, approvePlacementFinal, assignExtraWS, correctPlacementTranscript, decidePlacementAnnotation, decidePlacementRubric, deletePlacement, editSpeechDisplay, finalizePlacement, requestPlacementFinalAnalysis, saveReview, saveSpeechTranscript, sendResultTelegram, setShowResult, type ReviewInput } from "@/lib/placement/actions";
import { AnnotatedResponse } from "./AnnotatedResponse";
import { timingForSpan, type RecognizedSpeech, type WordTiming } from "@/lib/ai/speechkit-transcript";
import { annotationRevision, type AnnotationDecision, type ResponseEdit } from "@/lib/placement/ai-feedback";
import { transcribePlacement, transcribe } from "../ai/audio";
import type { PlScore } from "@/lib/ai/tasks";
import { BASE, finalHint, PL_LEVELS, STEPS, type PLevel, type Summary } from "@/lib/placement/engine";
import type { ReviewData } from "@/lib/placement/review";
import { describe5, gateKey, RUB_V1, RUB_V2, stepBy, type Rubric } from "@/lib/placement/rubric";
import { useRun } from "../courses/useRun";
import { Dictate } from "../ai/Dictate";
import { Icon } from "../Icon";
import { fmtSec, type ManualCredits } from "./PlacementAnswers";
import { Block, ReviewInsights } from "./ReviewInsights";
import type { FinalAnalysis } from "@/lib/placement/final-analysis";
import { missingTeacherExample, teacherPlacementNote } from "@/lib/placement/ai-feedback";
import type { WsReviewVersion } from "@/lib/placement/ws-review-confirmation";
import type { DictKey } from "@/lib/i18n/dict";

type Marks = Record<string, number>;
type LegacyReview = {
  at?: string; level?: string | null; writing?: Marks; speaking?: Marks; wc?: Record<string, string>; sc?: Record<string, string>;
  lesson?: { level: string; marks: Marks }; ai?: Partial<Record<"writing" | "speaking", PlScore>>;
};
export type ReviewProps = {
  id: string; mode: string; status: string; level: string | null; showResult: boolean; teen?: boolean; tgSent?: string | null;
  reportHref: string; backHref: string;
  sm: Summary; d: ReviewData; review: { legacyReview?: LegacyReview; writing?: Record<string, unknown>; speaking?: Record<string, unknown>; points?: boolean[]; comment?: string; teacherObservation?: string; writingTaskId?: string; speakingTaskId?: string; wTeacherNote?: string; sTeacherNote?: string; wNote?: string; sNote?: string; wc?: Record<string, string>; sc?: Record<string, string>; lesson?: { level: string; marks: Record<string, unknown> } | null; report?: { student?: unknown; parent?: unknown; sent?: boolean; sentAt?: string }; ai?: Partial<Record<"writing" | "speaking", PlScore & { at?: string; level?: string; transcripts?: string[]; source?: string }>> };
  lessonQs: { level: string; questions: string[] }[]; // говорение на уроке: вопросы уровнем выше и ниже
  transcript: { source: string; texts: string[]; matched: boolean; english: number[]; timings?: WordTiming[][]; displays?: Record<string, TranscriptDisplay> }; regrading: boolean; howTo: string; sublevels: string;
  parts?: string[]; dates?: Record<string, string>; // разделы теста и даты, когда каждый пройден
  base?: { sub: string; from: "test" | "teacher" } | null; // грамматику не проверяли: от какого уровня шли остальные разделы
  who?: string; reveal?: string[]; // имя ученика (для PDF таблицы и списков) и скрипты, открытые ученику
  manualCredits?: ManualCredits;
  hasStudentRecord?: boolean;
  finalApproval?: { level: string; applied: boolean };
  wsReview?: Partial<Record<"writing" | "speaking", WsReviewVersion>>;
  assessment?: { writing: React.ReactNode; speaking: React.ReactNode };
};
const nums = (m?: Record<string, unknown>): Marks => Object.fromEntries(Object.entries(m ?? {}).filter(([, v]) => typeof v === "number")) as Marks;
const prevLevel = (l: string) => PL_LEVELS[Math.max(0, PL_LEVELS.indexOf(l as PLevel) - 1)];

const pct = (r?: [number, number]) => (r && r[1] ? Math.round((r[0] / r[1]) * 100) : null);
const cell = (r?: [number, number]) => (r && r[1] ? <><b>{pct(r)}%</b> <span className="muted">{r[0]}/{r[1]}</span></> : <span className="muted">—</span>);

/** Проверка вводного теста учителем: таблица по навыкам, оценки письма и говорения по критериям, итог. */
// На какой экзамен Cambridge опираются критерии уровня задания (для A1 у взрослых экзамена нет — шкала CEFR)
const EXAM: Record<string, string> = { A1: "шкала CEFR A1", A2: "A2 Key", B1: "B1 Preliminary", B2: "B2 First", C1: "C1 Advanced" };
const EXAM_TEEN: Record<string, string> = { A1: "A1 Movers", A2: "A2 Key for Schools", B1: "B1 Preliminary for Schools", B2: "B2 First for Schools", C1: "C1 Advanced" };

/** Комментарий к критерию: поле всегда под шкалой 0–3. Заполнил — уйдёт в отчёт; пусто — ничего не выводится. */
function CritNote({ v, onChange, locked }: { v: string; onChange: (v: string) => void; locked: boolean }) {
  const { t } = useT();
  const ref = useRef<HTMLTextAreaElement>(null);
  // высота по тексту: сохранённый комментарий виден целиком
  useEffect(() => { const el = ref.current; if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }, [v]);
  return <textarea ref={ref} className="textarea critnote" rows={1} value={v} readOnly={locked} onChange={(e) => onChange(e.target.value)} placeholder={t("pl.skillStudentReason")} aria-label={t("pl.skillStudentReason")} />;
}

export function PlacementReview(p: ReviewProps) {
  const RS = RUB_V2, MAX = RS.max, GATE = gateKey(RS);
  const SCORES = Array.from({ length: MAX + 1 }, (_, k) => k);
  const { t, lang } = useT();
  const { run, pending, error, setError } = useRun();
  const [w, setW] = useState<Marks>(nums(p.review.writing));
  const [s, setS] = useState<Marks>(nums(p.review.speaking));
  // ИИ-проверка: баллы-подсказки по критериям уровня задания (учитель правит), обоснования и вывод
  const [ai, setAi] = useState(p.review.ai ?? {});
  const [aiBusy, setAiBusy] = useState<"" | "writing" | "speaking" | "transcript">("");
  const [aiErr, setAiErr] = useState<{ kind: string; msg: string } | null>(null);
  const [texts, setTexts] = useState(p.transcript.matched ? p.transcript.texts : []);
  const [english, setEnglish] = useState(p.transcript.english);
  const [timings, setTimings] = useState(p.transcript.timings ?? []);
  const [displays, setDisplays] = useState(Object.fromEntries(Object.entries(p.transcript.displays ?? {}).map(([index, display]) => [
    index, p.transcript.english.includes(Number(index)) ? display : { phonetics: display.phonetics },
  ])));
  const [displayBusy, setDisplayBusy] = useState<Record<number, boolean>>({});
  const [displayError, setDisplayError] = useState<Record<number, boolean>>({});
  const [phoneticsError, setPhoneticsError] = useState<Record<number, boolean>>({});
  const preparing = useRef(new Map<number, Promise<void>>());
  const speechDetails = useRef<Record<number, HTMLDetailsElement | null>>({});
  const legacyTexts = p.transcript.matched ? [] : p.transcript.texts;
  const speechQuestions = p.d.speaking?.questions ?? [];
  const recordedSpeech = speechQuestions.filter((q) => q.url).length;
  const needsTranscript = speechQuestions.some((q, i) => q.url && (!english.includes(i) || !texts[i]?.trim()));

  async function readRecording(url: string) {
    const audio = await fetch(url);
    if (!audio.ok) throw new Error("fail");
    return transcribePlacement(await audio.blob());
  }

  async function saveTexts(next: (RecognizedSpeech | null)[]) {
    const saved = await saveSpeechTranscript(p.id, p.transcript.source, next.map((answer) => answer?.text ?? ""),
      next.map((answer) => answer?.words ?? []));
    if (!saved.ok || !saved.texts || !saved.english) throw new Error(saved.ok ? "fail" : saved.error);
    const confirmed = new Set(saved.english);
    setTexts((current) => saved.texts!.map((text, i) => confirmed.has(i) ? text : current[i] || text));
    setEnglish((current) => [...new Set([...current, ...confirmed])]);
    if (saved.timings) setTimings(saved.timings);
    return saved.texts;
  }

  function prepareSpeechDisplay(question: number, suppliedText?: string) {
    const pending = preparing.current.get(question);
    if (pending) return pending;
    if (displays[question]?.text || !speechQuestions[question]?.url) return Promise.resolve();
    const operation = (async () => {
      setDisplayBusy((current) => ({ ...current, [question]: true }));
      setDisplayError((current) => ({ ...current, [question]: false }));
      try {
        const text = suppliedText || (english.includes(question) ? texts[question] : "");
        if (!text?.trim()) {
          const raw = await readRecording(speechQuestions[question].url!);
          if (!raw.text.trim()) throw new Error("emptySpeech");
          await saveTexts(speechQuestions.map((_, index) => index === question ? raw : null));
        }
        const result = await editSpeechDisplay(p.id, p.transcript.source, question);
        if (!result.ok || !result.display) throw new Error("fail");
        setDisplays((current) => ({ ...current, [question]: result.display! }));
      } catch {
        setDisplayError((current) => ({ ...current, [question]: true }));
      } finally {
        preparing.current.delete(question);
        setDisplayBusy((current) => ({ ...current, [question]: false }));
      }
    })();
    preparing.current.set(question, operation);
    return operation;
  }

  async function savePhonetics(question: number, phonetics: string) {
    setDisplayBusy((current) => ({ ...current, [question]: true }));
    setPhoneticsError((current) => ({ ...current, [question]: false }));
    try {
      const result = await editSpeechDisplay(p.id, p.transcript.source, question, phonetics);
      if (!result.ok || !result.display) throw new Error("fail");
      setDisplays((current) => ({ ...current, [question]: result.display! }));
    } catch { setPhoneticsError((current) => ({ ...current, [question]: true })); }
    finally { setDisplayBusy((current) => ({ ...current, [question]: false })); }
  }

  const getTexts = async () => {
    if (!needsTranscript && texts.some((x) => x.trim())) return texts;
    const responses = await Promise.allSettled(speechQuestions.map((q, i) =>
      !q.url || english.includes(i) ? null : readRecording(q.url)));
    const result = responses.map((r) => r.status === "fulfilled" ? r.value : null);
    const saved = result.some((x) => x?.text.trim()) ? await saveTexts(result) : texts;
    const failure = responses.find((r) => r.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    if (speechQuestions.some((q, i) => q.url && !saved[i]?.trim())) throw new Error("emptySpeech");
    return saved;
  };
  const runAi = async (kind: "writing" | "speaking" | "transcript") => {
    const cur = kind === "writing" ? w : s;
    if (kind !== "transcript" && Object.keys(cur).length && !confirm(t("pl.aiOverwrite"))) return;
    setAiBusy(kind); setAiErr(null);
    try {
      const saved = await flush(draft);
      if (!saved.ok) throw new Error(saved.error);
      const tr = kind === "writing" ? [] : await getTexts();
      if (kind === "transcript") {
        await Promise.all(tr.map((text, question) => {
          const details = speechDetails.current[question];
          if (!text || !details) return;
          const prepared = prepareSpeechDisplay(question, text);
          details.open = true;
          return prepared;
        }));
        return;
      }
      const result = await aiScore(p.id, kind, tr, RS.ver, p.regrading, p.transcript.source);
      if (!result.ok) {
        if (result.error === "writingEvidenceIncomplete") {
          setAiErr({ kind, msg: [t("pl.aiErr.writingEvidenceIncomplete"), ...(result.issues ?? [])].join(" ") });
          return;
        }
        throw new Error(result.error);
      }
      if (!result.ai || !result.marks || !result.comments) throw new Error("fail");
      (kind === "writing" ? setW : setS)(result.marks);
      (kind === "writing" ? setWc : setSc)(result.comments);
      if (result.teacherNote !== undefined) (kind === "writing" ? setWTeacherNote : setSTeacherNote)(result.teacherNote);
      if (result.note !== undefined) (kind === "writing" ? setWNote : setSNote)(result.note);
      setAi((x) => ({ ...x, [kind]: { ...result.ai!, ...(kind === "speaking" ? { transcripts: tr, source: p.transcript.source } : {}) } }));
      if (kind === "speaking") {
        void Promise.all(tr.map((text, question) =>
          text && speechDetails.current[question]?.open ? prepareSpeechDisplay(question, text) : undefined));
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      const msg = t(`pl.aiErr.${["off","limit","tariff","emptySpeech","writingPilotManual"].includes(code) ? code : "fail"}` as DictKey);
      setAiErr({ kind: kind === "writing" ? kind : "speaking", msg: code.startsWith("Проверка изменилась") ? code : msg });
    } finally { setAiBusy(""); }
  };
  const [pts, setPts] = useState<boolean[]>(p.review.points ?? []);
  const [observation, setObservation] = useState(p.review.teacherObservation ?? "");
  const [dictating, setDictating] = useState(false);
  const [comment, setComment] = useState(p.review.comment ?? "");
  // почему поставлены такие баллы — ремарка учителя к письму и к говорению
  const [wTeacherNote, setWTeacherNote] = useState(p.review.wTeacherNote ?? "");
  const [sTeacherNote, setSTeacherNote] = useState(p.review.sTeacherNote ?? "");
  const [wNote, setWNote] = useState(teacherPlacementNote(p.review.wNote, p.review.ai?.writing));
  const [sNote, setSNote] = useState(teacherPlacementNote(p.review.sNote, p.review.ai?.speaking));
  // комментарий к каждому критерию: почему такой балл (ученик увидит его в отчёте под оценкой)
  const [wc, setWc] = useState<Record<string, string>>(p.review.wc ?? {});
  const [sc, setSc] = useState<Record<string, string>>(p.review.sc ?? {});
  const [lesson, setLesson] = useState<{ level: string; marks: Marks } | null>(p.review.lesson ? { level: p.review.lesson.level, marks: nums(p.review.lesson.marks) } : null);
  const [lessonMsg, setLessonMsg] = useState<string | null>(null);
  // Сначала записываем последние правки, даже если учитель нажал кнопку до автосохранения.
  const draft = useMemo<ReviewInput>(() => ({ regrading: p.regrading, rubric: RS.ver, writing: w, speaking: s, points: pts, comment, teacherObservation: observation, lesson, writingTaskId: p.review.writingTaskId, speakingTaskId: p.review.speakingTaskId, wTeacherNote, sTeacherNote, wNote, sNote, wc, sc }),
    [p.regrading, p.review.writingTaskId, p.review.speakingTaskId, RS.ver, w, s, pts, comment, observation, lesson, wTeacherNote, sTeacherNote, wNote, sNote, wc, sc]);
  const networkError = t("pl.err.net");
  const lastSaved = useRef(draft);
  const queue = useRef(Promise.resolve<{ ok: true } | { ok: false; error: string }>({ ok: true }));
  const flush = useCallback((value: ReviewInput) => {
    queue.current = queue.current.then(async () => {
      if (value === lastSaved.current) return { ok: true as const };
      const result = await saveReview(p.id, value);
      if (result.ok) lastSaved.current = value;
      return result;
    }).catch(() => ({ ok: false as const, error: networkError }));
    return queue.current;
  }, [p.id, networkError]);
  useEffect(() => {
    const h = setTimeout(() => { void flush(draft).then((r) => { if (!r.ok) setError(r.error); }); }, 800);
    return () => clearTimeout(h);
  }, [draft, flush, setError]);
  function afterSaving(action: () => ReturnType<typeof saveReview>) {
    run(async () => { const saved = await flush(draft); return saved.ok ? action() : saved; });
  }
  function reviewAnnotation(kind: "writing" | "speaking", edit: ResponseEdit | null, change: Omit<AnnotationDecision, "index">) {
    const result = ai[kind];
    const index = edit ? result?.edits?.indexOf(edit) : -1;
    if (!result?.at || index === undefined || (edit && index < 0)) return;
    afterSaving(async () => {
      const saved = await decidePlacementAnnotation(p.id, kind, result.at!, { ...change, index, current: edit ? annotationRevision(edit) : undefined });
      if (saved.ok && saved.edits) {
        setAi((current) => ({ ...current, [kind]: { ...result, edits: saved.edits,
          ...(saved.reviewCriterion ? { needsExamples: [...new Set([...(result.needsExamples ?? []), saved.reviewCriterion])] } : {}),
        } }));
        if (saved.comments) (kind === "writing" ? setWc : setSc)(saved.comments);
        if (saved.note !== undefined) (kind === "writing" ? setWNote : setSNote)(saved.note);
      }
      return saved;
    });
  }
  function correctTranscript(index: number, text: string) {
    afterSaving(async () => {
      const saved = await correctPlacementTranscript(p.id, p.transcript.source, index, texts[index], text);
      if (saved.ok && saved.display && saved.text !== undefined) {
        setTexts((previous) => previous.map((value, i) => i === index ? saved.text! : value));
        setTimings((previous) => previous.map((value, i) => i === index ? [] : value));
        setDisplays((previous) => ({ ...previous, [index]: saved.display! }));
        setAi((previous) => ({ ...previous, speaking: undefined }));
        setS(saved.marks ?? {});
        setSc(saved.comments ?? {});
        setSNote(saved.note ?? "");
      }
      return saved;
    });
  }
  function annotationReview(kind: "writing" | "speaking", part = 0) {
    return {
      pending,
      canReview: (edit: ResponseEdit) => !!ai[kind]?.at && !!p.wsReview?.[kind] && !p.wsReview[kind]?.approvedCriteria.includes(edit.criterion),
      onDecision: (edit: ResponseEdit | null, change: Omit<AnnotationDecision, "index">) => reviewAnnotation(kind, edit, change),
      criteria: ai[kind]?.at && p.wsReview?.[kind] ? RS[kind].filter((criterion) =>
        criterion.id !== "pronunciation" && !p.wsReview?.[kind]?.approvedCriteria.includes(criterion.id)) : [],
      kind, part,
    };
  }
  const noteBox = (id: string, v: string, set: (x: string) => void, locked?: boolean, label = t("pl.scoreNote")) => (
    <div className="field plnote"><label htmlFor={id}>{label}</label>
      <textarea id={id} className="textarea" rows={3} value={v} readOnly={locked} onChange={(e) => set(e.target.value)} placeholder={t("pl.scoreNotePh")} /></div>
  );

  const teacherNoteBox = (id: string, value: string, set: (next: string) => void) => (
    <div className="field plnote">
      <label htmlFor={id}>{t("pl.skillTeacherNote")}</label>
      <p className="small muted m-0">{t("pl.skillTeacherNoteHint")}</p>
      <textarea id={id} className="textarea" rows={7} maxLength={60000} value={value} onChange={(e) => set(e.target.value)} />
    </div>
  );

  const wHint = p.d.writing ? stepBy(RS, RS.writing.map((c) => w[c.id]), p.d.writing.level as PLevel, w[GATE]) : null;
  const sTask = p.d.speaking ? stepBy(RS, RS.speaking.map((c) => s[c.id]), p.d.speaking.level as PLevel) : null;
  // оценка говорения на уроке (вопросы уровнем выше/ниже) — самая свежая, поэтому идёт в итог, если заполнена полностью
  const sLesson = lesson ? stepBy(RS, RS.speaking.map((c) => lesson.marks[c.id]), lesson.level as PLevel) : null;
  const sHint = sLesson ?? sTask;
  const has = (s: string) => !p.parts || p.parts.includes(s);
  const hint = finalHint([has("core") ? p.sm.coreStep : null, p.sm.vstep, p.sm.readStep, p.sm.listenStep, wHint, sHint]);
  const [lvl, setLvl] = useState(p.finalApproval?.level ?? p.level ?? (hint !== null ? STEPS[hint] : ""));
  const [generated, setGenerated] = useState<FinalAnalysis | null>(null);
  const finalApproved = lvl === p.finalApproval?.level && comment.trim() === (p.review.comment ?? "");
  const analysis = generated;
  const unapproved = (["writing", "speaking"] as const).filter((kind) => p.wsReview?.[kind]?.confirmed === false);
  const requiresApproval = unapproved.length > 0;
  const approvalHint = requiresApproval ? t("pl.finalMissingSections", { sections: unapproved.map((kind) => t(`pl.part.${kind}`)).join(", ") }) : null;
  const generateAnalysis = () => {
    if (comment.trim() && !confirm(t("pl.tplReplace"))) return;
    afterSaving(async () => {
      setGenerated(null);
      const result = await requestPlacementFinalAnalysis(p.id);
      if (!result.ok) {
        const code = result.error;
        const error = code === "approval" ? t("pl.finalAiApproval") : code === "off" ? t("pl.aiErr.off")
          : code === "limit" ? t("pl.aiErr.limit") : code === "tariff" ? t("pl.aiErr.tariff") : t("pl.finalAiFailed");
        return { ok: false, error };
      }
      if (!result.analysis || !result.revision) return { ok: false, error: t("pl.finalAiFailed") };
      const draft = result.analysis;
      setGenerated(draft);
      setLvl(draft.level);
      const groups = (["strength", "growth"] as const).flatMap((kind) => {
        const points = draft.points.filter((point) => point.kind === kind).slice(0, 2);
        return points.length ? [[t(kind === "strength" ? "pl.feedbackStrengths" : "pl.feedbackGrowth"),
          ...points.map(({ observation, practice }) => [observation, practice].filter(Boolean).join(" "))].join("\n")] : [];
      });
      setComment([draft.rationale, ...groups].join("\n\n"));
      return { ok: true };
    });
  };
  const L = ["A1", "A2", "B1", "B2", "C1"].filter((l) => p.sm.core[l] || p.sm.reading[l] || p.sm.listening[l]);
  const waiting = p.status === "new" || p.status === "active";
  const finalizeHint = waiting ? t("pl.finalAwaitStudent") : dictating ? t("pl.finalAwaitDictation") : approvalHint
    ?? (!lvl ? t("pl.finalChooseLevel") : !finalApproved ? t("pl.finalApprovalHint") : p.finalApproval?.applied ? t("pl.finalAlreadySaved") : null);
  const canFinalize = finalApproved && !waiting && !dictating && !requiresApproval && !p.finalApproval?.applied;

  const sm = p.sm;
  // письмо и говорение в таблице «Результаты по навыкам»: сумма баллов учителя из максимума на уровне задания
  // (и дополнительные задания уровнем выше/ниже, и говорение на уроке) — когда оценены все критерии
  const previousSet = (version?: 1 | 2) => (version ?? (p.review.legacyReview ? 1 : RS.ver)) === 1 ? RUB_V1 : RUB_V2;
  const wsRows: Record<"writing" | "speaking", Record<string, [number, number]>> = { writing: {}, speaking: {} };
  for (const kind of ["writing", "speaking"] as const) {
    const add = (lv: string | undefined, m: Marks, set = RS) => {
      const list = set[kind];
      if (lv && list.every((c) => typeof m[c.id] === "number")) {
        wsRows[kind][lv] = [list.reduce((sum, c) => sum + m[c.id], 0), list.length * set.max];
      }
    };
    for (const x of (p.d.prev ?? []).filter((y) => y.kind === kind)) add(x.level, nums(x.marks), previousSet(x.rubric));
    add(p.d[kind]?.level, kind === "writing" ? w : s);
    if (kind === "speaking" && lesson) add(lesson.level, lesson.marks);
  }
  // активное время = всё время в разделе минус перерывы; перерывы показываем отдельно
  const idle: Record<string, number> = { ...(p.d.idle ?? {}) }, pauses: Record<string, number> = { ...(p.d.pauses ?? {}) };
  // старые прохождения без отметок активности: в грамматике и лексике время каждого ответа известно — по нему и считаем
  for (const [k, vocab] of [["core", false], ["vocab", true]] as const) {
    if (idle[k] || !p.d.times[k]) continue;
    const work = p.d.core.filter((x) => !!x.vocab === vocab && x.ms !== null).reduce((a, x) => a + Math.min(x.ms!, 8 * 60e3), 0);
    if (work && p.d.times[k] - work > 8 * 60e3) { idle[k] = p.d.times[k] - work; pauses[k] = 1; }
  }
  const tm = Object.fromEntries(Object.entries(p.d.times).map(([k, v]) => [k, Math.max(0, v - (idle[k] ?? 0))]));

  const descr = (c: Rubric, level: string, v: number) => RS.ver === 2 ? describe5(c, level, v) :
    v === 3 ? `${t("pl.sc3")}: ${c.levels?.[level] ?? ""}` : v === 2 ? t("pl.sc2") : v === 1 ? (level === "A1" ? t("pl.sc1A1") : `${t("pl.sc1", { l: prevLevel(level) })}: ${c.levels?.[prevLevel(level)] ?? ""}`) : t("pl.sc0");
  const rubric = (title: string, list: Rubric[], m: Marks, set: (x: Marks) => void, h: number | null, level: string, aiKind?: "writing" | "speaking") => {
    const A = aiKind ? ai[aiKind] : undefined;
    const done = list.filter((c) => typeof m[c.id] === "number");
    const sum = done.reduce((a, c) => a + m[c.id], 0);
    return (
      <div className="plrub">
        <p className="small muted m-0">{t("pl.scRemind", { l: level, ex: (p.teen ? EXAM_TEEN : EXAM)[level] ?? `CEFR ${level}`, max: MAX, how: t(MAX === 5 ? "pl.scHow5" : "pl.scHow3") })}</p>
        <div className="flex flex-wrap items-center gap-2"><b className="grow">{t("pl.scTitle", { l: level, max: MAX })}</b>
          {done.length === list.length ? <span className="pill">{t("pl.scSum", { s: sum, m: list.length * MAX })} → {h !== null ? STEPS[h] : "—"}</span> : <span className="small muted">{t("pl.scLeft", { n: list.length - done.length })}</span>}
        </div>
        {list.map((c) => {
          const version = aiKind ? p.wsReview?.[aiKind] : undefined;
          const locked = version?.approvedCriteria.includes(c.id) ?? false;
          const comment = (aiKind === "writing" ? wc : sc)[c.id] ?? "";
          const mark = m[c.id];
          const needsExample = missingTeacherExample(A, c.id, mark, comment);
          const unassessed = aiKind === "speaking" && c.id === "pronunciation" && mark === undefined &&
            A?.source === p.transcript.source && A.scores?.pronunciation === null;
          return <div key={c.id} className="plcrit2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="small font-semibold grow">{c.name_ru}{A && typeof A.scores?.[c.id] === "number" && <span className="pill violet ml-2">{t("pl.aiGave", { n: A.scores[c.id] as number })}</span>}</span>
              <div className="plscore" role="radiogroup" aria-label={`${title}: ${c.name_ru}`}>
                {SCORES.map((v) => <button key={v} type="button" role="radio" disabled={locked} aria-checked={m[c.id] === v} className={m[c.id] === v ? "on" : ""} title={descr(c, level, v)} onClick={() => set({ ...m, [c.id]: v })}>{v}</button>)}
              </div>
            </div>
            {aiKind && <span className="small font-semibold">{t("pl.skillStudentReason")}</span>}
            {aiKind && <CritNote v={comment} locked={locked} onChange={(v) => (aiKind === "writing" ? setWc : setSc)((x) => ({ ...x, [c.id]: v }))} />}
            {aiKind && version && <div className="flex flex-wrap gap-2 items-center noprint">
              {locked && <span className="pill green"><Icon name="check" size="sm" />{t("pl.wsConfirmed")}</span>}
              {!locked && aiKind === "speaking" && c.id === "pronunciation" && mark !== undefined && mark < MAX &&
                <span className="small muted">{t("pl.phoneticExample")}</span>}
              {!locked && needsExample && <span className="small muted">{t("pl.aiNeedsExample")}</span>}
              {!locked && unassessed && <span className="small muted">{t("pl.wsPronunciationPending")}</span>}
              <button type="button" className="btn secondary sm" disabled={pending || (!locked && (needsExample || (mark === undefined && !unassessed)))}
                onClick={() => afterSaving(() => decidePlacementRubric(p.id, aiKind, c.id, version, locked ? null : { mark: mark ?? null, comment }))}>
                <Icon name={locked ? "pencil" : "check"} size="sm" />{t(locked ? "pl.reopenCriterion" : "pl.approveRubric")}
              </button>
            </div>}
            {/* шкала видна сразу: что значит каждый балл для этого уровня; строку можно нажать вместо кнопки */}
            <div className="plscale">
              {[...SCORES].reverse().map((v) => (
                <button key={v} type="button" className={`plscrow ${m[c.id] === v ? "on" : ""}`} disabled={locked} onClick={() => set({ ...m, [c.id]: v })}>
                  <b>{v}</b><span>{descr(c, level, v)}</span>
                </button>
              ))}
            </div>
          </div>;
        })}
        <details><summary className="small">{t("pl.scHow")}</summary><p className="small mt-2 mb-0">{RS.total}</p></details>
      </div>
    );
  };

  const aiPanel = (kind: "writing" | "speaking") => {
    const speech = kind === "speaking", result = ai[kind], writingText = p.d.writing?.text;
    const available = !speech || result || recordedSpeech > 0 || legacyTexts.some((x) => x.trim());
    if (!available) return null;
    return <div className="plai">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn secondary sm" disabled={!!aiBusy || (speech && Object.values(displayBusy).some(Boolean)) || !!p.wsReview?.[kind]?.approvedCriteria.length || (!speech && !writingText?.trim())} onClick={() => void runAi(kind)}><Icon name="spark" size="sm" />
          {aiBusy === kind ? t(speech ? "pl.aiListening" : "pl.aiChecking") : t(result ? "pl.aiAgain" : "pl.aiCheck")}</button>
        {speech && needsTranscript && <button type="button" className="btn plain sm" disabled={!!aiBusy || Object.values(displayBusy).some(Boolean)} onClick={() => void runAi("transcript")}>
          {t(aiBusy === "transcript" ? "pl.aiListening" : "pl.getTranscript")}</button>}
      </div>
      <span className="small muted">{t(speech ? "pl.aiHintS" : "pl.aiHintW")}</span>
      {result?.reviewIncomplete && <div role="status" className="small muted">{t("pl.aiReviewIncomplete")}</div>}
      {result?.verification && (result.verification.marks.length || result.verification.coverage.length ||
        result.verification.removed.length || result.verification.added.length || (result.verification.writingDisagreements?.length ?? 0)) > 0 && <details className="plnote">
        <summary className="small">{t("pl.annotationDifferences")}</summary>
        <ul className="small">
          {result.verification.writingDisagreements?.map(({ id, label, assessment, proofread, resolved }) => (
            <li key={id} className="mb-2">
              <b>{label}</b>
              <dl className="grid gap-1 my-1">
                {([["pl.annotationAssessment", assessment], ["pl.annotationProofread", proofread], ["pl.annotationResolved", resolved]] as const).map(([key, finding]) => (
                  <div key={key}>
                    <dt className="inline font-semibold">{t(key)} · {typeof finding.value === "number" ? `${finding.value}/5` : t(`pl.annotationCoverage.${finding.value}`)}</dt>
                    <dd className="inline ml-2">{finding.reason} {finding.quotes.map((quote) => `«${quote}»`).join(" ")}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
          {!result.verification.writingDisagreements?.length && result.verification.marks.map(({ id, name, from, to }) => <li key={id}>{name} · {from} → {to}</li>)}
          {!result.verification.writingDisagreements?.length && result.verification.coverage.map(({ index, from, to }) => <li key={index}>{t("pl.annotationCoverage", { n: index + 1 })} · {t(`pl.annotationCoverage.${from}`)} → {t(`pl.annotationCoverage.${to}`)}</li>)}
          {result.verification.removed.map((edit, index) => <li key={`removed-${index}`}>{t("pl.annotationOnlyFirst")} · «{edit.original}» → «{edit.corrected}» · {edit.explanation}</li>)}
          {result.verification.added.map((edit, index) => <li key={`added-${index}`}>{t("pl.annotationOnlySecond")} · «{edit.original}» → «{edit.corrected}» · {edit.explanation}</li>)}
        </ul>
      </details>}
      {aiErr?.kind === kind && <div role="alert" className="small text-bad">{aiErr.msg}</div>}
      {speech && legacyTexts.some((x) => x.trim()) && <details>
        <summary className="small">{t("pl.legacyTranscript")}</summary>
        <p className="small muted">{t("pl.legacyTranscriptNote")}</p>
        {legacyTexts.map((x, i) => x.trim() && <div key={i} className="tpassage plpassage">{x}</div>)}
      </details>}
      {!speech && writingText && result?.edits && <section className="flex flex-col gap-2">
        <b>{t("pl.checkedText")}</b>
        <span className="small muted">{t(result.edits.length ? "pl.markHint" : (result.unplaced ? "pl.unplacedEdits" : "pl.noTextEdits"))}</span>
        {result.edits.length > 0 && !!result.unplaced && <span className="small muted">{t("pl.unplacedEdits")}</span>}
        <AnnotatedResponse review={annotationReview("writing")} text={writingText} edits={result.edits.filter((e) => e.part === 0 && writingText.slice(e.start, e.end) === e.original)} />
      </section>}
    </div>;
  };

  // письмо и говорение: подсказка «дать задание уровнем выше/ниже» и кнопки (решение — за учителем)
  const median3 = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => typeof x === "number").sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
  const extraBox = (kind: "writing" | "speaking", level: string, m: Marks, list: Rubric[]) => {
    const full = list.every((c) => typeof m[c.id] === "number");
    const sum = list.reduce((a, c) => a + (m[c.id] ?? 0), 0) * (12 / (list.length * MAX));
    const others = median3([sm.coreStep, sm.vstep, kind === "writing" ? sm.readStep : sm.listenStep]);
    const li = PL_LEVELS.indexOf(level as PLevel), up = PL_LEVELS[li + 1], down = li > 0 ? PL_LEVELS[li - 1] : undefined;
    // v2 (0–5): «выше» — все критерии на 5; «ниже» — сумма ≤ 8 из 20 или не выполнено задание
    const gateLow = kind === "writing" && typeof m[GATE] === "number" && m[GATE] <= (RS.ver === 2 ? 2 : 1);
    const sug = !full ? null : (RS.ver === 2 ? sum >= 12 : sum >= 11) && up ? "up" : ((RS.ver === 2 ? sum <= 4.8 : sum <= 4) || gateLow) && down ? "down" : null;
    const done = p.d.extra?.[kind];
    const give = (dir: number, to: string) => {
      if (!confirm(t(p.mode === "link" ? "pl.extraConfirmGuest" : "pl.extraConfirm", { k: t(`pl.part.${kind}` as DictKey).toLowerCase(), l: to }))) return;
      afterSaving(() => assignExtraWS(p.id, kind, dir));
    };
    return (
      <div className="plextra">
        {sug === "up" && <p className="m-0"><b>{t("pl.extraUpT")}</b> {t("pl.extraUp", { s: Math.round(sum * (list.length * MAX) / 12), m: list.length * MAX, l: level, n: up! })}{others !== null && others > BASE[level as PLevel] + 1 ? ` ${t("pl.extraOthers", { o: STEPS[others] })}` : ""}</p>}
        {sug === "down" && <p className="m-0"><b>{t("pl.extraDownT")}</b> {t("pl.extraDown", { s: Math.round(sum * (list.length * MAX) / 12), m: list.length * MAX, n: down! })}</p>}
        {done ? <p className="small muted m-0">{t(waiting ? "pl.extraWaiting" : "pl.extraDone", { d: t(done > 0 ? "pl.extraDirUp" : "pl.extraDirDown") })}</p> : !waiting && (
          <div className="flex flex-wrap gap-2">
            {up && <button type="button" className={`btn sm ${sug === "up" ? "primary" : "secondary"}`} disabled={pending} onClick={() => give(1, up)}><Icon name="right" size="sm" />{t("pl.extraGive", { l: up })}</button>}
            {down && <button type="button" className={`btn sm ${sug === "down" ? "primary" : "secondary"}`} disabled={pending} onClick={() => give(-1, down)}><Icon name="chevl" size="sm" />{t("pl.extraGive", { l: down })}</button>}
            <span className="small muted self-center">{t("pl.extraNote")}</span>
          </div>
        )}
      </div>
    );
  };
  const prevBlock = (kind: "writing" | "speaking") => (p.d.prev ?? []).filter((x) => x.kind === kind).map((x, i) => {
    const prev = previousSet(x.rubric), list = prev[kind];
    const full = list.every((c) => typeof x.marks[c.id] === "number");
    const st2 = full ? stepBy(prev, list.map((c) => x.marks[c.id]), x.level as PLevel, kind === "writing" ? x.marks[gateKey(prev)] : undefined) : null;
    return (
      <details key={i} className="plprevtask">
        <summary className="small"><b>{t("pl.prevTask", { l: x.level })}</b>{full && <> · {list.reduce((a, c) => a + (x.marks[c.id] ?? 0), 0)}/{list.length * prev.max} → {st2 !== null ? STEPS[st2] : "—"}</>}</summary>
        <div className="flex flex-col gap-2 mt-2">
          {kind === "writing" ? <><p className="m-0 small">{x.prompt}</p><div className="tpassage plpassage">{x.text || <span className="muted">{t("pl.noAnswer")}</span>}</div></>
            : x.questions.map((q, k) => <div key={k} className="flex flex-col gap-1"><span className="small"><b>{k + 1}.</b> {q.q}</span>{q.url ? <audio controls preload="none" src={q.url} className="w-full" /> : <span className="small muted">{t("pl.noRec")}</span>}</div>)}
        </div>
      </details>
    );
  });
  const addLesson = async (g: { level: string; questions: string[] }) => {
    const r = await addSpeakingToLesson(p.id, g.level, g.questions);
    if (r.ok) setLessonMsg(t("pl.lessonAdded", { d: new Date((r as { when?: string }).when ?? Date.now()).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) }));
    else setLessonMsg(t(r.error === "nolesson" ? "pl.lessonNone" : "pl.err.net"));
  };
  const lessonBox = () => p.lessonQs.length > 0 && (
    <details className="pllesson">
      <summary><Icon name="msg" size="sm" /> <b>{t("pl.lessonT")}</b> <span className="small muted">{t("pl.lessonHint")}</span></summary>
      <div className="pllessongrid mt-3">
        {p.lessonQs.map((g) => (
          <div key={g.level} className="pllessoncol">
            <b>{t("pl.lessonLevel", { l: g.level })}</b>
            <div className="small flex flex-col gap-1">{g.questions.map((q, i) => <div key={q}><b>{i + 1}.</b> {q}</div>)}</div>
            <div className="flex flex-wrap gap-2">
              {p.mode === "student" && <button type="button" className="btn secondary sm" disabled={pending} onClick={() => void addLesson(g)}><Icon name="plus" size="sm" />{t("pl.lessonAdd")}</button>}
              <button type="button" className="btn plain sm" onClick={() => { void navigator.clipboard?.writeText(g.questions.map((q, i) => `${i + 1}. ${q}`).join("\n")); setLessonMsg(t("pl.copied")); }}><Icon name="copy" size="sm" />{t("pl.copy")}</button>
              <button type="button" className={`btn sm ${lesson?.level === g.level ? "primary" : "plain"}`} onClick={() => setLesson(lesson?.level === g.level ? null : { level: g.level, marks: {} })}>{t("pl.lessonRate")}</button>
            </div>
          </div>
        ))}
      </div>
      {lessonMsg && <p className="small m-0 mt-2">{lessonMsg}</p>}
      {lesson && <div className="mt-3">{rubric(t("pl.part.speaking"), RS.speaking, lesson.marks, (m) => setLesson({ level: lesson.level, marks: m }), sLesson, lesson.level)}<p className="small muted m-0 mt-1">{t("pl.lessonCounts")}</p></div>}
    </details>
  );

  return (
    <fieldset disabled={!!aiBusy} className="pl-review-fieldset flex flex-col gap-4">
      {waiting && <div className="alert flex flex-wrap items-center gap-2"><Icon name="hourglass" size="sm" /> <span className="grow">{t(p.mode === "self" ? "pl.inProgressSelf" : "pl.inProgress")}</span>{p.mode === "self" && <a className="btn primary sm" href={`/placement/${p.id}`}>{t("pl.continueSelf")}</a>}</div>}

      {p.review.legacyReview && <LegacyMarks review={p.review.legacyReview} howTo={p.howTo} sublevels={p.sublevels} />}

      <ReviewInsights wsRows={wsRows} status={p.status} mode={p.mode} id={p.id} who={p.who ?? ""} sm={sm} d={p.d} reveal={p.reveal ?? []} manualCredits={p.manualCredits} has={has} hint={hint} tm={tm} idle={idle} dates={p.dates} base={p.base}
        steps={{ core: has("core") ? sm.coreStep : null, vocab: sm.vstep, reading: sm.readStep, listening: sm.listenStep, writing: wHint, speaking: sHint }}
        wsWaiting={{ writing: !!p.d.writing && wHint === null, speaking: !!p.d.speaking && sHint === null }}>
      {p.d.writing && (
        <Block title={t("pl.part.writing")} step={wHint !== null ? STEPS[wHint] : p.d.writing.level} time={tm.writing ? fmtSec(tm.writing) : null} idle={idle.writing ? fmtSec(idle.writing) : null} note={!waiting && wHint === null ? t("pr.wsPending") : null}>
          <div className="flex flex-col gap-3">
          <p className="small muted m-0">{t("pr.wsTaskLevel", { l: p.d.writing.level })}</p>
          <p className="m-0">{p.d.writing.prompt_en}</p>
          <div className="tpassage plpassage">{p.d.writing.text || <span className="muted">{t("pl.noAnswer")}</span>}</div>
          {p.assessment?.writing}
          {aiPanel("writing")}
          {teacherNoteBox("pl-writing-teacher-note", wTeacherNote, setWTeacherNote)}
          <div className="small muted">{t("pl.wordsOf", { n: p.d.writing.text.trim() ? p.d.writing.text.trim().split(/\s+/).length : 0, a: p.d.writing.min, b: p.d.writing.max })}</div>
          <fieldset className="pl-review-fieldset flex flex-col gap-3">
          {p.d.writing.points.length > 0 && (
            <div className="plrub"><b className="small">{t("pl.pointsTitle")}</b>
              {p.d.writing.points.map((x, i) => <label key={i} className="flex items-center gap-2"><input type="checkbox" disabled={p.wsReview?.writing?.confirmed} checked={!!pts[i]} onChange={(e) => setPts(p.d.writing!.points.map((_, j) => (j === i ? e.target.checked : !!pts[j])))} />{x}</label>)}
              <span className="small muted">{t("pl.pointsN", { a: pts.filter(Boolean).length, b: p.d.writing.points.length })}</span>
            </div>
          )}
          <details><summary className="small">{t("pl.expects")}</summary><ul className="small mt-2">{p.d.writing.expects.map((e) => <li key={e}>{e}</li>)}</ul></details>
          {rubric(t("pl.part.writing"), RS.writing, w, setW, wHint, p.d.writing.level, "writing")}
          </fieldset>
          {noteBox("pl-wnote", wNote, setWNote, p.wsReview?.writing?.confirmed, t("pl.writingStudentSummary"))}
          {extraBox("writing", p.d.writing.level, w, RS.writing)}
          {prevBlock("writing")}
          </div>
        </Block>
      )}

      {p.d.speaking && (
        <Block title={t("pl.part.speaking")} step={sTask !== null ? STEPS[sTask] : p.d.speaking.level} time={tm.speaking ? fmtSec(tm.speaking) : null} idle={idle.speaking ? fmtSec(idle.speaking) : null} note={!waiting && sTask === null ? t("pr.wsPending") : null}>
          <div className="flex flex-col gap-3">
          <p className="small muted m-0">{t("pr.wsTaskLevel", { l: p.d.speaking.level })}</p>
          {recordedSpeech === 0 && <p className="small muted m-0">{t(p.d.speaking.noMic ? "pl.noMicNote" : "pl.noRec")}</p>}
          {recordedSpeech > 0 && (recordedSpeech < speechQuestions.length || p.d.speaking.noMic) &&
            <p className="small muted m-0">{t("pl.speechRecorded", { n: recordedSpeech, total: speechQuestions.length })}</p>}
          {recordedSpeech > 0 && p.d.speaking.noMic && <p className="small muted m-0">{t("pl.speechMicReported")}</p>}
          {p.d.speaking.questions.map((q, i) => {
            const text = texts[i] ?? "";
            const speakingAi = ai.speaking;
            const assessedText = speakingAi?.source === p.transcript.source ? speakingAi.transcripts?.[i] ?? text : text;
            const edits = speakingAi?.source === p.transcript.source
              ? (speakingAi.edits ?? []).filter((e) => e.part === i && assessedText.slice(e.start, e.end) === e.original)
              : [];
            return <div key={i} className="flex flex-col gap-1">
              <span className="small"><b>{i + 1}.</b> {q.q}{q.rerec > 0 && <span className="muted"> · {t("pl.rerecN", { n: q.rerec })}</span>}{q.peek && <span className="pill orange ml-1">{t("pl.peeked")}</span>}</span>
              {q.url ? <>
                <audio controls preload="none" src={q.url} className="w-full" />
                <details className="mt-1" ref={(element) => { speechDetails.current[i] = element; }}
                  onToggle={(event) => { if (event.target === event.currentTarget && event.currentTarget.open && aiBusy !== "transcript" && aiBusy !== "speaking") void prepareSpeechDisplay(i); }}>
                  <summary className="prspeech-transcript" aria-label={`${t("pl.aiTranscript")} · ${i + 1}`}><span className="btn secondary sm">{t("pl.aiTranscript")}</span></summary>
                  {displayBusy[i] && !displays[i]?.text && <p role="status" className="small muted mt-2">{t("pl.transcriptLoading")}</p>}
                  {displayError[i] && <div role="alert" className="small mt-2">
                    {t("pl.transcriptUnavailable")} <button type="button" className="btn plain sm" onClick={() => void prepareSpeechDisplay(i)}>{t("pl.transcriptRetry")}</button>
                  </div>}
                  {(displays[i]?.text || displayError[i]) && text.trim() ? <div className="flex flex-col gap-2 mt-2">
                    <p className="small muted m-0">{t("pl.speechRecognitionNote")}</p>
                    {displays[i]?.text && <div className="tpassage plpassage">{displays[i].text}</div>}
                    {displays[i]?.suggestions?.map(({ original, possible }) =>
                      <small key={original + possible}>{t("pl.uncertainTranscript")} «{original}» → «{possible}»</small>)}
                    <label className="field">
                      <span className="small">{t("pl.phoneticNotes")}</span>
                      <textarea className="textarea" rows={2} maxLength={3000} defaultValue={displays[i]?.phonetics ?? ""}
                        disabled={!!displayBusy[i]} placeholder={t("pl.phoneticExample")}
                        onBlur={(event) => { if (event.currentTarget.value !== (displays[i]?.phonetics ?? "")) void savePhonetics(i, event.currentTarget.value); }} />
                    </label>
                    {!!p.wsReview?.speaking && p.wsReview.speaking.approvedCriteria.length === 0 && english.includes(i) && <details>
                      <summary className="small">{t("pl.annotationEditTranscript")}</summary>
                      <form className="grid gap-2 mt-2" onSubmit={(event) => {
                        event.preventDefault();
                        const form = new FormData(event.currentTarget);
                        correctTranscript(i, String(form.get("transcript") ?? ""));
                      }}>
                        <p className="muted small m-0">{t("pl.annotationTranscriptRecheck")}</p>
                        <textarea className="textarea" key={text} name="transcript" rows={4} defaultValue={text} required maxLength={20000}
                          aria-label={t("pl.annotationEditTranscript")} />
                        <button type="submit" className="btn secondary sm justify-self-start" disabled={pending || !!aiBusy}>{t("pl.annotationSaveTranscript")}</button>
                      </form>
                    </details>}
                    {phoneticsError[i] && <small role="alert">{t("pl.err.net")}</small>}
                    {displays[i]?.phonetics && !p.wsReview?.speaking?.approvedCriteria.includes("pronunciation") &&
                      <button type="button" className="btn plain sm self-start" onClick={() => setSc((current) => ({
                        ...current, pronunciation: [current.pronunciation, displays[i]?.phonetics].filter(Boolean).join("\n\n"),
                      }))}>{t("pl.phoneticToFeedback")}</button>}
                    <details open={!displays[i]?.text || edits.length > 0}>
                    <summary className="small">{t(assessedText !== text && edits.length ? "pl.assessedTranscript" : "pl.rawTranscript")}</summary>
                    {speakingAi?.at && speakingAi.source === p.transcript.source ? <>
                      <b>{t("pl.speechImprovements")}</b>
                      <span className="small muted">{t("pl.markHint")}</span>
                      <AnnotatedResponse review={annotationReview("speaking", i)} text={assessedText} edits={edits}
                        audioFragment={(edit) => {
                          const timing = assessedText === text ? timingForSpan(text, timings[i] ?? [], edit.start, edit.end) : undefined;
                          return timing ? `${q.url}#t=${timing.fromMs / 1000},${timing.toMs / 1000}` : undefined;
                        }} />
                    </> : <div className="tpassage plpassage">{text}</div>}
                    </details>
                  </div> : !displayBusy[i] && !displayError[i] && <p className="small muted mt-2 mb-0">{t("pl.noTranscript")}</p>}
                </details>
              </> : <span className="small muted">{t("pl.noRec")}</span>}
            </div>;
          })}
          <details><summary className="small">{t("pl.expects")}</summary><ul className="small mt-2">{p.d.speaking.expects.map((e) => <li key={e}>{e}</li>)}</ul></details>
          {p.assessment?.speaking}
          {aiPanel("speaking")}
          {teacherNoteBox("pl-speaking-teacher-note", sTeacherNote, setSTeacherNote)}
          <fieldset className="pl-review-fieldset flex flex-col gap-3">
          {rubric(t("pl.part.speaking"), RS.speaking, s, setS, sTask, p.d.speaking.level, "speaking")}
          </fieldset>
          {noteBox("pl-snote", sNote, setSNote, p.wsReview?.speaking?.confirmed, t("pl.speakingStudentSummary"))}
          {extraBox("speaking", p.d.speaking.level, s, RS.speaking)}
          {prevBlock("speaking")}
          {lessonBox()}
          </div>
        </Block>
      )}
      </ReviewInsights>

      {!waiting && (
        <section className="card flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="pl-teacher-observation" className="font-semibold">{t("pl.teacherObservation")}</label>
            <Dictate lang={lang === "ru" ? "ru-RU" : "en-US"} label={t("rm.dictate")} onBusy={setDictating}
              describedBy="pl-observation-voice" disabled={pending}
              onText={(text) => setObservation((value) => [value.trimEnd(), text].filter(Boolean).join(" ").slice(0, 3000))} />
          </div>
          <p id="pl-observation-voice" className="small muted m-0">{t("pl.teacherObservationHint")}</p>
          <textarea id="pl-teacher-observation" className="textarea" rows={3} maxLength={3000} value={observation}
            onChange={(e) => setObservation(e.target.value)} placeholder={t("pl.commentPh")} />
        </section>
      )}

      {!waiting && (
        <section className="card flex flex-col gap-3" id="pl-final-review">
          <h3 className="m-0">{t("pl.final")}</h3>
          <p className="small muted m-0">{t("pl.finalHint", { h: hint !== null ? STEPS[hint] : "—" })}</p>
          <details><summary className="small">{t("pl.howTo")}</summary><p className="small mt-2">{t("pl.howToV2")}</p></details>
          <div className="flex flex-wrap items-end gap-2">
            <div className="field"><label htmlFor="pl-lvl">{t("pl.finalLevel")}</label>
              <select id="pl-lvl" className="select" value={lvl} onChange={(e) => setLvl(e.target.value)}><option value="">—</option>{STEPS.map((x) => <option key={x}>{x}</option>)}</select>
            </div>
            {p.level && <span className="pill green">✓ {p.level}</span>}
          </div>
          <section className="plai">
            <div className="pr-ai-availability" tabIndex={requiresApproval ? 0 : undefined}
              aria-describedby={requiresApproval ? "pl-ai-approval-hint" : undefined}>
              <button type="button" className="btn secondary sm" disabled={pending || requiresApproval || dictating} onClick={generateAnalysis}>
                <Icon name="spark" size="sm" />{t("pl.finalAi")}
              </button>
              {requiresApproval && <span id="pl-ai-approval-hint" className="pr-ai-hint" role="tooltip">{approvalHint}</span>}
            </div>
            {analysis && <div className="flex flex-col gap-2">
              <b>{t("pl.finalAiSuggestion", { level: analysis.level })}</b>
              <p className="m-0">{analysis.rationale}</p>
              {(["strength", "growth"] as const).map((kind) => {
                const points = analysis.points.filter((point) => point.kind === kind);
                return points.length > 0 && <section key={kind} className="flex flex-col gap-1">
                  <b>{t(kind === "strength" ? "pl.feedbackStrengths" : "pl.feedbackGrowth")}</b>
                  <ul className="m-0 ps-4">{points.map((point, index) => <li key={index}>
                    <span className="small muted block">{point.evidence}</span>
                    <p className="m-0">{point.observation} {point.practice}</p>
                  </li>)}</ul>
                </section>;
              })}
            </div>}
          </section>
          <div className="field">
            <label htmlFor="pl-c">{t("pl.finalComment")}</label>
            <textarea id="pl-c" className="textarea" maxLength={3000} rows={comment ? Math.min(16, Math.max(4, comment.split("\n").length + Math.ceil(comment.length / 95))) : 3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t("pl.commentPh")} />
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            {finalApproved
              ? <span className="pill green"><Icon name="check" size="sm" />{t("pl.finalApproved")}</span>
              : <button type="button" className="btn secondary" disabled={pending || !lvl || requiresApproval || dictating}
                  onClick={() => afterSaving(async () => {
                    const result = await approvePlacementFinal(p.id, lvl, comment);
                    return !result.ok && result.error === "approval" ? { ok: false, error: t("pl.finalAiApproval") } : result;
                  })}>{t("pl.approveFinal")}</button>}
          </div>
          {p.mode === "student" && (
            <label className="setting"><span>{t("pl.showToStudent")}<span className="small muted block">{p.level ? t("pl.showHint") : t("pl.showNeedLevel")}</span></span>
              <span className="switch"><input type="checkbox" checked={p.showResult} disabled={pending || !p.level} onChange={(e) => run(() => setShowResult(p.id, e.target.checked))} /><span /></span></label>
          )}
          {/* отчёт — когда всё проверено: тот же, что кнопкой вверху страницы */}
          {(p.status === "submitted" || p.status === "reviewed") && (
            <div className="flex flex-wrap items-center gap-2">
              {(() => {
                const r = p.review.report, has = !!(r && (r.sent || r.student || r.parent));
                return <>
                  {has || (finalApproved && !dictating)
                    ? <a href={p.reportHref} className="btn primary sm"><Icon name={has ? "pencil" : "dl"} size="sm" />{t(has ? "pl.editReport" : "pl.genReport")}</a>
                    : <button type="button" className="btn secondary sm" disabled>{t("pl.genReport")}</button>}
                  <span className="small muted">{!has && !finalApproved ? t("pl.finalApprovalHint") : r?.sent ? t("pl.repSent", { d: r.sentAt ? new Date(r.sentAt).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "long" }) : "" }) : t(has ? "pl.editReportHint" : "pl.genReportHint")}</span>
                </>;
              })()}
            </div>
          )}
          {p.mode === "student" && p.level && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn tinted sm" disabled={pending} onClick={() => run(() => sendResultTelegram(p.id))}><Icon name="telegram" size="sm" />{t("pl.sendTg")}</button>
              <span className="small muted">{p.tgSent ? t("pl.tgSentAt", { d: p.tgSent }) : t("pl.sendTgHint")}</span>
            </div>
          )}
        </section>
      )}
      {/* удаление — для пробных и случайных прохождений (например, ссылку открыл не тот человек); у ученика пропадёт и результат в кабинете */}
      <div className="flex flex-wrap items-center justify-end gap-2"><span className="small muted">{t("pl.deleteHint")}</span><button className="btn plain sm" onClick={() => { if (confirm(t("pl.delConfirm"))) run(() => deletePlacement(p.id), () => location.assign(p.backHref), true); }}><Icon name="close" size="sm" />{t("pl.delete")}</button></div>
      {error && <div className="alert" role="alert">{error}</div>}
      <div className="prfinalize">
        <button type="button" className="btn primary" disabled={pending || !canFinalize} aria-describedby={finalizeHint ? "pl-finalize-hint" : undefined} onClick={() => afterSaving(async () => {
          const result = await finalizePlacement(p.id, lvl, RS.ver, p.regrading);
          if (result.ok) return result;
          const message = result.error === "approval" ? "pl.finalApprovalHint" : result.error === "reviewWriting" ? "pl.finalReviewWriting"
            : result.error === "reviewSpeaking" ? "pl.finalReviewSpeaking" : null;
          return message ? { ok: false, error: t(message) } : result;
        })}>
          <Icon name="check" size="sm" />{t("pl.finalizeAttempt")}
        </button>
        {p.hasStudentRecord && <span className="small muted">{t("pl.finalizeStudentHint")}</span>}
        {finalizeHint && <span id="pl-finalize-hint" className="small">{finalizeHint}</span>}
      </div>
    </fieldset>
  );
}

function LegacyMarks({ review, howTo, sublevels }: { review: LegacyReview; howTo: string; sublevels: string }) {
  const { t, lang } = useT();
  function total(kind: "writing" | "speaking") {
    const scores = RUB_V1[kind].map((c) => review[kind]?.[c.id]);
    if (!scores.every((v): v is number => typeof v === "number")) return "";
    return ` · ${scores.reduce((sum, v) => sum + v, 0)} / ${scores.length * RUB_V1.max}`;
  }
  const marks = (kind: "writing" | "speaking", values?: Marks, notes?: Record<string, string>, ai?: PlScore) => RUB_V1[kind].map((c) => {
    const score = values?.[c.id], suggested = ai?.scores[c.id];
    if (typeof score !== "number" && !notes?.[c.id] && typeof suggested !== "number" && !ai?.why[c.id]) return null;
    return <li key={c.id}>{c.name_ru}{typeof score === "number" && <b> · {score} / 3</b>}
      {notes?.[c.id] && <p className="m-0">{notes[c.id]}</p>}
      {typeof suggested === "number" && <span className="small muted"> · {t("pl.aiGave", { n: suggested })} / 3</span>}
      {ai?.why[c.id] && <p className="small muted m-0">{ai.why[c.id]}</p>}
    </li>;
  });
  return <details className="card">
    <summary>{t("pl.legacyHistory")}</summary>
    <p className="small muted">{review.at && new Date(review.at).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-GB")}{review.level && ` · ${review.level}`}</p>
    {(["writing", "speaking"] as const).map((kind) => <div key={kind}>
      <b>{t(`pl.part.${kind}`)}{total(kind)}</b>
      <ul>{marks(kind, review[kind], kind === "writing" ? review.wc : review.sc, review.ai?.[kind])}</ul>
      {review.ai?.[kind]?.summary && <p className="small">{review.ai[kind]?.summary}</p>}
    </div>)}
    {review.lesson && <><b>{t("pl.lessonT")} · {review.lesson.level}</b><ul>{marks("speaking", review.lesson.marks)}</ul></>}
    <details><summary className="small">{t("pl.howTo")}</summary><p className="small mt-2">{sublevels}</p><p className="small">{howTo}</p></details>
  </details>;
}
