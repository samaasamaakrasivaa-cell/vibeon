"use server";
import { randomUUID } from "node:crypto";
import { approvedFinal, finalApprovalSource, finalBrief, type FinalSummary } from "./final-analysis";
import { applyWsCriterionDecision, wsReviewLocked, wsReviewVersion, type WsReviewFields, type WsReviewVersion } from "./ws-review-confirmation";
import { withManualCredit } from "./manual-credit";
import { publish } from "../live/bus";
import { revalidatePath } from "next/cache";
import { wsPercent } from "../roadmap/pack";
import { cookies } from "next/headers";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { randomToken, shortCode } from "../auth/crypto";
import { env, secureCookies } from "../env";
import { tgEnabled, tgSend } from "../notify/telegram";
import { completeNotes, notify } from "../notify";
import { rateLimit } from "../rate-limit";
import { getLang, getT } from "../i18n/server";
import { attemptFor, ptCookie } from "./access";
import { coreInstruction, getBank, isOwner, TEEN_READY, trackOf, type Track } from "./bank";
import { describe5, RUB_V2, rubricOf } from "./rubric";
import { checkCore, typoOk, emptyState, EXPECT, pickTask, PlacementCoverageError, PL_LEVELS, SECTIONS, STEPS, stepIdx, type Section, summarize, words, type CoreItem, type Expect, type ListenItem, type ReadItem, type SpeakItem, type WriteItem } from "./engine";
import { addNextText, advance, begin, closeSection, doneOf, ensureTasks, enter, goTo, json, LATER, availOf, openOf, partsOf, publicView, stateOf, touch, type Later, type PView } from "./run";
import { newAssessmentVersion, readOnlyAssessment } from "../assessment-profiles";
import { teacherReview, missingReassessment } from "./teacher-review";
import { acceptOpenAnnotations, annotationRevision, applyScore, EDIT_CATEGORIES, EDIT_KINDS, missingTeacherExample, parsePlacementEdits, teacherPlacementNote, type AnnotationDecision } from "./ai-feedback";
import { evaluateWritingPilot, writingPilotMode, WRITING_PILOT_VERSION } from "./writing-pilot";
import { compareProductionReview, formatProductionFeedback, type ProductionDraft, type SkillTeacherNotes } from "./production-feedback";
import { flowTranscript, polishTranscript, speechSource, speechTranscript, transcriptDisplays, TRANSCRIPT_DISPLAY_VERSION, type TranscriptDisplay } from "./speech-transcript";
import { changeSpeakingLanguageAnnotation, currentSpeakingLanguage, rubricSpeakingEvidence, speakingLanguageSource, type SpeakingLanguageAnalysis } from "./speaking-language";
import { revealedScripts } from "./review";
import { R_BLOCKS, type RCfg, type RVariant } from "./report";
import { reportData } from "./report-data";
import { lastPublication, makePublication, publicationScripts, publicationStamp, reportPublicationEnabled, reportSource, storedReport, type PublicationStamp, type StoredReport } from "./report-publication";
import { run, scrub, SpeakingModelError } from "../ai/gateway";
import { provider } from "../ai/providers";
import { recognitionEvidence, type WordTiming } from "../ai/speechkit-transcript";
import { aiCode, aiCtx } from "../ai/ctx";
import type { PlScore } from "../ai/tasks";

type R = { ok: true; id?: string; view?: PView } | { ok: false; error: string };
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function load(id: string) {
  const acc = await attemptFor(id);
  if (!acc || acc.who !== "taker") throw new Error("not found");
  if (acc.a.status === "submitted" || acc.a.status === "reviewed") throw new Error("done");
  const st = stateOf(acc.a.state);
  if (readOnlyAssessment("placement", st.assessmentVersion)) throw Error("assessmentReadOnly");
  return { ...acc, st };
}
async function save(id: string, st: ReturnType<typeof stateOf>, extra: Record<string, unknown> = {}) {
  touch(st);
  const view = publicView(st, await getLang(), (await getBank(trackOf(st.track))).bank); // считает и полоску прогресса — до записи
  await db.placementAttempt.update({ where: { id }, data: { state: json(st), ...extra } });
  return { ok: true as const, view };
}
const wrap = async (fn: () => Promise<R>): Promise<R> => {
  try { return await fn(); } catch (e) {
    if (e instanceof Error && e.message === "assessmentReadOnly") return { ok:false, error:e.message };
    if (!(e instanceof Error && (e.message === "done" || e.message === "not found"))) console.error("[placement]", e instanceof Error ? e.stack : e);
    if (e instanceof PlacementCoverageError) return { ok: false, error: "coverage" };
    return { ok: false, error: e instanceof Error && e.message === "done" ? "done" : "not found" };
  }
};

// ───────── Прохождение ─────────

/** Вводный экран пройден (микрофон и звук проверены) — начинаем ядро. */
export async function startPlacement(id: string): Promise<R> {
  return wrap(async () => {
    const { a, st } = await load(id);
    const { bank } = await getBank(trackOf(st.track));
    if (!st.core) Object.assign(st, emptyState());
    // взрослый тест, назначенный до v6 и ещё не начатый: проходит уже по v6 (разминки нет, старт — ожидаемый уровень или B1)
    if (st.section === "intro" && st.track !== "teen" && !st.v6 && st.core.length === 0) {
      st.v6 = true; delete st.warm;
      if (st.start === undefined) st.start = emptyState().start;
    }
    const fin = st.section === "intro" ? begin(st, bank) : advance(st, bank);
    if (fin) return submit(await load(id), st);
    // добавленные разделы: точка А с уровнем остаётся в маршруте
    if (a.checkpointId && !st.added) await db.checkpoint.update({ where: { id: a.checkpointId }, data: { status: "assigned" } }).catch(() => null);
    const result = await save(id, st, { status: "active", startedAt: a.startedAt ?? new Date() });
    if (a.mode === "student" && a.status === "new") revalidatePath("/student/tests");
    return result;
  });
}

/** Какие варианты ученик выбирал до итогового ответа: индексы вариантов, -1 — «Не знаю». Повторы подряд и итоговый — убираем. */
function trail(x: unknown, n: number, final: string | number | null): number[] {
  if (!Array.isArray(x)) return [];
  const out: number[] = [];
  for (const k of x.slice(0, 30)) if (Number.isInteger(k) && k >= -1 && k < n && out[out.length - 1] !== k) out.push(k as number);
  while (out.length && out[out.length - 1] === (final === null ? -1 : final)) out.pop();
  return out.slice(-10);
}

/** dk — «Не знаю»: засчитывается как неверный ответ, но в разборе отмечен отдельно. */
export async function answerCore(id: string, itemId: string, v: string | number | null, ms: number, dk = false, hinted = false, tried: unknown = [], sure?: boolean | null): Promise<R> {
  return wrap(async () => {
    const { st } = await load(id);
    const last = st.core[st.core.length - 1];
    if ((st.section !== "core" && st.section !== "vocab") || !last || last.id !== itemId || st.answers[itemId]) return { ok: true, view: publicView(st, await getLang()) };
    const it = st.items[itemId] as CoreItem;
    const val = dk ? null : typeof v === "number" ? v : str(v, 120);
    const tr = trail(tried, it.options?.length ?? 0, val);
    const ok = dk ? false : checkCore(it, val);
    // опечатка в слове при верной форме — засчитываем (только «вписать самому»), отмечаем для учителя
    const typo = !ok && !dk && typeof val === "string" && it.type !== "mcq" && it.type !== "fix" && it.skill === "grammar" && typoOk(val, it.accept ?? []);
    const ph = st.core[st.core.length - 1]?.ph;
    st.answers[itemId] = { v: val, ok: ok || typo, ms: Math.max(0, Math.min(3600e3, Math.round(ms) || 0)), ...(dk ? { dk: true } : {}), ...(hinted ? { h: true } : {}), ...(tr.length ? { tr } : {}),
      ...(typo ? { ty: true } : {}), ...(!dk && typeof sure === "boolean" && (ph === "t" || ph === "c" || ph === "g") ? { cf: (sure ? 1 : 0) as 0 | 1 } : {}) };
    if (advance(st, (await getBank(trackOf(st.track))).bank)) return submit(await load(id).then((l) => ({ ...l, st })), st);
    return save(id, st);
  });
}

/** Черновик ответа на вопрос к тексту или записи (-1 — «Не знаю»). Можно менять до «Завершить раздел». */
export async function draftText(id: string, qid: string, v: number): Promise<R> {
  return wrap(async () => {
    const { st } = await load(id);
    if (st.section !== "reading" && st.section !== "listening") return { ok: false, error: "section" };
    const ids = st.section === "reading" ? st.reading : st.listening;
    const done = st.section === "reading" ? st.rdone : st.ldone;
    const it = ids.filter((x) => !done.includes(x)).map((x) => st.items[x] as ReadItem | ListenItem).find((x) => x.questions.some((q) => q.id === qid));
    const q = it?.questions.find((x) => x.id === qid);
    if (!q || !Number.isInteger(v) || v < -1 || v >= q.options.length) return { ok: false, error: "q" };
    const prev = st.open?.[qid];
    if (typeof prev === "number" && prev !== v) st.openTr = { ...(st.openTr ?? {}), [qid]: [...(st.openTr?.[qid] ?? []), prev].slice(-10) };
    st.open = { ...(st.open ?? {}), [qid]: v };
    touch(st);
    await db.placementAttempt.update({ where: { id }, data: { state: json(st) } });
    return { ok: true };
  });
}

/** «Завершить раздел» чтения или аудирования: ответы засчитываются, вернуться к ним нельзя. */
export async function finishTexts(id: string): Promise<R> {
  return wrap(async () => {
    const l = await load(id); const { st } = l; const acc = () => l;
    if (st.section !== "reading" && st.section !== "listening") return { ok: true, view: publicView(st, await getLang()) };
    const ids = st.section === "reading" ? st.reading : st.listening;
    const done = st.section === "reading" ? st.rdone : st.ldone;
    for (const tid of ids.filter((x) => !done.includes(x))) {
      const it = st.items[tid] as ReadItem | ListenItem;
      for (const q of it.questions) {
        const v = st.open?.[q.id];
        const n = typeof v === "number" && v >= 0 && v < q.options.length ? v : null;
        const tr = (st.openTr?.[q.id] ?? []).filter((x) => x !== v);
        st.answers[q.id] = { v: n, ok: n === q.answer, ...(v === -1 ? { dk: true } : {}), ...(tr.length ? { tr } : {}) };
      }
      done.push(tid);
    }
    const { bank } = await getBank(trackOf(st.track));
    if (st.xt?.kind === st.section) { st.xdone = st.xt.kind; st.xt = undefined; } // дополнительный текст учителя — без следующего
    else if (addNextText(st, bank, st.section)) return save(id, st); // следующий текст — по результату предыдущего
    return closeAndGo(acc(), st, st.section);
  });
}

/** Ученик открыл текст вопроса говорения (по умолчанию вопрос только на слух) — учителю это видно. */
export async function peekSpeak(id: string, n: number): Promise<R> {
  return wrap(async () => {
    const { st } = await load(id);
    const sp = st.speaking ? (st.items[st.speaking.id] as { questions?: unknown[] } | undefined) : undefined;
    if (!sp?.questions || !Number.isInteger(n) || n < 1 || n > sp.questions.length) return { ok: false, error: "q" };
    if (!(st.peek ?? []).includes(String(n))) st.peek = [...(st.peek ?? []), String(n)];
    await db.placementAttempt.update({ where: { id }, data: { state: json(st) } });
    return { ok: true };
  });
}

/** Запись можно прослушать не больше двух раз — счётчик хранится на сервере. */
export async function notePlay(id: string, itemId: string): Promise<R> {
  return wrap(async () => {
    const { st } = await load(id);
    const it = st.items[itemId] as ListenItem | undefined;
    if (!it || it.type !== "listening") return { ok: false, error: "item" };
    const used = st.plays[itemId] ?? 0;
    if (used >= (it.plays ?? 2)) return { ok: false, error: "plays" };
    st.plays[itemId] = used + 1;
    return save(id, st);
  });
}

/** Черновик письма сохраняется по ходу; final — переход к говорению. */
export async function saveWriting(id: string, text: string, final: boolean): Promise<R> {
  return wrap(async () => {
    const l = await load(id); const { st } = l;
    if (st.section !== "writing") return { ok: true, view: publicView(st, await getLang()) };
    st.writing = { id: st.writing?.id ?? "", text: str(text, 8000) };
    if (final) {
      if (words(st.writing.text) < 3) return { ok: false, error: "empty" };
      return closeAndGo(l, st, "writing");
    }
    return save(id, st);
  });
}

/** Говорение записано (или микрофон не работает) — раздел закрывается; если это последний раздел, тест уходит учителю. */
export async function finishPlacement(id: string, noMic = false): Promise<R> {
  return wrap(async () => {
    const l = await load(id); const { st } = l;
    if (st.section !== "speaking") return { ok: false, error: "section" };
    const sp = st.speaking ? (st.items[st.speaking.id] as SpeakItem) : null;
    const recorded = Object.keys(st.speaking?.rec ?? {}).length;
    if (sp && recorded < sp.questions.length && !noMic) return { ok: false, error: "rec" };
    if (noMic && st.speaking) (st.speaking as { noMic?: boolean }).noMic = true;
    return closeAndGo(l, st, "speaking");
  });
}

/** Перейти к другому незавершённому разделу (после ядра). */
export async function goSection(id: string, sec: string): Promise<R> {
  return wrap(async () => {
    const { st } = await load(id);
    if (!(LATER as readonly string[]).includes(sec) || !availOf(st).includes(sec as Later) || st.section === "core" || st.section === "vocab" || st.section === "intro") return { ok: false, error: "section" };
    ensureTasks(st, (await getBank(trackOf(st.track))).bank); // старые прохождения: задание раздела могло ещё не быть выбрано
    goTo(st, sec as Later);
    return save(id, st);
  });
}

type Loaded = Awaited<ReturnType<typeof load>>;
async function closeAndGo(l: Loaded, st: Loaded["st"], sec: Later): Promise<R> {
  const { bank } = await getBank(trackOf(st.track));
  if (!closeSection(st, sec, bank)) return save(l.a.id, st);
  return submit(l, st, sec);
}

/** Разделов больше нет — тест уходит учителю. */
async function submit(l: Loaded, st: Loaded["st"], sec?: Later): Promise<R> {
  const { a } = l;
  st.section = "done";
  const extra = sec === "writing" || sec === "speaking" ? st.wsExtra?.[sec] : undefined; // ответ на дополнительное задание
  const xdone = st.xdone; st.xdone = undefined; // дополнительное задание другого уровня (грамматика, лексика, чтение, аудирование)
  const r = await save(a.id, st, { status: "submitted", submittedAt: new Date() });
  // точка А, уже выставленная по первому заданию, остаётся в маршруте — учитель при желании уточнит итог
  const cp = a.checkpointId ? await db.checkpoint.findUnique({ where: { id: a.checkpointId }, select: { status: true } }) : null;
  if (a.checkpointId && !((extra || xdone || st.added) && cp?.status === "done")) await db.checkpoint.update({ where: { id: a.checkpointId }, data: { status: "review", takenAt: new Date() } }).catch(() => null);
  if (a.mode !== "self") {
    const who = a.mode === "student" ? `${a.student?.name ?? ""} ${a.student?.lastName ?? ""}`.trim() : a.guestName ?? "";
    const parts = partsOf(st);
    const XN: Record<string, string> = { core: "грамматике", vocab: "лексике", reading: "чтению", listening: "аудированию" };
    const title = xdone ? `${who}: дополнительное задание по ${XN[xdone] ?? xdone} выполнено — проверьте`
      : extra ? `${who}: дополнительное задание по ${sec === "writing" ? "письму" : "говорению"} выполнено — проверьте`
      : st.added ? `${who}: добавленные разделы placement test пройдены — проверьте`
      : parts.includes("writing") || parts.includes("speaking") ? `${who}: placement test пройден — проверьте письмо и говорение` : `${who}: placement test пройден — посмотрите результат`;
    await notify({ userId: a.teacherId, kind: "test", title, action: "review", link: `/teacher/placement/${a.id}` });
  }
  revalidatePath("/teacher/placement");
  if (a.studentId) {
    publish(`homework-review:${a.teacherId}`, "change", {});
    revalidatePath("/teacher/homework");
    revalidatePath(`/teacher/students/${a.studentId}`);
    revalidatePath("/student/tests");
  }
  return r;
}

// ───────── Назад в грамматике и лексике (опечатка, передумал) ─────────

/** Посмотреть уже отвеченное задание ядра (idx с нуля) — с ответом ученика, без правильного. */
export async function peekCore(id: string, idx: number): Promise<R & { item?: unknown; given?: string | number | null; dk?: boolean }> {
  try {
    const { st } = await load(id);
    const x = st.core[idx];
    const inBlock = (y?: { ph?: string }) => !!y && (st.section === "vocab" ? !!y.ph?.startsWith("v") : st.section === "core" && !y.ph?.startsWith("v"));
    if (!inBlock(x) || !st.answers[x.id]) return { ok: false, error: "idx" };
    const it = st.items[x.id] as CoreItem;
    const ins = coreInstruction(it, trackOf(st.track));
    return { ok: true, item: { id: it.id, type: it.type, skill: it.skill, q: it.q, options: it.options ?? null, base: it.base ?? null, key: it.key ?? null, frame: it.frame ?? null, hint: (it as CoreItem & { hint_ru?: string }).hint_ru ?? null, instr: ins }, given: st.answers[x.id].v, dk: !!st.answers[x.id].dk };
  } catch { return { ok: false, error: "not found" }; }
}
/** Исправить ответ на уже пройденное задание ядра (пока раздел не закончен). */
export async function reviseCore(id: string, itemId: string, v: string | number | null, dk = false): Promise<R> {
  return wrap(async () => {
    const { st } = await load(id);
    const x = st.core.find((y) => y.id === itemId);
    const inBlock = !!x && (st.section === "vocab" ? !!x.ph?.startsWith("v") : st.section === "core" && !x.ph?.startsWith("v"));
    if (!inBlock || !st.answers[itemId]) return { ok: false, error: "idx" };
    const it = st.items[itemId] as CoreItem;
    const val = dk ? null : typeof v === "number" ? v : str(v, 120);
    const old = st.answers[itemId];
    // PT-02 переводит G-B1-T05 из gap в brackets. При повторном сохранении
    // без правок сохраняем уже записанную оценку в обоих снимках.
    const preserveOnNoChange = it.type === "fix"
      || (it.id === "G-B1-T05" && (it.type === "gap" || it.type === "brackets"));
    if (preserveOnNoChange && old.v === val && !!old.dk === dk) return { ok: true };
    const tr = [...(old.tr ?? []), ...(old.dk ? [-1] : old.v !== null && old.v !== val ? [old.v] : [])].slice(-10);
    const ok = dk ? false : checkCore(it, val);
    const typo = !ok && !dk && typeof val === "string" && it.type !== "mcq" && it.type !== "fix" && it.skill === "grammar" && typoOk(val, it.accept ?? []);
    st.answers[itemId] = { ...old, v: val, ok: ok || typo, ty: typo || undefined, dk: dk || undefined, ...(tr.length ? { tr } : {}) };
    return save(id, st);
  });
}

// ───────── Ссылка для нового человека ─────────

/** Новый человек вводит имя и контакт — создаётся прохождение, доступ к нему — по куке в этом браузере. */
export async function startGuest(code: string, name: string, contact: string, consent: boolean): Promise<R> {
  if (!(await rateLimit("pl-guest", 10, 600))) return { ok: false, error: "rate" };
  const link = await db.placementLink.findUnique({ where: { code } });
  if (!link || !link.active) return { ok: false, error: "link" };
  const n = str(name, 80), c = str(contact, 120);
  if (!n) return { ok: false, error: "name" };
  if (!c) return { ok: false, error: "contact" };
  if (!consent) return { ok: false, error: "consent" };
  const token = randomToken(24);
  const a = await db.placementAttempt.create({ data: { teacherId: link.teacherId, linkId: link.id, mode: "link", guestName: n, guestContact: c, token, track: trackOf(link.track), state: json({ ...emptyState(null, trackOf(link.track)), assessmentVersion: newAssessmentVersion("placement") }) } });
  (await cookies()).set(ptCookie(a.id), token, { httpOnly: true, secure: secureCookies, sameSite: "lax", path: "/", maxAge: 60 * 24 * 3600 });
  return { ok: true, id: a.id };
}

// ───────── Учитель ─────────

async function teacherAttempt(id: string) {
  const me = await requireUser("TEACHER");
  const a = await db.placementAttempt.findUnique({ where: { id }, include: { student: true } });
  if (!a || a.teacherId !== me.id) throw new Error("not found");
  if (readOnlyAssessment("placement", (a.state as { assessmentVersion?: string } | null)?.assessmentVersion)) throw Error("assessmentReadOnly");
  return { me, a };
}
// Не позволяем открытой ранее вкладке перезаписать новую версию проверки.
const revision = (a: { id: string; updatedAt: Date; review: unknown; status: string; showResult: boolean }) =>
  ({ id: a.id, updatedAt: a.updatedAt, review: { equals: json(a.review) }, status: a.status, showResult: a.showResult });
const changed = { ok: false as const, error: "Проверка изменилась. Обновите страницу и повторите действие." };
type SpeechRequest = { token: string; revision: string; stage: "format" | "language" | "rubric"; startedAt: number };
type TeacherAttempt = Awaited<ReturnType<typeof teacherAttempt>>["a"];

function speakingRequest(review: unknown) {
  return (review as { speakingRequest?: SpeechRequest } | null)?.speakingRequest;
}

function withoutSpeakingRequest(review: unknown) {
  const { speakingRequest: _, ...rest } = (review ?? {}) as Record<string, unknown>;
  return rest;
}

async function reserveSpeakingRequest(a: TeacherAttempt, sourceRevision: string, stage: SpeechRequest["stage"]) {
  const pending = speakingRequest(a.review);
  if (pending && Date.now() - pending.startedAt < 240_000) return null;
  const request = { token: randomUUID(), revision: sourceRevision, stage, startedAt: Date.now() };
  const saved = await db.placementAttempt.updateMany({
    where: { ...revision(a), state: { equals: json(a.state) } },
    data: { review: json({ ...(a.review as object ?? {}), speakingRequest: request }) },
  });
  return saved.count ? request : null;
}

async function releaseSpeakingRequest(id: string, token: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { a } = await teacherAttempt(id);
    if (speakingRequest(a.review)?.token !== token) return;
    const saved = await db.placementAttempt.updateMany({ where: revision(a), data: { review: json(withoutSpeakingRequest(a.review)) } });
    if (saved.count) return;
  }
}
const refreshT = (studentId?: string | null) => {
  revalidatePath("/teacher/placement");
  if (studentId) { revalidatePath(`/teacher/students/${studentId}`); revalidatePath("/student/route"); revalidatePath("/student/tests"); revalidatePath("/student"); }
};

/** «Пройти самой»: учитель проходит тест как ученик, результат видит сразу. */
/** Пройти тест самому. fresh — начать заново: незаконченный свой тест удаляется; иначе продолжаем незаконченный. */
export async function selfPlacement(fresh = false, trackIn?: Track): Promise<R> {
  const me = await requireUser("TEACHER");
  const track = teenOk(trackIn, me.email);
  const unfinished = { teacherId: me.id, mode: "self", track, status: { in: ["new", "active"] } };
  if (fresh) await db.placementAttempt.deleteMany({ where: unfinished });
  else {
    const open = await db.placementAttempt.findFirst({ where: unfinished, orderBy: { createdAt: "desc" } });
    if (open) return { ok: true, id: open.id };
  }
  const a = await db.placementAttempt.create({ data: { teacherId: me.id, mode: "self", track, token: randomToken(24), state: json({ ...withSeen(emptyState(null, track), await seenBy({ teacherId: me.id, mode: "self", track })), assessmentVersion: newAssessmentVersion("placement") }) } });
  return { ok: true, id: a.id };
}

/** Назначить вводный тест ученику (из «Курсы → Тесты» или из анкеты). */
/** Задания из прошлых прохождений — при новом тесте их берём в последнюю очередь. */
async function seenBy(where: { studentId?: string; teacherId?: string; mode?: string; track?: string }) {
  const prev = await db.placementAttempt.findMany({ where, select: { state: true }, orderBy: { createdAt: "desc" }, take: 5 });
  type S = { core?: { id: string }[]; writing?: { id?: string }; speaking?: { id?: string }; wsPrev?: { id?: string }[] };
  return [...new Set(prev.flatMap((p) => { const s = (p.state ?? {}) as S; return [...(s.core ?? []).map((x) => x.id), s.writing?.id, s.speaking?.id, ...(s.wsPrev ?? []).map((x) => x.id)].filter((x): x is string => !!x); }))];
}
const withSeen = (st: ReturnType<typeof emptyState>, seen: string[]) => (seen.length ? { ...st, seen } : st);

/** Teens доступна всем, когда банк готов; до этого — только владельцу платформы (для проверки). */
const teenOk = (t: Track | undefined, email?: string | null): Track => (t === "teen" && (TEEN_READY || isOwner(email)) ? "teen" : "adult");
const expectOf = (e?: string | null) => (e && e in EXPECT ? (e as Expect) : null);

/** Ступень грамматики из последнего пройденного теста ученика, где была грамматика. */
async function lastGrammar(studentId: string) {
  const xs = await db.placementAttempt.findMany({ where: { studentId, status: { in: ["submitted", "reviewed"] } }, orderBy: { createdAt: "desc" }, select: { id: true, state: true, submittedAt: true, createdAt: true, track: true, status: true } });
  for (const x of xs) {
    const st = stateOf(x.state);
    if (typeof st.step === "number" && partsOf(st).includes("core") && doneOf(st).includes("core"))
      return { step: st.step, sub: STEPS[Math.max(0, Math.min(8, st.step))], at: new Date(st.sdates?.core ?? (x.submittedAt ?? x.createdAt).getTime()) };
  }
  return null;
}

export type PlInfo = {
  grammar: { sub: string; when: string } | null;
  last: { id: string; when: string; status: string; done: string[]; parts: string[]; dates: Record<string, string> } | null; // последний тест ученика — в него можно добавить разделы
};
/** Для окна «Назначить тест»: уровень грамматики из прошлого теста и последний тест (добавить в него разделы). */
export async function placementInfo(studentId: string): Promise<PlInfo> {
  const me = await requireUser("TEACHER");
  const s = await db.student.findUnique({ where: { id: studentId }, select: { teacherId: true } });
  if (!s || s.teacherId !== me.id) return { grammar: null, last: null };
  const loc = (await getLang()) === "en" ? "en-GB" : "ru-RU";
  const fmt = (d: Date) => d.toLocaleDateString(loc, { day: "numeric", month: "short", timeZone: me.timezone ?? "Europe/Moscow" });
  const g = await lastGrammar(studentId);
  const la = await db.placementAttempt.findFirst({ where: { studentId, mode: "student" }, orderBy: { createdAt: "desc" }, select: { id: true, state: true, status: true, createdAt: true } });
  const st = la ? stateOf(la.state) : null;
  return {
    grammar: g ? { sub: g.sub, when: fmt(g.at) } : null,
    last: la && st ? { id: la.id, when: fmt(la.createdAt), status: la.status, done: doneOf(st), parts: partsOf(st), dates: Object.fromEntries(Object.entries(st.sdates ?? {}).map(([k, v]) => [k, fmt(new Date(v as number))])) } : null,
  };
}

const partsIn = (xs?: string[] | null): Section[] | undefined => {
  const p = SECTIONS.filter((x) => (xs ?? []).includes(x));
  return xs && p.length && p.length < SECTIONS.length ? p : undefined;
};
/** Ступень по выбору учителя «начинающий / средний / высокий» — когда грамматику не проверяем и прошлого теста нет. */
const stepOfExpect = (e: Expect, track: Track) => (track === "teen" ? ({ A1: 0, B1: 2, B2: 6 } as const)[e] : EXPECT[e] * 2);

export async function assignPlacement(studentId: string, expected?: string | null, trackIn?: Track, partsRaw?: string[] | null): Promise<R> {
  const me = await requireUser("TEACHER");
  const track = teenOk(trackIn, me.email);
  const s = await db.student.findUnique({ where: { id: studentId } });
  if (!s || s.teacherId !== me.id) return { ok: false, error: "not found" };
  const parts = partsIn(partsRaw);
  if (partsRaw && !parts && !SECTIONS.every((x) => partsRaw.includes(x))) return { ok: false, error: "parts" };
  // без грамматики: уровень — по грамматике прошлого теста, иначе по выбору учителя
  let base: { base: number; baseFrom: "test" | "teacher" } | null = null;
  if (parts && !parts.includes("core")) {
    const g = await lastGrammar(studentId);
    const e = expectOf(expected);
    if (g) base = { base: g.step, baseFrom: "test" };
    else if (e) base = { base: stepOfExpect(e, track), baseFrom: "teacher" };
    else return { ok: false, error: "level" };
  }
  const seen = await seenBy({ studentId, track });
  const c = await db.$transaction(async (tx) => {
    const [student] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Student" WHERE id = ${studentId} AND "teacherId" = ${me.id} FOR UPDATE`;
    if (!student || await tx.checkpoint.findFirst({ where: { studentId, kind: "entry", status: { in: ["assigned", "review"] } } })) return null;
    const r = await tx.roadmap.findFirst({ where: { studentId }, orderBy: { createdAt: "desc" } });
    const checkpoint = await tx.checkpoint.create({ data: { studentId, roadmapId: r?.id ?? null, kind: "entry", source: "placement" } });
    await tx.placementAttempt.create({ data: { teacherId: me.id, studentId, checkpointId: checkpoint.id, mode: "student", track, token: randomToken(24), state: json({ ...withSeen(emptyState(expectOf(expected), track), seen), ...(parts ? { parts } : {}), ...(base ?? {}), assessmentVersion: newAssessmentVersion("placement") }) } });
    return checkpoint;
  });
  if (!c) return { ok: false, error: (await getT()).t("rm.assignConflict") };
  if (s.userId) await notify({ userId: s.userId, kind: "test", title: track === "teen" ? "Учитель назначил тебе Placement test Teens — нажми, чтобы начать" : "Преподаватель назначил вам placement test — можно начинать", action: "take", link: `/student/test/${c.id}` });
  // и в «Обновления» учителя — что тест назначен (сразу отмечено сделанным: уйдёт из списка через сутки)
  const mine = await notify({ userId: me.id, kind: "test", title: `${[s.name, s.lastName].filter(Boolean).join(" ")}: назначен ${track === "teen" ? "Placement test Teens" : "placement test"}${s.userId ? "" : " (ученик ещё не вошёл на платформу — увидит после входа)"}`, link: `/teacher/students/${studentId}?tab=tests` });
  if (mine) await db.notification.update({ where: { id: mine.id }, data: { readAt: new Date(), doneAt: new Date() } });
  refreshT(studentId);
  return { ok: true, id: c.id };
}

export async function createPlacementLink(showResult: boolean, trackIn?: Track): Promise<R> {
  const me = await requireUser("TEACHER");
  const track = teenOk(trackIn, me.email);
  const code = shortCode(10).toLowerCase();
  // у каждой версии — своя действующая ссылка
  await db.placementLink.updateMany({ where: { teacherId: me.id, active: true, track }, data: { active: false } });
  const l = await db.placementLink.create({ data: { teacherId: me.id, code, showResult: !!showResult, track } });
  refreshT();
  return { ok: true, id: l.code };
}
export async function setLinkShowResult(code: string, on: boolean): Promise<R> {
  const me = await requireUser("TEACHER");
  await db.placementLink.updateMany({ where: { code, teacherId: me.id }, data: { showResult: !!on } });
  refreshT();
  return { ok: true };
}
export async function closePlacementLink(code: string): Promise<R> {
  const me = await requireUser("TEACHER");
  await db.placementLink.updateMany({ where: { code, teacherId: me.id }, data: { active: false } });
  refreshT();
  return { ok: true };
}

export type ReviewInput = { regrading?: boolean; rubric?: number; writing: Record<string, number>; speaking: Record<string, number>; points: boolean[]; comment: string; teacherObservation?: string; lesson?: { level: string; marks: Record<string, number> } | null; wNote?: string; sNote?: string; wTeacherNote?: string; writingTaskId?: string; sTeacherNote?: string; speakingTaskId?: string; wc?: Record<string, string>; sc?: Record<string, string> };
/** Комментарии к критериям: { критерий: текст } — только известные ключи, короткие тексты. */
const cleanNotes = (m: Record<string, string> | undefined) => Object.fromEntries(Object.entries(m ?? {}).filter(([k, v]) => /^[a-z]{2,20}$/.test(k) && typeof v === "string" && v.trim()).map(([k, v]) => [k, v.slice(0, 60000)]));
const cleanScores = (m: Record<string, number> | undefined, max = 5) => Object.fromEntries(Object.entries(m ?? {}).filter(([k, v]) => /^[a-z]{2,20}$/.test(k) && Number.isInteger(v) && v >= 0 && v <= max));

function keepApproved<T>(next: Record<string, T>, current: Record<string, T> | undefined, ids: readonly string[]) {
  for (const id of ids) {
    if (current?.[id] === undefined) delete next[id];
    else next[id] = current[id];
  }
  return next;
}

/** Баллы по критериям письма и говорения (v2 — 0–5 по Cambridge, v1 — прежние 0–3), пункты задания письма, комментарий (сохраняются по ходу проверки). */
export async function saveReview(id: string, r: ReviewInput): Promise<R> {
  return wrap(async () => {
    const { a } = await teacherAttempt(id);
    const draft = teacherReview(a);
    if ((r.rubric !== undefined && r.rubric !== 2) || (r.rubric !== 2 && (draft.regrading || draft.active.legacyReview)) ||
        !!r.regrading !== draft.regrading) return changed;
    const points = Array.isArray(r.points) ? r.points.slice(0, 10).map(Boolean) : [];
    const lesson = r.lesson && PL_LEVELS.includes(r.lesson.level as never) ? { level: r.lesson.level, marks: cleanScores(r.lesson.marks) } : r.lesson === null ? null : draft.active.lesson;
    const state = stateOf(a.state);
    const writing = wsReviewVersion(state, draft.stored, "writing");
    const speaking = wsReviewVersion(state, draft.stored, "speaking");
    const edited = draft.edit({
      writing: keepApproved(cleanScores(r.writing), draft.active.writing, writing?.approvedCriteria ?? []),
      speaking: keepApproved(cleanScores(r.speaking), draft.active.speaking, speaking?.approvedCriteria ?? []),
      points: writing?.confirmed ? draft.active.points : points,
      comment: str(r.comment, 8000), lesson,
      wNote: writing?.confirmed ? draft.active.wNote : str(r.wNote ?? "", 3000),
      sNote: speaking?.confirmed ? draft.active.sNote : str(r.sNote ?? "", 3000),
      wc: keepApproved(cleanNotes(r.wc), draft.active.wc, writing?.approvedCriteria ?? []),
      sc: keepApproved(cleanNotes(r.sc), draft.active.sc, speaking?.approvedCriteria ?? []),
    });
    const writingId = state.writing?.id, speakingId = state.speaking?.id;
    if ((r.writingTaskId && r.writingTaskId !== writingId) || (r.speakingTaskId && r.speakingTaskId !== speakingId)) return changed;
    const privateNotes = (current: SkillTeacherNotes | undefined, taskId: string | undefined, value: string | undefined) => {
      if (!taskId || typeof value !== "string") return current;
      const previous = current?.[taskId];
      const text = str(value, 60000);
      return text || previous ? { ...current, [taskId]: { ...previous, text } } : current;
    };
    const review = {
      ...edited,
      writingTeacherNotes: privateNotes(draft.stored.writingTeacherNotes, writingId, r.wTeacherNote),
      speakingTeacherNotes: privateNotes(draft.stored.speakingTeacherNotes, speakingId, r.sTeacherNote),
      ...(r.teacherObservation !== undefined ? { teacherObservation: str(r.teacherObservation, 3000) } : {}),
    };
    const saved = await db.placementAttempt.updateMany({ where: revision(a), data: { review: json(review) } });
    if (!saved.count) return changed;
    if (a.status === "submitted" && approvedFinal(a.state, a.review) && !approvedFinal(a.state, review)) {
      publish(`homework-review:${a.teacherId}`, "change", {});
      revalidatePath("/teacher/homework");
    }
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true };
  });
}

/** Decisions on the first Speaking stage persist before the rubric call. No marks or publication are changed. */
export async function decidePlacementSpeechLanguage(id: string, expected: string, expectedAt: string,
  change: AnnotationDecision): Promise<R & { analysis?: SpeakingLanguageAnalysis }> {
  return wrap(async () => {
    const { a, me } = await teacherAttempt(id);
    const state = stateOf(a.state), draft = teacherReview(a);
    const prepared = speakingLanguageSource(state, a.review), language = currentSpeakingLanguage(state, a.review);
    if (!prepared || !language || language.revision !== expected || language.at !== expectedAt ||
        prepared.version.approvedCriteria.length || draft.active.ai?.speaking?.languageRevision === language.revision ||
        (speakingRequest(a.review) && Date.now() - speakingRequest(a.review)!.startedAt < 240_000)) return changed;
    const decision = changeSpeakingLanguageAnnotation(language, prepared.answers, change);
    if (!decision) return changed;
    const analysis = { ...language, edits: decision.edits, at: new Date().toISOString() };
    const history: unknown[] = Array.isArray(draft.stored.placementAnnotationEvents) ? draft.stored.placementAnnotationEvents : [];
    const review = { ...draft.stored, speakingLanguage: analysis, placementAnnotationEvents: [...history, {
      at: analysis.at, actor: me.id, kind: "speaking", stage: "language", expected, taskId: state.speaking?.id,
      index: decision.index, previous: decision.previous, next: decision.next,
    }] };
    const saved = await db.placementAttempt.updateMany({ where: { ...revision(a), state: { equals: json(a.state) } }, data: { review: json(review) } });
    if (!saved.count) return changed;
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true, analysis };
  });
}

export async function decidePlacementAnnotation(id: string, kind: "writing" | "speaking", expected: string,
  change: AnnotationDecision): Promise<R & { edits?: PlScore["edits"]; comments?: Record<string, string>; note?: string; reviewCriterion?: string; refreshed?: PlScore; teacherNote?: string }> {
  return wrap(async () => {
    const { a, me } = await teacherAttempt(id);
    if ((kind !== "writing" && kind !== "speaking") || !change ||
        (!["accepted", "dismissed", "restored"].includes(change.decision)) || (kind !== "speaking" && change.decision === "restored")) return changed;
    const state = stateOf(a.state);
    const draft = teacherReview(a);
    const result = draft.active.ai?.[kind];
    const version = wsReviewVersion(state, draft.stored, kind);
    if (!result || !expected || result.at !== expected || !Number.isInteger(change.index) || !version) return changed;
    const answers = kind === "writing" ? [state.writing?.text ?? ""] : result.source === speechSource(state) ? result.transcripts ?? [] : [];
    if (change.kind && !EDIT_KINDS.includes(change.kind)) return changed;
    const adding = change.index === -1 && change.decision === "accepted" && change.add;
    const annotation = adding
      ? parsePlacementEdits([{ ...adding, part: adding.part + 1, corrected: change.corrected, category: change.category,
        explanation: change.explanation, kind: change.kind }], { kind, answers, criteria: RUB_V2[kind].map(({ id }) => ({ id, name: id, level: "", below: "" })) }).edits[0]
      : result.edits?.[change.index];
    if (!annotation || version.approvedCriteria.includes(annotation.criterion) ||
        (!adding && annotationRevision(annotation) !== change.current)) return changed;
    const source = answers[annotation.part];
    if (source?.slice(annotation.start, annotation.end) !== annotation.original) return changed;
    const stateOnly = kind === "speaking" && (change.decision === "dismissed" || change.decision === "restored");
    if (change.decision === "restored" && annotation.decision !== "dismissed") return changed;
    const category = stateOnly ? annotation.category : change.category ?? annotation.category;
    if (!stateOnly && category && (!EDIT_CATEGORIES.includes(category) || category === "pronunciation" ||
        (kind === "writing" && category === "transcription") ||
        (kind === "speaking" && (category === "punctuation" || category === "spelling")))) return changed;
    if (change.decision === "accepted" && (category === "transcription" || annotation.kind === "uncertain" || change.kind === "uncertain")) return changed;
    const corrected = stateOnly || change.corrected === undefined ? annotation.corrected : str(change.corrected, 700);
    const explanation = stateOnly || change.explanation === undefined ? annotation.explanation : str(change.explanation, 1600);
    if (!stateOnly && (!explanation || corrected === annotation.original)) return changed;
    const edited = { ...annotation, corrected, explanation, category, kind: stateOnly ? annotation.kind : category === "range" ? "suggestion" as const : change.kind ?? annotation.kind,
      decision: change.decision === "restored" ? undefined : change.decision };
    const oldEdits = result.edits ?? [];
    if (adding && oldEdits.some((edit) => annotationRevision({ ...edit, decision: undefined }) === annotationRevision(annotation))) return changed;
    const edits = adding ? [...oldEdits, edited] : oldEdits.map((edit, index) => index === change.index ? edited : edit);
    const noteKey = kind === "writing" ? "wc" : "sc";
    const summaryKey = kind === "writing" ? "wNote" : "sNote";
    const notes = { ...draft.active[noteKey] };
    const materiallyChanged = !!adding || stateOnly || change.decision === "dismissed" || change.kind !== undefined && change.kind !== annotation.kind || corrected !== annotation.corrected ||
      category !== annotation.category || explanation !== annotation.explanation;
    const needsExplanation = materiallyChanged && notes[annotation.criterion] === result.why[annotation.criterion];
    if (needsExplanation) delete notes[annotation.criterion];
    let note = materiallyChanged && draft.active[summaryKey] === result.summary ? "" : draft.active[summaryKey];
    let refreshed: PlScore | undefined;
    let privateUpdate: SkillTeacherNotes | undefined;
    const taskId = state.speaking?.id;
    if (kind === "speaking" && materiallyChanged && taskId) {
      const item = state.items[taskId] as SpeakItem;
      const diagnostics = draft.stored.placementDiagnosticHistory;
      const match = Array.isArray(diagnostics) && diagnostics.find(d => d?.protocol === 4 && d.taskId === taskId &&
        d.kind === "speaking" && d.at === result.at && d.languageRevision === result.languageRevision);
      const checked: ProductionDraft | undefined = match?.checked;
      const evidence = rubricSpeakingEvidence(answers, edits);
      const regenerated = checked && formatProductionFeedback({
        kind: "speaking", lang: "ru", level: item.level, below: "", task: item.intro_en ?? item.intro_ru,
        points: item.questions.map(q => q.q), answers: evidence.readable,
        criteria: RUB_V2.speaking.map(c => ({ id: c.id, name: c.name_ru, level: "", below: "" })),
      }, checked, { edits, unplaced: result.unplaced ?? 0 });
      // Pre-protocol drafts have no verifiable evidence to regenerate from.
      const why = regenerated?.score.why ?? {};
      refreshed = { ...result, edits, why, summary: regenerated?.score.summary ?? "", feedback: undefined,
        needsExamples: regenerated ? regenerated.score.needsExamples : [annotation.criterion] };
      for (const id of Object.keys(result.why)) {
        if (version.approvedCriteria.includes(id) || draft.active.sc?.[id] !== result.why[id]) continue;
        if (why[id]) notes[id] = why[id];
        else delete notes[id];
      }
      if (draft.active.sNote === result.summary) note = refreshed.summary;
      const previous = draft.stored.speakingTeacherNotes?.[taskId];
      if (previous?.generated !== undefined) {
        const generated = regenerated?.teacherNote ?? "";
        privateUpdate = { ...draft.stored.speakingTeacherNotes,
          [taskId]: { generated, text: previous.text === previous.generated ? generated : previous.text } };
      }
    }
    const assessment = draft.edit({
      [noteKey]: notes,
      [summaryKey]: note,
      ai: { ...draft.active.ai, [kind]: refreshed ?? { ...result, edits,
        ...(needsExplanation ? { needsExamples: [...new Set([...(result.needsExamples ?? []), annotation.criterion])] } : {}),
      } },
    });
    const history: unknown[] = Array.isArray(draft.stored.placementAnnotationEvents) ? draft.stored.placementAnnotationEvents : [];
    const review = { ...assessment, ...(privateUpdate && { speakingTeacherNotes: privateUpdate }), placementAnnotationEvents: [...history, {
      at: new Date().toISOString(), actor: me.id, kind, expected, taskId: state[kind]?.id,
      index: adding ? oldEdits.length : change.index, previous: adding ? null : annotation, next: edited,
    }] };
    const saved = await db.placementAttempt.updateMany({ where: { ...revision(a), state: { equals: json(a.state) } }, data: { review: json(review) } });
    if (!saved.count) return changed;
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true, edits, comments: notes, note, refreshed, teacherNote: taskId ? privateUpdate?.[taskId]?.text : undefined, ...(needsExplanation ? { reviewCriterion: annotation.criterion } : {}) };
  });
}

export async function acceptAllWritingAnnotations(id: string, expected: string): Promise<R & { edits?: PlScore["edits"]; accepted?: number }> {
  return wrap(async () => {
    const { a, me } = await teacherAttempt(id);
    const state = stateOf(a.state);
    const draft = teacherReview(a);
    const result = draft.active.ai?.writing;
    const version = wsReviewVersion(state, draft.stored, "writing");
    const text = state.writing?.text ?? "";
    if (!result?.at || result.at !== expected || !version || !text) return changed;
    const before = result.edits ?? [];
    const edits = acceptOpenAnnotations(before, text, version.approvedCriteria);
    const accepted = edits.filter((edit, index) => edit.decision === "accepted" && before[index]?.decision !== "accepted").length;
    if (!accepted) return { ok: true, edits, accepted: 0 };
    const assessment = draft.edit({ ai: { ...draft.active.ai, writing: { ...result, edits } } });
    const history: unknown[] = Array.isArray(draft.stored.placementAnnotationEvents) ? draft.stored.placementAnnotationEvents : [];
    const review = { ...assessment, placementAnnotationEvents: [...history, {
      at: new Date().toISOString(), actor: me.id, kind: "writing", expected, taskId: state.writing?.id, action: "accept-all", accepted,
    }] };
    const saved = await db.placementAttempt.updateMany({ where: { ...revision(a), state: { equals: json(a.state) } }, data: { review: json(review) } });
    if (!saved.count) return changed;
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true, edits, accepted };
  });
}

export async function decidePlacementRubric(id: string, kind: "writing" | "speaking", criterion: string, expected: WsReviewVersion, fields: WsReviewFields | null): Promise<R> {
  return wrap(async () => {
    const { a, me } = await teacherAttempt(id);
    if (!expected || (kind !== "writing" && kind !== "speaking") ||
        (a.status !== "submitted" && a.status !== "reviewed")) return changed;
    const active = teacherReview(a).active;
    const state = stateOf(a.state);
    if (!RUB_V2[kind].some(({ id }) => id === criterion)) return changed;
    const mark = active[kind]?.[criterion];
    const comment = (kind === "writing" ? active.wc : active.sc)?.[criterion] ?? "";
    const note = kind === "writing" ? active.wNote : active.sNote;
    const ai = active.ai?.[kind];
    const unassessed = kind === "speaking" && criterion === "pronunciation" && mark === undefined &&
      ai?.source === speechSource(state) && ai.scores?.pronunciation === null;
    if (fields && ((fields.mark === null ? !unassessed : fields.mark !== mark) ||
        (cleanNotes({ [criterion]: fields.comment })[criterion] ?? "") !== comment)) return changed;
    if (fields && ((ai?.needsExamples?.includes(criterion) && !comment.trim()) ||
        missingTeacherExample(ai, criterion, mark, comment))) return changed;
    const review = (a.review ?? {}) as Record<string, unknown>;
    const next = await applyWsCriterionDecision(state, review, kind, expected, me.id, criterion,
      fields ? { mark: fields.mark, comment } : null, note);
    if (next === review) return changed;
    const saved = await db.placementAttempt.updateMany({ where: { ...revision(a), state: { equals: json(a.state) } }, data: { review: json(next) } });
    if (!saved.count) return changed;
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true };
  });
}

export async function requestPlacementFinalAnalysis(id: string): Promise<R & { analysis?: FinalSummary; revision?: string }> {
  return wrap(async () => {
    const { a, me } = await teacherAttempt(id);
    if (a.status !== "submitted" && a.status !== "reviewed") return changed;
    if (provider() === "mock") return { ok: false, error: "off" };
    const st = stateOf(a.state);
    const stored = (a.review ?? {}) as Record<string, unknown>;
    if ((["writing", "speaking"] as const).some((kind) => wsReviewVersion(st, stored, kind)?.confirmed === false)) {
      return { ok: false, error: "approval" };
    }
    const { bank } = await getBank(trackOf(st.track));
    const lang = await getLang();
    const briefOf = (attempt: typeof a) => finalBrief(summarize(withManualCredit(attempt, stateOf(attempt.state)), bank), stateOf(attempt.state), teacherReview(attempt).active, lang);
    const brief = briefOf(a);
    if (!brief.level || !brief.skills.length) return { ok: false, error: "empty" };
    try {
      const ctx = await aiCtx(me);
      ctx.names = [...(ctx.names ?? []), a.student?.name, a.student?.lastName, a.guestName];
      const draft = await run("plfinal", { lang, brief }, ctx);
      const { a: latest } = await teacherAttempt(id);
      if (latest.status !== a.status || JSON.stringify(briefOf(latest)) !== JSON.stringify(brief)) return changed;
      return { ok: true, revision: a.updatedAt.toISOString(), analysis: draft };
    } catch (error) {
      return { ok: false, error: aiCode(error) };
    }
  });
}

async function refreshPlacementQueue(a: TeacherAttempt) {
  if (a.mode !== "student") return;
  await completeNotes(a.teacherId, { kind: ["test"], link: `/teacher/placement/${a.id}` });
  publish(`homework-review:${a.teacherId}`, "change", {});
  revalidatePath("/teacher/homework");
  revalidatePath("/teacher/placement");
  if (a.studentId) revalidatePath(`/teacher/students/${a.studentId}`);
}

export async function approvePlacementFinal(id: string, level: string, comment: string): Promise<R> {
  return wrap(async () => {
    const { a } = await teacherAttempt(id);
    if (stepIdx(level) < 0 || (a.status !== "submitted" && a.status !== "reviewed")) return changed;
    const view = teacherReview(a);
    if ((view.active.comment ?? "") !== str(comment, 8000)) return changed;
    const state = stateOf(a.state);
    const review = (a.review ?? {}) as Record<string, unknown>;
    if ((["writing", "speaking"] as const).some((kind) => wsReviewVersion(state, review, kind)?.confirmed === false)) return { ok: false, error: "approval" };
    if (approvedFinal(a.state, review)?.level !== level) {
      const result = { level, source: finalApprovalSource(a.state, review, level), approvedAt: new Date().toISOString() };
      const saved = await db.placementAttempt.updateMany({
        where: { ...revision(a), state: { equals: json(a.state) } },
        data: { review: json({ ...review, approvedFinal: result }) },
      });
      if (!saved.count) return changed;
    }
    await refreshPlacementQueue(a);
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true };
  });
}

/** Итог выбирает учитель. Для ученика он становится точкой A маршрута. */
export async function finalizePlacement(id: string, level: string, rubric?: number, regrading = false): Promise<R> {
  return wrap(async () => {
    const { a, me } = await teacherAttempt(id);
    const studentId = a.mode === "student" ? a.student?.id : undefined;
    if (studentId && a.student?.teacherId !== me.id) return changed;
    const checkpoint = studentId && a.checkpointId ? await db.checkpoint.findUnique({ where: { id: a.checkpointId } }) : null;
    if (checkpoint && (checkpoint.studentId !== studentId || checkpoint.kind !== "entry")) return changed;
    if (stepIdx(level) < 0) return { ok: false, error: "level" };
    if (a.status !== "submitted" && a.status !== "reviewed") return { ok: false, error: "status" };
    const approval = approvedFinal(a.state, a.review);
    if (!approval || approval.level !== level) return { ok: false, error: "approval" };
    if (approval.appliedAt && a.status === "reviewed" && a.level === level && (!studentId || checkpoint?.status === "done")) return { ok: true };
    const draft = teacherReview(a);
    if (regrading !== draft.regrading || ((regrading || draft.active.legacyReview) && rubric !== 2)) return changed;
    const missing = regrading && missingReassessment(draft.stored, draft.active, wsReviewLocked(stateOf(a.state), a.review, "speaking"));
    if (missing) return { ok: false, error: missing === "writing" ? "reviewWriting" : "reviewSpeaking" };
    const review = regrading
      ? { ...draft.active, legacyReview: { ...draft.active.legacyReview, at: new Date().toISOString() } }
      : (a.review ?? {}) as Record<string, unknown>;
    let checkpointResults: ReturnType<typeof json> | undefined;
    if (studentId) {
      const st = withManualCredit(a, stateOf(a.state));
      const { bank } = await getBank(trackOf(st.track));
      const sm = summarize(st, bank);
      const pct = (rows: [number, number][]) => { const t = rows.reduce((x, r) => [x[0] + r[0], x[1] + r[1]], [0, 0]); return t[1] ? Math.round((t[0] / t[1]) * 100) : undefined; };
      const skills = {
        grammar: pct(Object.values(sm.core).map((r) => r.grammar)), vocabulary: pct(Object.values(sm.core).map((r) => r.vocabulary)),
        reading: pct(Object.values(sm.reading)), listening: pct(Object.values(sm.listening)),
        ...wsPercent(review), // письмо и говорение — средний балл учителя по критериям
      };
      const wrong = st.core.map((x) => st.items[x.id] as CoreItem).filter((it) => it && !st.answers[it.id]?.ok);
      const right = st.core.map((x) => st.items[x.id] as CoreItem).filter((it) => it && st.answers[it.id]?.ok && it.level !== "A1");
      const uniq = (xs: CoreItem[]) => [...new Map(xs.map((x) => [x.topic_id, [x.topic_en, x.topic_ru]])).values()];
      checkpointResults = json({ skills: Object.fromEntries(Object.entries(skills).filter(([, v]) => v !== undefined)), weak: uniq(wrong).slice(0, 8), strong: uniq(right).slice(0, 4), placement: id, shown: a.showResult });
    }
    const finalized = await db.$transaction(async (tx) => {
      const update = await tx.placementAttempt.updateMany({ where: { ...revision(a), state: { equals: json(a.state) } }, data: { level, status: "reviewed", reviewedAt: new Date(),
        review: json({ ...review, manualCreditVisibleAt: new Date().toISOString(), approvedFinal: { ...approval, source: finalApprovalSource(a.state, review, level), appliedAt: new Date().toISOString() } }) } });
      if (update.count && studentId && checkpointResults) {
        const data = { status: "done", level, takenAt: a.submittedAt ?? new Date(), results: checkpointResults };
        if (checkpoint) {
          await tx.checkpoint.update({ where: { id: checkpoint.id, studentId, kind: "entry" }, data });
        } else {
          const roadmap = await tx.roadmap.findFirst({ where: { studentId }, orderBy: { createdAt: "desc" }, select: { id: true } });
          const entry = await tx.checkpoint.create({ data: { ...data, studentId, roadmapId: roadmap?.id, kind: "entry", source: "placement" } });
          await tx.placementAttempt.update({ where: { id }, data: { checkpointId: entry.id } });
        }
        await tx.student.update({ where: { id: studentId, teacherId: me.id }, data: { level } });
      }
      return update.count;
    });
    if (!finalized) return changed;
    await refreshPlacementQueue(a);
    refreshT(a.studentId);
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true };
  });
}

/** «Отправить ученику в Telegram»: итог теста (уровень и комментарий) — в бот VibeOn, со ссылкой на подробный результат.
 *  Результат заодно открывается ученику в кабинете. */
export async function sendResultTelegram(id: string): Promise<R> {
  return wrap(async () => {
    const { a } = await teacherAttempt(id);
    if (!a.level) return { ok: false, error: "Сначала выставьте итоговый уровень" };
    const u = a.student?.userId ? await db.user.findUnique({ where: { id: a.student.userId }, select: { telegramChatId: true } }) : null;
    if (!u?.telegramChatId || !tgEnabled()) return { ok: false, error: "Ученик ещё не подключил Telegram-бот — попросите его подключить (в анкете, у значка бота)" };
    if (!a.showResult) { const shown = await setShowResult(id, true); if (!shown.ok) return shown; }
    const comment = String(((a.review ?? {}) as { comment?: string }).comment ?? "").trim();
    const name = a.student?.name ?? "";
    const text = `${name ? name + ", " : ""}${a.track === "teen" ? "результат твоего Placement test" : "результат вашего placement test"}: уровень ${a.level}.${comment ? `\n\n${comment.slice(0, 1500)}` : ""}`;
    await tgSend(u.telegramChatId, text, `${env.appUrl}/student/test/${a.checkpointId}`, "Подробный результат");
    await db.$executeRaw`UPDATE "PlacementAttempt" SET review = review || jsonb_build_object('tgSentAt', ${new Date().toISOString()}::text), "updatedAt" = now() WHERE id = ${id}`;
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true };
  });
}

/** «Показать результат ученику». */
export async function setShowResult(id: string, on: boolean): Promise<R> {
  return wrap(async () => {
    const { a } = await teacherAttempt(id);
    const review = (a.review ?? {}) as Record<string, unknown>;
    if (on && review.legacyReview && a.status !== "reviewed") return { ok: false, error: "Сначала утвердите итоговый уровень" };
    const report = storedReport(review);
    const updated = {
      ...review,
      ...(on && !review.shownAt ? { shownAt: new Date().toISOString() } : {}),
      ...(lastPublication(report) ? { report: { ...report, resultVisible: !!on } } : {}),
    };
    const saved = await db.placementAttempt.updateMany({ where: revision(a), data: { showResult: !!on, review: json(updated) } });
    if (!saved.count) return changed;
    if (a.checkpointId) {
      revalidatePath(`/student/test/${a.checkpointId}`);
      const c = await db.checkpoint.findUnique({ where: { id: a.checkpointId } });
      if (c) await db.checkpoint.update({ where: { id: c.id }, data: { results: json({ ...((c.results ?? {}) as object), shown: !!on }) } });
    }
    if (on && a.student?.userId) await notify({ userId: a.student.userId, kind: "test", title: "Готов результат placement test", action: "review", link: `/student/test/${a.checkpointId}`, dedupe: `pl-shown:${id}` });
    refreshT(a.studentId);
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true };
  });
}

/** «Глазик» на разборе: учитель открывает ученику скрипт записи. */
export async function toggleReveal(id: string, itemId: string): Promise<R> {
  return wrap(async () => {
    const { a } = await teacherAttempt(id);
    if (!stateOf(a.state).items[itemId]) return { ok: false, error: "item" };
    const reveal = a.reveal.includes(itemId) ? a.reveal.filter((x) => x !== itemId) : [...a.reveal, itemId];
    await db.placementAttempt.update({ where: { id }, data: { reveal } });
    return { ok: true };
  });
}

export async function deletePlacement(id: string): Promise<R> {
  return wrap(async () => {
    const { a } = await teacherAttempt(id);
    await db.placementAttempt.delete({ where: { id } });
    if (a.checkpointId && a.status !== "reviewed") await db.checkpoint.deleteMany({ where: { id: a.checkpointId } });
    refreshT(a.studentId);
    return { ok: true };
  });
}

/** Ученик на разборе: скрипты, которые открыл учитель (опрос раз в несколько секунд). */
export async function revealState(id: string, publicationId?: string): Promise<Record<string, string>> {
  const acc = await attemptFor(id);
  if (!acc || !(acc.a.showResult || acc.who === "teacher")) return {};
  const scripts = revealedScripts(stateOf(acc.a.state), acc.a.reveal);
  if (!publicationId) return scripts;
  const r = storedReport(acc.a.review), p = lastPublication(r);
  if (acc.a.status !== "reviewed" || !r.sent || r.resultVisible !== true || p?.schema !== 1 || p.id !== publicationId) return {};
  return publicationScripts(p, scripts);
}

/** Дополнительное задание письма или говорения уровнем выше (dir = 1) или ниже (-1). Одно на навык; в итог идёт последний ответ,
 *  прошлый остаётся в разборе. Ученику открывается только этот раздел. */
export async function assignExtraWS(id: string, kind: "writing" | "speaking", dir: number): Promise<R> {
  return wrap(async () => {
    const { a } = await teacherAttempt(id);
    if (a.status !== "submitted" && a.status !== "reviewed") return { ok: false, error: "status" };
    const st = stateOf(a.state);
    if (st.wsExtra?.[kind]) return { ok: false, error: "once" };
    const cur = kind === "writing" ? st.writing : st.speaking;
    if (!cur) return { ok: false, error: "task" };
    const it = st.items[cur.id] as WriteItem | SpeakItem;
    const li = PL_LEVELS.indexOf(it.level) + (dir > 0 ? 1 : -1);
    if (li < 0 || li > 4) return { ok: false, error: "edge" };
    const { bank } = await getBank(trackOf(st.track));
    const used = [cur.id, ...(st.wsPrev ?? []).map((x) => x.id)];
    const nx = kind === "writing" ? pickTask(bank.writing, PL_LEVELS[li], false, Math.random, used) : pickTask(bank.speaking, PL_LEVELS[li], false, Math.random, used);
    if (!nx) return { ok: false, error: "task" };
    const review = (a.review ?? {}) as Record<string, unknown>;
    const draft = teacherReview(a);
    const revised = draft.stored.cambridgeDraft;
    const previous = revised?.[kind] && Object.keys(revised[kind]).length ? draft.active : draft.stored;
    const rubric = draft.regrading && previous === draft.stored ? 1 : rubricOf(previous).ver;
    st.wsPrev = [...(st.wsPrev ?? []), kind === "writing"
      ? { kind, rubric, id: cur.id, text: (cur as { text: string }).text, marks: previous.writing, points: previous.points }
      : { kind, rubric, id: cur.id, rec: (cur as { rec: Record<string, string> }).rec, rerec: st.rerec, peek: st.peek, marks: previous.speaking }];
    st.items[nx.id] = nx;
    if (kind === "writing") st.writing = { id: nx.id, text: "" };
    else { st.speaking = { id: nx.id, rec: {} }; st.rerec = {}; st.peek = undefined; (st.speaking as { noMic?: boolean }).noMic = undefined; }
    st.wsExtra = { ...(st.wsExtra ?? {}), [kind]: dir > 0 ? 1 : -1 };
    st.closed = LATER.filter((x) => x !== kind);
    st.section = kind; enter(st, kind);
    const clear = { [kind]: {}, ...(kind === "writing" ? { points: [], wc: {}, wNote: "" } : { sc: {}, sNote: "", lesson: null }) };
    const nextReview = { ...review, rubric: draft.regrading ? 1 : 2, ...(draft.regrading ? { legacyReview: draft.active.legacyReview } : {}), ...clear,
      ai: { ...draft.stored.ai, [kind]: undefined }, ...(revised ? { cambridgeDraft: { ...revised, ...clear, ai: { ...revised.ai, [kind]: undefined } } } : {}) };
    if (!(await db.placementAttempt.updateMany({ where: revision(a), data: { state: json(st), review: json(nextReview), status: "active" } })).count) return changed;
    if (a.mode === "student" && a.student?.userId)
      await notify({ userId: a.student.userId, kind: "test", title: kind === "writing" ? "Преподаватель дал дополнительное задание по письму" : "Преподаватель дал дополнительное задание по говорению", action: "decide", link: a.checkpointId ? `/student/test/${a.checkpointId}` : `/placement/${id}` });
    refreshT(a.studentId);
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true };
  });
}

/** Дополнительное задание другого уровня в блоке грамматики, лексики, чтения или аудирования (уточнить уровень):
 *  грамматика — 8 заданий уровня, лексика — 6, чтение и аудирование — один текст. Тест снова «проходит» ученик,
 *  результат ученику не показывается, пока учитель не сохранит итог заново. */
export async function assignExtraBlock(id: string, kind: "core" | "vocab" | "reading" | "listening", level: string): Promise<R> {
  return wrap(async () => {
    const { a } = await teacherAttempt(id);
    if (a.status !== "submitted" && a.status !== "reviewed") return { ok: false, error: "status" };
    if (!(PL_LEVELS as readonly string[]).includes(level)) return { ok: false, error: "level" };
    const L = level as (typeof PL_LEVELS)[number];
    const st = stateOf(a.state);
    const { bank } = await getBank(trackOf(st.track));
    const used = new Set([...Object.keys(st.items), ...(st.seen ?? [])]);
    const rnd = () => Math.random();
    const shuffle = <T,>(xs: T[]) => xs.map((x) => [rnd(), x] as const).sort((p, q) => p[0] - q[0]).map((x) => x[1]);
    if (kind === "core" || kind === "vocab") {
      const pool = bank.core.filter((x) => x.level === L && x.skill === (kind === "core" ? "grammar" : "vocabulary") && !used.has(x.id));
      // по одному-два из разных групп тем, простые и сложные вперемешку
      const byGroup = new Map<string, CoreItem[]>();
      for (const x of shuffle(pool)) byGroup.set(x.group ?? x.topic_id, [...(byGroup.get(x.group ?? x.topic_id) ?? []), x]);
      const want = kind === "core" ? 8 : 6, picked: CoreItem[] = [];
      for (let round = 0; picked.length < want && round < 4; round++) for (const g of byGroup.values()) { if (picked.length >= want) break; if (g[round]) picked.push(g[round]); }
      if (!picked.length) return { ok: false, error: "task" };
      for (const x of picked) st.items[x.id] = x;
      st.xq = { kind, level: L, ids: picked.map((x) => x.id) };
      st.section = kind; enter(st, kind);
      advance(st, bank);
    } else {
      const list = (kind === "reading" ? bank.reading : bank.listening) as (ReadItem | ListenItem)[];
      const cand = shuffle(list.filter((x) => x.level === L && !used.has(x.id)));
      const x = cand[0];
      if (!x) return { ok: false, error: "task" };
      st.items[x.id] = x;
      (kind === "reading" ? st.reading : st.listening).push(x.id);
      st.xt = { kind, level: L };
      st.closed = LATER.filter((k) => k !== kind);
      st.section = kind; enter(st, kind);
    }
    st.xs = [...(st.xs ?? []), { kind, level: L, at: Date.now() }];
    await db.placementAttempt.update({ where: { id }, data: { state: json(st), status: "active", showResult: false } });
    const NAME: Record<string, string> = { core: "грамматике", vocab: "лексике", reading: "чтению", listening: "аудированию" };
    if (a.mode === "student" && a.student?.userId)
      await notify({ userId: a.student.userId, kind: "test", title: `Преподаватель дал дополнительное задание по ${NAME[kind]}`, action: "decide", link: a.checkpointId ? `/student/test/${a.checkpointId}` : `/placement/${id}` });
    refreshT(a.studentId);
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true };
  });
}

/** «Добавить разделы» в пройденный тест: новые разделы идут в тот же тест, ученик их проходит, результат — там же.
 *  Уже пройденный раздел так не повторить — для сравнения прогресса назначается новый тест. */
export async function addSections(id: string, partsRaw: string[]): Promise<R> {
  return wrap(async () => {
    const acc = await attemptFor(id);
    if (!acc || acc.who !== "teacher") return { ok: false, error: "not found" };
    const { a } = acc;
    if (a.mode !== "student" || (a.status !== "submitted" && a.status !== "reviewed")) return { ok: false, error: "status" };
    const st = stateOf(a.state);
    const done = doneOf(st);
    const add = SECTIONS.filter((x) => partsRaw.includes(x) && !done.includes(x));
    // грамматику нельзя добавить после лексики: лексика уже шла от уровня, выбранного без неё
    if (!add.length || (add.includes("core") && done.includes("vocab"))) return { ok: false, error: "parts" };
    st.parts = [...new Set([...partsOf(st).filter((x) => done.includes(x)), ...add])].sort((x, y) => SECTIONS.indexOf(x) - SECTIONS.indexOf(y));
    st.added = Date.now();
    st.section = "intro";
    await db.placementAttempt.update({ where: { id }, data: { state: json(st), status: "active" } });
    if (a.student?.userId)
      await notify({ userId: a.student.userId, kind: "test", title: "Преподаватель добавил разделы в ваш placement test — можно продолжать", action: "take", link: a.checkpointId ? `/student/test/${a.checkpointId}` : `/placement/${id}` });
    refreshT(a.studentId);
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true };
  });
}

/** Вопросы для урока (говорение уровнем выше/ниже) — дописать в заметку ближайшего урока ученика. */
export async function addSpeakingToLesson(id: string, level: string, questions: string[]): Promise<R & { when?: string }> {
  return wrap(async () => {
    const { me, a } = await teacherAttempt(id);
    if (!a.studentId) return { ok: false, error: "nostudent" };
    const l = await db.lessonInstance.findFirst({ where: { studentId: a.studentId, status: "PLANNED", startsAt: { gte: new Date(Date.now() - 3600e3) } }, orderBy: { startsAt: "asc" } });
    if (!l) return { ok: false, error: "nolesson" };
    void me;
    const block = [`Placement test — говорение ${str(level, 4)}:`, ...questions.slice(0, 8).map((q, i) => `${i + 1}. ${str(q, 300)}`)].join("\n");
    await db.lessonInstance.update({ where: { id: l.id }, data: { note: l.note ? `${l.note}\n\n${block}` : block } });
    return { ok: true, when: l.startsAt.toISOString() };
  });
}

// ───────── Отчёт (PDF и кабинет ученика) ─────────

const reportRequestId = (id: string) => typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
function reportCfg(cfg: RCfg): RCfg {
  const on = Object.fromEntries(R_BLOCKS.filter((b) => typeof cfg?.on?.[b] === "boolean").map((b) => [b, !!cfg.on[b]]));
  const texts = Object.fromEntries(Object.entries(cfg?.texts ?? {}).filter(([k, t]) => /^(ru|en):(level|strong|work|plan|comment)$/.test(k) && typeof t === "string").map(([k, t]) => [k, str(t, 5000)]));
  return { lang: cfg?.lang === "en" ? "en" : "ru", on, texts };
}
function withReportDraft(r: StoredReport, v: RVariant, cfg: RCfg, draftId: string): StoredReport {
  return { ...r, draft: { ...r.draft, [v]: cfg }, draftIds: { ...r.draftIds, [v]: draftId } };
}

/** Редактирование и печать обновляют только черновик своего варианта. */
export async function saveReport(id: string, v: RVariant, cfg: RCfg, expected: string | null, draftId: string): Promise<R> {
  return wrap(async () => {
    if ((v !== "student" && v !== "parent") || !reportRequestId(draftId)) return { ok: false, error: "variant" };
    for (let retry = 0; retry < 3; retry++) {
      const { a } = await teacherAttempt(id);
      const prev = storedReport(a.review), current = prev.draftIds?.[v] ?? null;
      if (current === draftId) return { ok: true };
      if (current !== expected) return changed;
      const report = withReportDraft(prev, v, reportCfg(cfg), draftId);
      if ((await db.placementAttempt.updateMany({ where: revision(a), data: { review: json({ ...(a.review as object), report }) } })).count) return { ok: true };
    }
    return changed;
  });
}

type ReportSend = { expected: PublicationStamp } & (
  { on: false } | { on: true; id: string; cfg: RCfg; draftId: string | null; source: string }
);

/** Явная отправка сохраняет снимок отчёта и разбора после включения версии записи. */
export async function sendReport(id: string, intent: ReportSend): Promise<R> {
  return wrap(async () => {
    if (!intent?.expected || typeof intent.on !== "boolean" || (intent.on && !reportRequestId(intent.id))) return changed;
    for (let retry = 0; retry < 3; retry++) {
      const { a, me } = await teacherAttempt(id);
      if (a.mode !== "student") return { ok: false, error: "mode" };
      const prev = storedReport(a.review), stamp = publicationStamp(prev);
      if (intent.on && !reportPublicationEnabled && lastPublication(prev)) return { ok: false, error: "paused" };
      if (intent.on && !reportPublicationEnabled && prev.legacySendId === intent.id && stamp.sent)
        return a.showResult ? { ok: true } : changed;
      if (intent.on && prev.publications?.some((p) => p.id === intent.id))
        return prev.sent && lastPublication(prev)?.id === intent.id && prev.draftIds?.student === intent.id ? { ok: true } : changed;
      if (!intent.on && !stamp.sent && stamp.version === intent.expected.version) return { ok: true };
      if (stamp.sent !== intent.expected.sent || stamp.version !== intent.expected.version) return changed;

      let report: StoredReport = { ...prev, sent: false };
      if (intent.on) {
        if (!a.level || a.status !== "reviewed") return { ok: false, error: "level" };
        if ((prev.draftIds?.student ?? null) !== intent.draftId) return changed;
        const data = await reportData(a, stateOf(a.state));
        if (data.writingNeedsApproval) return { ok: false, error: "reviewWriting" };
        if (data.speakingNeedsApproval) return { ok: false, error: "reviewSpeaking" };
        if (reportSource(data, me.timezone) !== intent.source) return changed;
        const cfg = reportCfg(intent.cfg), sentAt = new Date().toISOString();
        report = { ...withReportDraft(prev, "student", cfg, intent.id), sent: true, sentAt };
        if (reportPublicationEnabled) {
          if (!a.showResult) return { ok: false, error: "visibility" };
          if (!a.student?.userId || !a.checkpointId || !await db.checkpoint.findFirst({ where: { id: a.checkpointId, kind: "entry", studentId: a.student.id }, select: { id: true } }))
            return { ok: false, error: "recipient" };
          report.resultVisible = true;
          report.publications = [...(prev.publications ?? []), makePublication(data, cfg, intent.id, sentAt, me.timezone)];
        } else {
          // During the reader rollout, a never-versioned attempt keeps its old Send.
          report.student = cfg;
          report.legacySendId = intent.id;
        }
      }
      const where = { ...revision(a), state: { equals: json(a.state) }, level: a.level };
      const showLegacyResult = !reportPublicationEnabled && intent.on && !a.showResult;
      const existing = (a.review ?? {}) as Record<string, unknown>;
      const next = { ...existing, report, ...(showLegacyResult && !existing.shownAt ? { shownAt: new Date().toISOString() } : {}) };
      const persist = async (store: Pick<typeof db, "placementAttempt" | "checkpoint">) => {
        const { count } = await store.placementAttempt.updateMany({
          where, data: { review: json(next), ...(showLegacyResult ? { showResult: true } : {}) },
        });
        if (count && showLegacyResult && a.checkpointId) {
          const c = await store.checkpoint.findUnique({ where: { id: a.checkpointId } });
          if (c) await store.checkpoint.update({ where: { id: c.id }, data: { results: json({ ...((c.results ?? {}) as object), shown: true }) } });
        }
        return count;
      };
      // Keep the old one-click visibility in fallback without a later write reviving a manually hidden report.
      const saved = showLegacyResult ? await db.$transaction(persist) : await persist(db);
      if (saved) {
        if (showLegacyResult) {
          if (a.student?.userId) await notify({ userId: a.student.userId, kind: "test", title: "Готов результат placement test", action: "review", link: `/student/test/${a.checkpointId}`, dedupe: `pl-shown:${id}` });
          refreshT(a.studentId);
        }
        revalidatePath(`/teacher/placement/${id}`);
        revalidatePath("/student/tests");
        if (a.checkpointId) revalidatePath(`/student/test/${a.checkpointId}`);
        return { ok: true };
      }
    }
    return changed;
  });
}

// ───────── ИИ-проверка письма и говорения ─────────

/** Расшифровка принадлежит конкретным записям и доступна до выставления баллов. */
export async function saveSpeechTranscript(id: string, source: string, texts: string[], timings: WordTiming[][] = []): Promise<R & { texts?: string[]; english?: number[]; timings?: WordTiming[][] }> {
  return wrap(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { a } = await teacherAttempt(id), st = stateOf(a.state);
      const item = st.speaking && st.items[st.speaking.id] as SpeakItem | undefined;
      if (!item || source !== speechSource(st)) return changed;
      if (!Array.isArray(texts) || texts.length !== item.questions.length || texts.some((v, i) =>
        typeof v !== "string" || v.length > 20000 || (!st.speaking?.rec?.[String(i + 1)] && v !== ""))) return changed;
      if (!texts.some((v) => v.trim())) return { ok: false, error: "emptySpeech" };
      const previous = speechTranscript(st, teacherReview(a));
      if (!Array.isArray(timings) || timings.length > texts.length || timings.some((words, index) =>
        !Array.isArray(words) || words.length > 3500 || words.some((token, j) => !token ||
          ![token.start, token.end, token.fromMs, token.toMs].every(Number.isSafeInteger) ||
          token.start < (words[j - 1]?.end ?? 0) || token.end <= token.start || token.end > texts[index].length ||
          token.fromMs < (words[j - 1]?.fromMs ?? 0) || token.toMs <= token.fromMs || token.toMs > 330000 ||
          (token.confidence !== undefined && (!Number.isFinite(token.confidence) || token.confidence <= 0 || token.confidence > 1))))) return changed;
      const timingRows = [...previous.timings];
      const english = new Set(previous.english);
      const questions = { ...transcriptDisplays(a.review, source) };
      const merged = texts.map((text, i) => {
        const existing = previous.matched ? previous.texts[i] : undefined;
        if (!text.trim() || english.has(i)) return existing ?? "";
        english.add(i);
        timingRows[i] = timings[i] ?? [];
        if (questions[i]) questions[i] = { phonetics: questions[i].phonetics };
        return text;
      });
      const review = { ...(a.review as object), speechTranscript: { source, texts: merged, english: [...english], timings: Array.from(merged, (_, i) => timingRows[i] ?? []) }, speechDisplay: { source, questions } };
      const saved = await db.placementAttempt.updateMany({ where: revision(a), data: { review: json(review) } });
      if (saved.count) return { ok: true, texts: merged, english: [...english], timings: Array.from(merged, (_, i) => timingRows[i] ?? []) };
    }
    return changed;
  });
}

export async function correctPlacementTranscript(id: string, source: string, question: number, expected: string, replacement: string):
  Promise<R & { text?: string; display?: TranscriptDisplay; marks?: Record<string, number>; comments?: Record<string, string>; note?: string }> {
  return wrap(async () => {
    const { a, me } = await teacherAttempt(id);
    const state = stateOf(a.state);
    const draft = teacherReview(a);
    const version = wsReviewVersion(state, draft.stored, "speaking");
    const transcript = speechTranscript(state, draft);
    if (!version || version.approvedCriteria.length || !source || transcript.source !== source ||
        !Number.isInteger(question) || !state.speaking?.rec?.[String(question + 1)] ||
        !transcript.english.includes(question) || transcript.texts[question] !== expected ||
        typeof replacement !== "string" || replacement.length > 20000) return changed;
    const text = replacement.trim();
    if (!text || text === expected) return changed;
    const texts = transcript.texts.map((previous, index) => index === question ? text : previous);
    const timings = texts.map((_, index) => index === question ? [] : transcript.timings[index] ?? []);
    const questions = transcriptDisplays(a.review, source);
    const display = { text, phonetics: questions[question]?.phonetics, version: TRANSCRIPT_DISPLAY_VERSION };
    const score = draft.active.ai?.speaking;
    const marks = Object.fromEntries(Object.entries(draft.active.speaking ?? {}).filter(([key, value]) => score?.scores[key] !== value));
    const comments = Object.fromEntries(Object.entries(draft.active.sc ?? {}).filter(([key, value]) => score?.why[key] !== value));
    const note = draft.active.sNote === score?.summary ? "" : draft.active.sNote ?? "";
    const next = draft.edit({ speaking: marks, sc: comments, sNote: note, ai: { ...draft.active.ai, speaking: undefined } });
    const history: unknown[] = Array.isArray(draft.stored.speechTranscriptEvents) ? draft.stored.speechTranscriptEvents : [];
    const review = {
      ...next, speechTranscript: { source, texts, english: transcript.english, timings },
      speechDisplay: { source, questions: { ...questions, [question]: display } },
      speechTranscriptEvents: [...history, { source, question, before: expected, after: text, timings: transcript.timings[question], score,
        actor: me.id, at: new Date().toISOString() }],
    };
    const saved = await db.placementAttempt.updateMany({ where: { ...revision(a), state: { equals: json(a.state) } }, data: { review: json(review) } });
    if (!saved.count) return changed;
    revalidatePath(`/teacher/placement/${id}`);
    return { ok: true, text, display, marks, comments, note };
  });
}

/** The readable transcript is what the teacher reads and what a new speaking check marks. */
export async function editSpeechDisplay(id: string, source: string, question: number, phonetics?: string): Promise<R & { display?: TranscriptDisplay }> {
  return wrap(async () => {
    const { a, me } = await teacherAttempt(id);
    const st = stateOf(a.state);
    if (!source || source !== speechSource(st) || !Number.isInteger(question) || !st.speaking?.rec?.[String(question + 1)]) return changed;
    const transcript = speechTranscript(st, teacherReview(a));
    const raw = transcript.matched ? transcript.texts[question] : "";
    let formatted: TranscriptDisplay = {};
    let claim: SpeechRequest | null = null;
    try {
      if (phonetics === undefined) {
        if (!raw?.trim()) return { ok: false, error: "emptySpeech" };
        const cached = transcriptDisplays(a.review, source)[question];
        if (cached?.text && cached.version === TRANSCRIPT_DISPLAY_VERSION) return { ok: true, display: cached };
        claim = await reserveSpeakingRequest(a, source, "format");
        if (!claim) return { ok: false, error: "speechBusy" };
        const ctx = await aiCtx(me);
        const { a: fresh } = await teacherAttempt(id);
        const freshState = stateOf(fresh.state), freshText = speechTranscript(freshState, teacherReview(fresh));
        if (speakingRequest(fresh.review)?.token !== claim.token || freshText.source !== source || freshText.texts[question] !== raw) return changed;
        const flowed = flowTranscript(raw, transcript.timings[question] ?? []);
        const safe = scrub(flowed, [...(ctx.names ?? []), a.student?.name, a.student?.lastName, a.guestName]);
        try {
          formatted = { ...(await run("pltranscript", { text: safe }, ctx, { singleAttempt: true })), version: TRANSCRIPT_DISPLAY_VERSION };
        } catch (e) {
          if (!transcript.english.includes(question)) return { ok: false, error: aiCode(e) };
          formatted = { text: polishTranscript(safe), suggestions: [], version: TRANSCRIPT_DISPLAY_VERSION };
        }
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        const { a: latest } = await teacherAttempt(id);
        const now = stateOf(latest.state);
        if (speechSource(now) !== source || (claim && (speakingRequest(latest.review)?.token !== claim.token ||
            speechTranscript(now, teacherReview(latest)).texts[question] !== raw))) return changed;
        const questions = transcriptDisplays(latest.review, source);
        if (claim && questions[question]?.text) return { ok: true, display: questions[question] };
        const display = { ...questions[question], ...formatted, ...(phonetics === undefined ? {} : { phonetics: str(phonetics, 3000) }) };
        const review = { ...(claim ? withoutSpeakingRequest(latest.review) : latest.review as object),
          speechDisplay: { source, questions: { ...questions, [question]: display } } };
        if ((await db.placementAttempt.updateMany({
          where: { ...revision(latest), state: { equals: json(latest.state) } }, data: { review: json(review) },
        })).count) return { ok: true, display };
      }
      return changed;
    } finally { if (claim) await releaseSpeakingRequest(id, claim.token).catch(() => undefined); }
  });
}

/** Standalone teacher draft. The review does not change marks, approvals or learner reports. */
export async function analyzePlacementSpeech(id: string, source: string): Promise<R & { analysis?: SpeakingLanguageAnalysis }> {
  return wrap(async () => {
    const { a, me } = await teacherAttempt(id), state = stateOf(a.state);
    if (provider() === "mock" && process.env.PL_AI_MOCK !== "1") return { ok: false, error: "off" };
    const input = speakingLanguageSource(state, a.review);
    if (!input || input.source !== source) return changed;
    if (input.version.approvedCriteria.length) return changed;
    const ready = currentSpeakingLanguage(state, a.review);
    if (ready) return { ok: true, analysis: ready };
    const claim = await reserveSpeakingRequest(a, input.revision, "language");
    if (!claim) return { ok: false, error: "speechBusy" };
    const current = async () => {
      const { a } = await teacherAttempt(id);
      const version = speakingLanguageSource(stateOf(a.state), a.review);
      if (speakingRequest(a.review)?.token !== claim.token || version?.revision !== input.revision ||
          version.version.generation !== input.version.generation ||
          version.version.approvedCriteria.length) return null;
      return a;
    };
    try {
      const ctx = await aiCtx(me);
      ctx.names = [...(ctx.names ?? []), a.student?.name, a.student?.lastName, a.guestName];
      if (!await current()) return changed;
      const recognition = input.raw.texts.map((text, i) => recognitionEvidence(text, input.raw.timings[i] ?? []).filter(({ quote }) => {
        const transcript = input.answers[i]?.toLowerCase() ?? "", needle = quote.toLowerCase(), at = transcript.indexOf(needle);
        return at >= 0 && transcript.indexOf(needle, at + needle.length) < 0;
      }));
      const result = await run("plspeechlanguage", {
        instructions: input.instructions, questions: input.questions, answers: input.answers, recognition, lang: "ru",
      }, ctx, { singleAttempt: true });
      const analysis = { ...result, source, revision: input.revision, at: new Date().toISOString() };
      for (let attempt = 0; attempt < 3; attempt++) {
        const latest = await current();
        if (!latest) return changed;
        const saved = await db.placementAttempt.updateMany({
          where: { ...revision(latest), state: { equals: json(latest.state) } },
          data: { review: json({ ...withoutSpeakingRequest(latest.review), speakingLanguage: analysis }) },
        });
        if (saved.count) {
          revalidatePath(`/teacher/placement/${id}`);
          return { ok: true, analysis };
        }
      }
      return changed;
    } catch (e) {
      if (!(e instanceof SpeakingModelError)) return { ok: false, error: aiCode(e) };
      if (!await current()) return changed;
      const errors = {
        timeout: "speechLanguageTimeout",
        provider_http: "speechLanguageProvider",
        provider_response: "speechLanguageProvider",
        truncated: "speechLanguageTruncated",
        format: "speechLanguageFormat",
        coverage: "speechLanguageIncomplete",
      } as const;
      return { ok: false, error: errors[e.reason] };
    } finally { await releaseSpeakingRequest(id, claim.token).catch(() => undefined); }
  });
}

/** Оценка по действующей рубрике. Говорение использует готовый языковой разбор. */
export async function aiScore(id: string, kind: "writing" | "speaking", transcripts: string[] = [], rubric?: number, regrading = false, source?: string): Promise<R & { ai?: PlScore & { at?: string }; issues?: string[]; marks?: Record<string, number>; comments?: Record<string, string>; note?: string; teacherNote?: string }> {
  return wrap(async () => {
    const { me, a } = await teacherAttempt(id);
    // без настоящего ИИ оценка была бы по длине ответа, а расшифровка — шаблонной: честно говорим, что ИИ не подключён
    if (provider() === "mock" && process.env.PL_AI_MOCK !== "1") return { ok: false, error: "off" };
    const st = stateOf(a.state);
    const wsVersion = wsReviewVersion(st, (a.review ?? {}) as Record<string, unknown>, kind);
    if (wsVersion?.approvedCriteria.length) return changed;
    const it = kind === "writing" ? (st.writing ? (st.items[st.writing.id] as WriteItem) : null) : (st.speaking ? (st.items[st.speaking.id] as SpeakItem) : null);
    if (!it) return { ok: false, error: "task" };
    const level = it.level, below = PL_LEVELS[PL_LEVELS.indexOf(level as never) - 1] ?? "";
    const current = teacherReview(a), set = RUB_V2;
    if (regrading !== current.regrading || ((rubric !== undefined || regrading || current.active.legacyReview) && rubric !== 2)) return changed;
    const crit = set[kind].map((c) => ({ id: c.id, name: c.name_ru, en: c.en, level: c.levels?.[level] ?? "", below: below ? c.levels?.[below] ?? "" : "", ...(set.ver === 2 ? { bands: [5, 4, 3, 2, 1, 0].map((v) => `${v} — ${describe5(c, level, v)}`) } : {}) }));
    if (source !== undefined && kind === "speaking" && source !== speechSource(st)) return changed;
    let task: string, answers: string[], points: string[] = [];
    let language: SpeakingLanguageAnalysis | null = null;
    let claim: SpeechRequest | null = null;
    if (it.type === "writing") {
      task = `${it.prompt_en}${it.points?.length ? `\nIn your answer: ${it.points.join("; ")}.` : ""}\n(${it.min_words}–${it.max_words} words)`;
      answers = [st.writing?.text ?? ""];
      if (!answers[0].trim()) return { ok: false, error: "task" };
      points = it.points ?? [];
    } else {
      const qs = it.questions;
      points = qs.map(({ q }) => q);
      task = it.intro_en ?? it.intro_ru;
      if (!Array.isArray(transcripts) || transcripts.some((x) => typeof x !== "string" || x.length > 20000)) return changed;
      const prepared = speakingLanguageSource(st, a.review);
      language = currentSpeakingLanguage(st, a.review);
      if (!prepared || !language) return { ok: false, error: "speechLanguageRequired" };
      answers = prepared.answers;
      if (answers.some((text, index) => text !== (transcripts[index] ?? ""))) return changed;
      const previous = current.active.ai?.speaking;
      if (previous?.languageRevision === language.revision) return {
        ok: true, ai: previous, marks: current.active.speaking ?? {}, comments: current.active.sc ?? {},
        note: teacherPlacementNote(current.active.sNote, previous), teacherNote: current.stored.speakingTeacherNotes?.[it.id]?.text,
      };
      claim = await reserveSpeakingRequest(a, language.revision, "rubric");
      if (!claim) return { ok: false, error: "speechBusy" };
    }
    try {
      const ctx = await aiCtx(me);
      ctx.names = [...(ctx.names ?? []), a.student?.name, a.student?.lastName, a.guestName];
      const request = { lang: "ru" as const, level, below, teen: st.track === "teen", task, answers, criteria: crit, max: set.max };
      const pilotMode = kind === "writing" ? writingPilotMode(me.id, request.teen) : "legacy";
      if (pilotMode === "manual") return { ok: false, error: "writingPilotManual" };
      if (pilotMode === "pilot" && provider() === "mock") return { ok: false, error: "off" };
      const pilotModels: string[] = [];
      let pilotResult: Awaited<ReturnType<typeof evaluateWritingPilot>> | undefined;
      let feedback: ReturnType<typeof formatProductionFeedback> | null = null;
      let verification: ReturnType<typeof compareProductionReview> | undefined;
      let initial: ProductionDraft | undefined;
      let checked: ProductionDraft | undefined;
      if (kind === "speaking" && language && claim) {
        const { a: fresh } = await teacherAttempt(id);
        const prepared = speakingLanguageSource(stateOf(fresh.state), fresh.review);
        if (speakingRequest(fresh.review)?.token !== claim.token || prepared?.revision !== language.revision ||
            prepared.version.generation !== wsVersion?.generation ||
            prepared.version.approvedCriteria.length || teacherReview(fresh).regrading !== regrading) return changed;
        const evidence = rubricSpeakingEvidence(answers, language.edits);
        const clear = evidence.readable.map((text) => /[\p{L}\p{N}]/u.test(text.replace(/\[unclear\]/gu, "")) ? text : "");
        if (!clear.some(Boolean)) return { ok: false, error: "emptySpeech" };
        const input = { ...request, kind, points, answers: clear, languageEvidence: evidence.examples, excludedEvidence: evidence.excluded };
        checked = await run("plspeaking", input, ctx, { singleAttempt: true });
        feedback = formatProductionFeedback(input, checked, {
          edits: language.edits.filter((edit) => edit.decision === "dismissed" || edit.kind === "uncertain" || evidence.verified.includes(edit) ||
            edit.kind === "context" || edit.kind === "suggestion"),
          unplaced: language.unplaced,
        });
        feedback.score.languageRevision = language.revision;
      } else if (provider() !== "mock") {
        if (kind === "writing") {
          const input = { ...request, kind, points, diagnosisVersion: 2 as const, genre: it.type === "writing" ? it.topic_en : undefined };
          if (pilotMode === "pilot") {
            const options = { singleAttempt: true, onResponse: (model: string) => pilotModels.push(model) };
            pilotResult = await evaluateWritingPilot(input, it.id, (pilot, first) => first
              ? run("plwritingreview", { ...input, pilot, draft: first }, ctx, options)
              : run("plwriting", { ...input, pilot }, ctx, options));
            initial = pilotResult.initial;
            checked = pilotResult.checked;
          } else {
            // Второй полный проход часто бракуется из‑за пустого примера и тогда учителю остаётся слабый черновик.
            // Один ответ модели дальше проходит через правила уровня: потолок балла, пример и пояснение перед цитатой.
            initial = await run("plwriting", input, ctx);
            checked = initial;
          }
          verification = compareProductionReview(input, initial, checked);
          feedback = formatProductionFeedback(input, checked);
        }
      }
      const ai = feedback?.score ?? await run("plscore", { ...request, kind }, ctx);
      const { a: latest } = await teacherAttempt(id);
      const draft = teacherReview(latest);
      const now = stateOf(latest.state);
      const nextVersion = wsReviewVersion(now, (latest.review ?? {}) as Record<string, unknown>, kind);
      if (nextVersion?.approvedCriteria.length || nextVersion?.generation !== wsVersion?.generation || draft.regrading !== regrading || now[kind]?.id !== it.id ||
          (kind === "speaking" ? !claim || speakingRequest(latest.review)?.token !== claim.token ||
            currentSpeakingLanguage(now, latest.review)?.revision !== language?.revision
          : now.writing?.text !== st.writing?.text)) return changed;
      const noteKey = kind === "speaking" ? "sc" : "wc";
      if (JSON.stringify(current.active[kind]) !== JSON.stringify(draft.active[kind]) ||
          JSON.stringify(current.active.ai?.[kind]) !== JSON.stringify(draft.active.ai?.[kind])) return changed;
      const history: unknown[] = Array.isArray(draft.stored.placementDiagnosticHistory) ? draft.stored.placementDiagnosticHistory : [];
      const evidenceAudit = pilotResult ? {
        method: WRITING_PILOT_VERSION, models: pilotModels, taskVersion: wsVersion?.fingerprint,
        independent: pilotResult.independent, disputes: pilotResult.disputes, problems: pilotResult.problems,
      } : undefined;
      if (pilotResult?.problems.length) {
        const review = { ...draft.stored, placementDiagnosticHistory: [...history, {
          kind, taskId: it.id, at: new Date().toISOString(), protocol: 3, initial, checked, evidenceAudit,
        }] };
        const saved = await db.placementAttempt.updateMany({ where: revision(latest), data: { review: json(review) } });
        return saved.count ? { ok: false, error: "writingEvidenceIncomplete", issues: pilotResult.problems } : changed;
      }
      const { marks, comments } = applyScore(kind, level, ai, draft.active[kind], draft.active[noteKey], draft.active.ai?.[kind]);
      if (kind === "speaking" && feedback && marks.pronunciation === undefined && !comments.pronunciation) {
        comments.pronunciation = "Произношение можно оценить после прослушивания записи.";
      }
      const overviewKey = kind === "speaking" ? "sNote" : "wNote";
      const previousAi = draft.active.ai?.[kind];
      const previousSummary = teacherPlacementNote(draft.active[overviewKey], previousAi);
      const note = feedback && (!previousSummary || previousSummary === previousAi?.summary) ? ai.summary : previousSummary;
      const privateKey = kind === "writing" ? "writingTeacherNotes" : "speakingTeacherNotes";
      const privateNote = draft.stored[privateKey]?.[it.id];
      const teacherNote = feedback ? (!privateNote || privateNote.text === privateNote.generated ? feedback.teacherNote : privateNote.text) : undefined;
      const at = new Date().toISOString();
      const assessment = draft.edit({ [kind]: marks, [noteKey]: comments, [overviewKey]: note, ai: { ...draft.active.ai, [kind]: {
        ...ai, level, at, ...(verification ? { verification } : {}), ...(kind === "speaking" ? { transcripts: answers, source: speechSource(st) } : {}),
      } } });
      const diagnosis = kind === "speaking" && language
        ? { kind, taskId: it.id, at, protocol: 4, languageRevision: language.revision, checked }
        : { kind, taskId: it.id, at, protocol: pilotResult ? 3 : 2, initial, checked, verification, evidenceAudit };
      const withFeedback = feedback && teacherNote !== undefined ? {
        ...assessment, placementDiagnosticHistory: [...history, diagnosis],
        [privateKey]: {
          ...draft.stored[privateKey], [it.id]: { text: teacherNote, generated: feedback.teacherNote },
        },
      } : assessment;
      const review = claim ? withoutSpeakingRequest(withFeedback) : withFeedback;
      const saved = await db.placementAttempt.updateMany({ where: { ...revision(latest), state: { equals: json(latest.state) } }, data: { review: json(review) } });
      if (!saved.count) return changed;
      revalidatePath(`/teacher/placement/${id}`);
      return { ok: true, ai: { ...ai, at, ...(verification ? { verification } : {}) }, marks, comments, note, teacherNote };
    } catch (e) {
      return { ok: false, error: aiCode(e) };
    } finally { if (claim) await releaseSpeakingRequest(id, claim.token).catch(() => undefined); }
  });
}
