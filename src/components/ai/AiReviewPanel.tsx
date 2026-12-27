"use client";
// Проверка работы ИИ у учителя: текст ученика с подсветкой, исправленная версия, список правок и комментарий — всё редактируется.
// Режим сравнения: одна работа — две модели рядом, учитель берёт вариант. Ученик видит итог только после «ОК, показать ученику».
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../Icon";
import { useT } from "@/lib/i18n/client";
import { aiReviewAnalyze, aiReviewChoose, aiReviewLoad, aiReviewRun, aiReviewSave, aiReviewRefresh, aiReviewTranscribe, type ReviewDTO } from "@/lib/ai/review";
import { correctedReviewText, CATEGORIES, EXAMS, SEVERITIES, type CheckResult, type Edit, type Exam } from "@/lib/ai/check-core";
import { RawSpeakingTranscript, SpeakingFeedback, speakingReviewAnnotations } from "./SpeakingFeedback";
import { audioLanguageMarks } from "@/lib/speaking4-review";
import { Speaking4Condition } from "./Speaking4Condition";
import { needsSpeechFormatting } from "@/lib/ai/homework-transcript";
import { SpeakingAnnotationEditor } from "./SpeakingAnnotationEditor";

type TT = ReturnType<typeof useT>["t"];
export type AiPick = { id: string; final: CheckResult; pending?: boolean } | { pending: true; id?: never; final?: never } | null;
export type PreparedSpeech = { recording: string; transcript: string; readable: string };
export type SpeechPreparation = { recording: string; readable: boolean; onPrepared: (rec: PreparedSpeech) => void };

// ───────── Текст с подсветкой ─────────

/** Куски текста: обычные и правки (по позициям). */
function segments(text: string, edits: Edit[]) {
  const out: { s: number; e: number; edit?: Edit; n?: number }[] = [];
  let last = 0;
  [...edits].sort((a, b) => a.start - b.start).forEach((ed, i) => {
    if (ed.start > last) out.push({ s: last, e: ed.start });
    out.push({ s: ed.start, e: ed.end, edit: ed, n: i + 1 });
    last = ed.end;
  });
  if (last < text.length) out.push({ s: last, e: text.length });
  return out;
}

export function MarkedText({ text, edits, sel, onPick, onSelect }: { text: string; edits: Edit[]; sel?: number | null; onPick?: (id: number) => void; onSelect?: (a: number, b: number, x: number, y: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const up = () => {
    if (!onSelect) return;
    const s = window.getSelection();
    if (!s || s.isCollapsed || !ref.current) return;
    const off = (node: Node | null, o: number) => {
      const el = (node?.nodeType === 3 ? node.parentElement : (node as Element | null))?.closest("[data-o]") as HTMLElement | null;
      return el && ref.current!.contains(el) ? Number(el.dataset.o) + (node?.nodeType === 3 ? o : 0) : -1;
    };
    let a = off(s.anchorNode, s.anchorOffset), b = off(s.focusNode, s.focusOffset);
    if (a < 0 || b < 0) return;
    if (a > b) [a, b] = [b, a];
    // без пробелов по краям
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (b <= a) return;
    const r = s.getRangeAt(0).getBoundingClientRect(), box = ref.current.getBoundingClientRect();
    onSelect(a, b, r.left - box.left + r.width / 2, r.bottom - box.top);
  };
  return (
    <div ref={ref} className="aitext" onMouseUp={up}>
      {segments(text, edits).map((g) => g.edit ? (
        <mark key={g.s} data-o={g.s} className={`aim ${g.edit.type} sev-${g.edit.severity} ${g.edit.by === "teacher" ? "byt" : ""} ${sel === g.edit.id ? "on" : ""}`} title={g.edit.explanation} onClick={() => onPick?.(g.edit!.id)}>
          {text.slice(g.s, g.e)}<sup>{g.n}</sup>
        </mark>
      ) : <span key={g.s} data-o={g.s}>{text.slice(g.s, g.e)}</span>)}
    </div>
  );
}

export function CorrectedText({ text, edits }: { text: string; edits: Edit[] }) {
  return (
    <div className="aitext">
      {segments(text, edits).map((g) => g.edit ? (g.edit.corrected ? <b key={g.s} className={`aiins ${g.edit.type}`} title={`${g.edit.original} → ${g.edit.corrected}`}>{g.edit.corrected}</b> : <del key={g.s} className="aidel">{text.slice(g.s, g.e)}</del>) : <span key={g.s}>{text.slice(g.s, g.e)}</span>)}
    </div>
  );
}

const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);

// ───────── Только просмотр (сравнение, ученик) ─────────

function ReadOnly({ text, r, speaking, t }: { text: string; r: CheckResult; speaking: boolean; t: TT }) {
  return (
    <>
      {speaking ? <SpeakingFeedback text={text} annotations={speakingReviewAnnotations(r.edits, r.speech?.uncertain)} /> : <>
        <MarkedText text={text} edits={r.edits} />
        <ol className="airows ro">
          {r.edits.map((e) => <li key={e.id} className={e.type}><span><del>{e.original}</del> → <b>{e.corrected || "—"}</b></span><span className="small muted">{t(`air.cat.${e.category}`)} · {e.explanation}</span></li>)}
        </ol>
      </>}
      {r.summary.comment_to_student && <div className="aicomment">{r.summary.comment_to_student}</div>}
    </>
  );
}

// ───────── Панель учителя ─────────

export function AiReviewPanel({ lessonId, taskId, answered, speaking = false, speechPreparation, speechTranscript, onPick }: {
  lessonId: string; taskId: string; answered: boolean; speaking?: boolean; speechPreparation?: SpeechPreparation; speechTranscript?: { text: string; raw: string }; onPick: (p: AiPick) => void;
}) {
  const { t, lang } = useT();
  const ru = lang === "ru";
  const [loaded,setLoaded] = useState(false);
  const [reviews, setReviews] = useState<ReviewDTO[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [work, setWork] = useState<CheckResult | null>(null);
  const [speaking4, setSpeaking4] = useState(false);
  const [exam, setExam] = useState<Exam>("none");
  const [crit, setCrit] = useState({ oge: false, ege: false });
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<"transcribe" | "check" | "compare" | "analyze" | "remark" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [pick, setPickSel] = useState<{ a: number; b: number; x: number; y: number } | null>(null);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved">("idle");
  const [comparing, setComparing] = useState(false);
  const cur = reviews.find((r) => r.id === active) ?? null;
  const mounted = useRef(false);

  const adopt = useCallback((list: ReviewDTO[], compare = false) => {
    setReviews(list);
    const a = list.find((r) => r.chosen) ?? list[0];
    setActive(a?.id ?? null);
    if (a?.draft.speech?.speaking4) setSpeaking4(true);
    setWork(a ? a.final ?? a.draft : null);
    setComparing(compare && list.length > 1);
    setSel(null);
  }, []);

  useEffect(() => {
    let active = true;
    mounted.current = true;
    aiReviewLoad(lessonId, taskId).then((r) => {
      if (!active) return;
      if (!r.ok) { setErr(r.error); return; }
      setLoaded(true); setExam(r.exam); setCrit(r.criteria); setModels(r.models);
      adopt(r.reviews, r.reviews.length > 1 && r.reviews.every((x) => x.status === "draft" && !x.final));
    }).catch(() => { if (active) setErr("Не удалось открыть проверку. Обновите страницу."); });
    return () => { active = false; mounted.current = false; };
  }, [lessonId, taskId, adopt]);

  // наверх (ReviewBox): что уйдёт ученику по «ОК»
  const confirmed = !!work?.speech?.confirmed || (cur?.status === "approved" && !work?.speech?.prepared);
  useEffect(() => {
    if (speaking && (!loaded || busy || comparing)) { onPick({ pending: true }); return; }
    onPick(cur && work && !comparing ? { id: cur.id, final: work, pending: speaking && !confirmed } : null);
  }, [cur, work, comparing, busy, speaking, confirmed, loaded, onPick]);

  // правки учителя сохраняются сами
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveQueue = useRef(Promise.resolve(true));
  const saveDraft = (id: string, value: CheckResult) => {
    const saved = saveQueue.current.then(() => aiReviewSave(id, value)).then((r) => r.ok, () => false);
    saveQueue.current = saved;
    return saved;
  };
  const change = (w: CheckResult) => {
    const next = { ...w, corrected_text: cur ? correctedReviewText(cur.text, w.edits, speaking) : w.corrected_text };
    setWork(next); setSaved("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      if (cur) void saveDraft(cur.id, next).then((ok) => setSaved(ok ? "saved" : "idle"));
    }, 1200);
  };

  const flush = async () => {
    if (timer.current && cur && work) {
      clearTimeout(timer.current); timer.current = null;
      return saveDraft(cur.id,work);
    }
    return saveQueue.current;
  };

  const refresh = async (action: "recognize" | "classic" | "format" | "replace", edit?: Pick<Edit,"original"|"start">, replacement = "") => {
    if (!speechPreparation || !speechTranscript || busy || !loaded) return;
    if ((action === "recognize" || action === "classic") && !window.confirm(ru
      ? "Заново распознать сохранённую запись? Это отдельный платный запрос SpeechKit. Ученик увидит изменения только после отправки."
      : "Transcribe this recording again? This is a separate paid SpeechKit request. Changes stay private until you share them.")) return;
    setBusy("transcribe"); setErr(null);
    const base = {id:cur?.id ?? null, source:speechTranscript.raw, edits:work?.edits ?? [], confirmed:work?.speech?.confirmed};
    const request = action === "replace" ? {...base,action,start:edit!.start,original:edit!.original,replacement} : {...base,action};
    const r = await flush() && await aiReviewRefresh(lessonId,taskId,speechPreparation.recording,request)
      .catch(()=>null);
    if (!mounted.current) return;
    setBusy(null);
    if (!r || !r.ok) { setErr(r ? r.error : t("air.speechRemarkSaveFailed")); return; }
    adopt([r.review]); setSaved("saved");
  };
  const run = async (compare: boolean) => {
    setBusy(compare ? "compare" : "check"); setErr(null);
    if (speaking && !await flush()) { setBusy(null); setErr(t("air.speechRemarkSaveFailed")); return; }
    const r = await aiReviewRun(lessonId, taskId, { exam: speaking ? "none" : exam, compare, speaking4: speaking && speaking4 }).catch(() => ({ ok: false as const, error: t("ai.err.fail") }));
    setBusy(null);
    if (!r.ok) { setErr(r.error); return; }
    adopt(r.reviews, compare);
  };

  const prepareSpeech = async () => {
    if (!speechPreparation || busy) return;
    setBusy("transcribe"); setErr(null);
    const r = await aiReviewTranscribe(lessonId, taskId, speechPreparation.recording)
      .catch(() => ({ ok: false as const, error: t("ai.err.fail") }));
    setBusy(null);
    if (!r.ok) { setErr(r.error); return; }
    speechPreparation.onPrepared(r.rec);
  };

  const analyzeSpeech = async () => {
    if (!cur || !work || busy) return;
    setBusy("analyze"); setErr(null);
    const hasPendingEdits = timer.current !== null;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const ok = await (hasPendingEdits ? saveDraft(cur.id, work) : saveQueue.current);
    if (!mounted.current) return;
    if (!ok) {
      setBusy(null); setSaved("idle"); setErr(t("ai.err.fail"));
      return;
    }
    const r = await aiReviewAnalyze(cur.id).catch(() => ({ ok: false as const, error: t("ai.err.fail") }));
    if (!mounted.current) return;
    setBusy(null);
    if (!r.ok) { setSaved("saved"); setErr(r.error); return; }
    setWork(r.final);
    setSaved("saved");
  };

  const choose = async (id: string) => {
    await aiReviewChoose(id).catch(() => null);
    const r = reviews.find((x) => x.id === id)!;
    setReviews(reviews.map((x) => ({ ...x, chosen: x.id === id })));
    setActive(id); setWork(r.final ?? r.draft); setComparing(false);
  };

  const setEdit = (id: number, patch: Partial<Edit>) => work && change({ ...work, edits: work.edits.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
  const delEdit = (id: number) => work && change({ ...work, edits: work.edits.filter((e) => e.id !== id) });
  const addEdit = () => {
    if (!work || !cur || !pick) return;
    if (work.edits.some((e) => pick.a < e.end && pick.b > e.start)) {
      setErr(t("air.overlap")); setPickSel(null); return;
    }
    const id = Math.max(0, ...work.edits.map((e) => e.id)) + 1;
    const original = cur.text.slice(pick.a, pick.b);
    const ne: Edit = { id, type: "error", original, start: pick.a, end: pick.b, corrected: original, category: "grammar", severity: "medium", explanation: "", by: "teacher" };
    change({ ...work, edits: [...work.edits, ne].sort((a, b) => a.start - b.start) });
    setSel(id); setPickSel(null); window.getSelection()?.removeAllRanges();
    setTimeout(() => document.getElementById(`aie-${taskId}-${id}`)?.focus(), 50);
  };
  const sm = work?.summary;
  const setSum = (k: keyof CheckResult["summary"], v: string | string[]) => work && change({ ...work, summary: { ...work.summary, [k]: v } });
  const summaryLines = (value: string) => speaking ? value.split("\n") : lines(value);
  const order = useMemo(() => (work ? [...work.edits].sort((a, b) => a.start - b.start) : []), [work]);
  const saveSpeechRemarks = async (edits: Edit[], confirm = false, clearUnplaced = false) => {
    if (!cur || !work || busy) return false;
    setBusy("remark"); setErr(null);
    const hasPendingSummary = timer.current !== null;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const ready = await (hasPendingSummary && cur.status === "draft" ? saveDraft(cur.id, work) : saveQueue.current);
    const result = ready || cur.status === "approved"
      ? await aiReviewSave(cur.id, { ...work, edits }, work.edits, {confirm, wasConfirmed:!!work.speech?.confirmed,clearUnplaced}).catch(() => null)
      : null;
    if (!mounted.current) return false;
    setBusy(null);
    if (!result?.ok) { setSaved("idle"); setErr(t("air.speechRemarkSaveFailed")); return false; }
    if (result.reopened) {
      setReviews([result.reopened]);
      setActive(result.reopened.id);
    }
    if (clearUnplaced) setReviews(list=>list.map(r=>r.id===(result.reopened?.id ?? cur.id)?{...r,unplaced:[]}:r));
    setWork(result.final); setSaved("saved");
    return true;
  };

  return (
    <div className={speaking ? "aireview speech-review" : "aireview"}>
      <div className="aireview-bar">
        <span className="tk-aiico"><Icon name="spark" size="sm" /></span>
        <b className="grow">{t("air.title")}</b>
        {speaking && <button type="button" className={`btn ${speaking4 ? "tinted" : "secondary"} sm`} disabled={!!busy}
          aria-pressed={speaking4} onClick={() => setSpeaking4(!speaking4)}>ЕГЭ · Speaking №4</button>}
        {speechPreparation && !speechPreparation.readable && <button type="button" className="btn secondary sm" disabled={!!busy || !loaded} onClick={prepareSpeech}>
          <Icon name="sound" size="sm" />{t(busy === "transcribe" ? "air.speechTranscribing" : "air.speechTranscribe")}
        </button>}
        {!speaking && <><label className="small muted" htmlFor={`exam-${taskId}`}>{t("air.exam")}</label>
        <select id={`exam-${taskId}`} className="select sm" value={exam} onChange={(e) => setExam(e.target.value as Exam)}>
          {EXAMS.map((x) => <option key={x} value={x}>{t(`air.exam.${x}`)}{(x === "oge" && !crit.oge) || (x === "ege" && !crit.ege) ? ` — ${t("air.noCrit")}` : ""}</option>)}
        </select></>}
        <button type="button" className="btn tinted sm" disabled={!!busy || !answered || (speaking && !loaded)} onClick={() => run(false)}><Icon name="spark" size="sm" />{busy === "check" ? t("air.checking") : speaking ? (ru ? "Проверить ошибки с ИИ" : "Check language with AI") : reviews.length ? t("ai.recheck") : t("ai.check")}</button>
        {!speaking && models.length > 1 && <button type="button" className="btn secondary sm" disabled={!!busy || !answered} onClick={() => run(true)} title={models.join(" + ")}>{busy === "compare" ? t("air.checking") : t("air.compare")}</button>}
      </div>
      {speaking && speechPreparation && speechTranscript && <div className="speech-refresh">
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn secondary sm" disabled={!!busy || !loaded} onClick={()=>void refresh("recognize")}>
            <Icon name="sound" size="sm"/>{ru ? "Расшифровать заново" : "Transcribe again"}
          </button>
          <button type="button" className="btn tinted sm" disabled={!!busy || !loaded} onClick={()=>void refresh("format")}>
            {ru ? "Улучшить разбивку на предложения" : "Improve sentence breaks"}
          </button>
        </div>
        <details className="small muted"><summary>{ru ? "Другой способ распознавания" : "Alternative transcription"}</summary>
          <button type="button" className="btn secondary sm" disabled={!!busy || !loaded} onClick={()=>void refresh("classic")}>
            {ru ? "Распознать по частям без таймингов" : "Transcribe in chunks without timestamps"}
          </button>
        </details>
        {busy==="transcribe" && <span role="status">{t("air.speechTranscribing")}</span>}
        {needsSpeechFormatting(cur?.text ?? speechTranscript.text) && <div className="small" role="alert">
          {ru ? "Есть длинный фрагмент без границ предложений. Проверьте разбивку перед поиском ошибок." : "A long passage has no sentence breaks. Check the formatting first."}
        </div>}
      </div>}
      {!!cur?.unplaced?.length && work && <div className="alert">
        {ru ? "Сверьте с записью. Эти пометки не удалось точно привязать, выделите нужные слова заново." : "Check these unmatched notes and select the intended words again."}
        {cur.unplaced.map((e,i)=><p key={i}>{e.original} → {e.corrected} {e.explanation}</p>)}
        <button className="btn secondary sm" type="button" disabled={!!busy} onClick={()=>void saveSpeechRemarks(work.edits,false,true)}>{ru ? "Сверено" : "Reviewed"}</button>
      </div>}
      {speaking && !comparing && (cur && work
        ? <SpeakingAnnotationEditor key={cur.id} text={cur.text} raw={cur.rawText} work={work}
          pending={!!busy} save={saveSpeechRemarks} recording={speechPreparation?.recording} times={cur.times}
          replace={speechPreparation ? (edit,value)=>void refresh("replace",edit,value) : undefined} />
        : speechTranscript?.text && <div className="speech-feedback">
          <div className="tpassage plpassage">{speechTranscript.text}</div>
          {speechTranscript.raw !== speechTranscript.text && <RawSpeakingTranscript text={speechTranscript.raw} />}
        </div>)}
      {speaking && work?.speech?.prepared && <p className="small muted">{ru ? "Черновик расшифровки. Сверьте текст и нажмите «Проверить ошибки с ИИ»." : "Draft transcript. Check the text, then run the language check."}</p>}
      {speaking && cur && work && !work.speech?.prepared && <div className="speech-confirm">
        <button className="btn primary" type="button" disabled={!!busy || confirmed || !!cur.unplaced?.length}
          onClick={()=>void saveSpeechRemarks(work.edits,true)}>
          {confirmed ? (ru ? "✓ Исправления утверждены" : "✓ Corrections confirmed") : (ru ? "Утвердить исправления" : "Confirm corrections")}
        </button>
        {!confirmed && <span className="small muted">{ru ? "Оставшиеся правки будут приняты. Серые пометки не считаются ошибками." : "Remaining corrections will be accepted. Gray notes do not count as errors."}</span>}
      </div>}
      {(busy === "check" || busy === "compare") && <p className="small muted m-0 mt-2">{t("air.wait")}</p>}
      {busy === "analyze" && <p role="status" className="small muted m-0 mt-2">{t("air.speechAnalyzing")}</p>}
      {!answered && speechPreparation && !busy && !err && <p className="small muted m-0 mt-2">{t("air.speechTranscribeFirst")}</p>}
      {err && <div className="alert mt-2" role="alert">{err}</div>}
      {!speaking && ((exam === "oge" && !crit.oge) || (exam === "ege" && !crit.ege)) && <p className="small muted m-0 mt-2">{t("air.critHint")} <a className="alink" href="/teacher/profile#exam-criteria">{t("air.critGo")}</a></p>}

      {/* сравнение: две модели рядом */}
      {comparing && (
        <div className="aicompare mt-3">
          {reviews.map((r) => (
            <div key={r.id} className="aicol">
              <div className="aicol-h"><b>{r.label}</b><span className="small muted">{t("air.stat", { n: r.draft.edits.length, s: Math.round(r.meta.ms / 1000) })}</span></div>
              <ReadOnly text={r.text} r={r.draft} speaking={speaking} t={t} />
              <button type="button" className="btn primary sm mt-3" onClick={() => choose(r.id)}>{t("air.take")}</button>
            </div>
          ))}
        </div>
      )}

      {speaking && cur?.status === "approved" && work && <button type="button" className="btn secondary sm"
        disabled={!!busy} onClick={()=>void saveSpeechRemarks(work.edits)}>
        {ru ? "Редактировать отзыв в новом черновике" : "Edit feedback in a new draft"}
      </button>}
      {cur && work && !comparing && sm && (
        <fieldset className="speech-review-fields" disabled={speaking && (cur.status === "approved" || !!busy || !!work.speech?.prepared)}>
          <div className="aimeta small muted">
            <span className="pill violet">{cur.label}</span>
            {cur.meta.selfCheck && <span>✓ {t("air.selfCheck")}</span>}
            {cur.meta.dropped > 0 && <span>{t("air.dropped", { n: cur.meta.dropped })}</span>}
            {cur.meta.fallbackFrom && <span className="text-warn">{t("air.fallback")}</span>}
            {reviews.length > 1 && <button type="button" className="alink" onClick={() => setComparing(true)}>{t("air.backCompare")}</button>}
            <span className="grow" />
            <span>{saved === "saving" ? t("air.saving") : saved === "saved" ? t("air.saved") : cur.status === "approved" ? t("air.approved") : ""}</span>
          </div>
          {!speaking && <div className="aicols">
            <div className="aicol rel">
              <div className="aicol-h"><b>{t("air.student")}</b><span className="small muted">{t("air.selectHint")}</span></div>
              <MarkedText text={cur.text} edits={work.edits} sel={sel} onPick={(id) => { setSel(id); document.getElementById(`aie-${taskId}-${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }} onSelect={(a, b, x, y) => setPickSel({ a, b, x, y })} />
              {pick && <button type="button" className="btn primary sm aiaddbtn" style={{ left: pick.x, top: pick.y + 34 }}
                onMouseDown={(e) => e.preventDefault()} onClick={addEdit}>+ {t("air.addEdit")}</button>}
            </div>
            <div className="aicol">
              <div className="aicol-h"><b>{t("air.corrected")}</b></div>
              <CorrectedText text={cur.text} edits={work.edits} />
            </div>
          </div>}

          {!speaking && <><h4 className="mb-2 mt-4">{t("air.edits", { n: order.length })}</h4>
          {order.length === 0 && <p className="small muted m-0">{t("air.noEdits")}</p>}
          <ol className="airows">
            {order.map((e, i) => (
              <li key={e.id} className={`${e.type} ${sel === e.id ? "on" : ""}`} onClickCapture={() => sel !== e.id && setSel(e.id)}>
                <span className="ainum">{i + 1}</span>
                <div className="grow min-w-0">
                  <div className="airow-top">
                    <del>{e.original}</del><span className="muted">→</span>
                    <input id={`aie-${taskId}-${e.id}`} className="input sm grow" value={e.corrected} onChange={(x) => setEdit(e.id, { corrected: x.target.value })} aria-label={t("air.correctedOne")} />
                  </div>
                  <div className="airow-meta">
                    <div className="seg xs"><button type="button" aria-pressed={e.type === "error"} onClick={() => setEdit(e.id, { type: "error" })}>{t("air.error")}</button><button type="button" aria-pressed={e.type === "improvement"} onClick={() => setEdit(e.id, { type: "improvement" })}>{t("air.improvement")}</button></div>
                    <select className="select xs" value={e.category} onChange={(x) => setEdit(e.id, { category: x.target.value as Edit["category"] })} aria-label={t("air.category")}>{CATEGORIES.map((c) => <option key={c} value={c}>{t(`air.cat.${c}`)}</option>)}</select>
                    <select className="select xs" value={e.severity} onChange={(x) => setEdit(e.id, { severity: x.target.value as Edit["severity"] })} aria-label={t("air.severity")}>{SEVERITIES.map((c) => <option key={c} value={c}>{t(`air.sev.${c}`)}</option>)}</select>
                    {e.by === "teacher" && <span className="pill blue">{t("air.mine")}</span>}
                  </div>
                  <textarea className="textarea sm" rows={1} value={e.explanation} placeholder={t("air.explPh")} onChange={(x) => setEdit(e.id, { explanation: x.target.value })} aria-label={t("air.expl")} />
                </div>
                <button type="button" className="iconbtn" aria-label={t("common.delete")} title={t("common.delete")} onClick={() => delEdit(e.id)}><Icon name="close" size="sm" /></button>
              </li>
            ))}
          </ol></>}

          <div className="aisum">
            {speaking && cur.status === "draft" && work.speech?.mode === "grammar" && <button type="button" className="btn tinted sm self-start" disabled={!!busy || !confirmed} onClick={analyzeSpeech}>
              <Icon name="spark" size="sm" />{t("air.speechAnalyze")}
            </button>}
            <div className="field"><label htmlFor={`cs-${taskId}`}>{t("air.comment")}</label><textarea id={`cs-${taskId}`} className="textarea" rows={speaking ? 2 : 3} maxLength={speaking ? 2000 : undefined} value={sm.comment_to_student} onChange={(e) => setSum("comment_to_student", e.target.value)} /></div>
            <div className="aisum-grid">
              <div className="field"><label htmlFor={`st-${taskId}`}>{t("air.strengths")}</label><textarea id={`st-${taskId}`} className="textarea sm" rows={3} value={sm.strengths.join("\n")} onChange={(e) => setSum("strengths", summaryLines(e.target.value))} /></div>
              <div className="field"><label htmlFor={`mi-${taskId}`}>{t(speaking ? "air.speechIssues" : "air.issues")}</label><textarea id={`mi-${taskId}`} className="textarea sm" rows={3} value={sm.main_issues.join("\n")} onChange={(e) => setSum("main_issues", summaryLines(e.target.value))} /></div>
              <div className="field"><label htmlFor={`ns-${taskId}`}>{t(speaking ? "air.speechNext" : "air.next")}</label><textarea id={`ns-${taskId}`} className="textarea sm" rows={3} value={sm.next_steps.join("\n")} onChange={(e) => setSum("next_steps", summaryLines(e.target.value))} /></div>
            </div>
            {!speaking && <div className="aisum-grid two">
              <div className="field"><label htmlFor={`ta-${taskId}`}>{t("air.task")}</label><input id={`ta-${taskId}`} className="input" value={sm.task_achievement} onChange={(e) => setSum("task_achievement", e.target.value)} /></div>
              <div className="field"><label htmlFor={`el-${taskId}`}>{t("air.level")}</label><input id={`el-${taskId}`} className="input" value={sm.estimated_level} onChange={(e) => setSum("estimated_level", e.target.value)} /></div>
            </div>}
            {!speaking && work.scores && (
              <div className="aiscores">
                <b className="small">{t("air.scores")} · {t(`air.exam.${((EXAMS as readonly string[]).includes(work.scores.exam) ? work.scores.exam : cur.exam) as Exam}`)}</b>
                {work.scores.criteria.map((c, i) => (
                  <div key={i} className="aiscore">
                    <span className="grow small">{c.name}</span>
                    <input className="input xs" value={c.score} onChange={(e) => change({ ...work, scores: { ...work.scores!, criteria: work.scores!.criteria.map((x, j) => (j === i ? { ...x, score: e.target.value } : x)) } })} aria-label={c.name} />
                    <input className="input xs grow" value={c.justification} onChange={(e) => change({ ...work, scores: { ...work.scores!, criteria: work.scores!.criteria.map((x, j) => (j === i ? { ...x, justification: e.target.value } : x)) } })} aria-label={t("air.why")} />
                  </div>
                ))}
                {work.scores.overall != null && <div className="aiscore"><b className="grow small">{t("air.overall")}</b><input className="input xs" value={work.scores.overall ?? ""} onChange={(e) => change({ ...work, scores: { ...work.scores!, overall: e.target.value } })} aria-label={t("air.overall")} /></div>}
                {work.scores.note && <p className="small muted m-0 mt-1">{work.scores.note}</p>}
              </div>
            )}
          </div>
          <p className="small muted m-0 mt-2">{t("air.okHint")} <a className="alink" href="/teacher/ai-quality">{t("aq.title")} →</a></p>
        </fieldset>
      )}
      {speaking && speaking4 && <Speaking4Condition key={JSON.stringify([lessonId, taskId, speechPreparation?.recording])} recordingUrl={speechPreparation?.recording} lessonId={lessonId} taskId={taskId}
        mode={speechPreparation?.recording ? "audio" : "typed"} disabled={!!busy || saved==="saving"} language={cur && work && confirmed && !comparing ? {
          text:cur.text,reviewId:cur.id,marks:audioLanguageMarks(work),
        }:undefined}/>}
    </div>
  );
}

// ───────── Ученик (после «ОК») ─────────

export type StudentCheckData = CheckResult & { source?: string };

export function StudentCheck({ check, speaking = false }: { check: StudentCheckData; speaking?: boolean }) {
  const { t } = useT();
  const [view, setView] = useState<"mine" | "fixed">("mine");
  const text = check.source ?? "";
  const speechView = speaking || !!check.speech;
  if (speechView) {
    const comment = check.summary.comment_to_student?.trim();
    const sections = [
      { title: "air.strengthsS", items: check.summary.strengths },
      { title: "air.speechIssues", items: check.summary.main_issues },
      { title: "air.speechNext", items: check.summary.next_steps },
    ] as const;
    return <div className="aireview student">
      <div className="aireview-bar"><span className="tk-aiico"><Icon name="check" size="sm" /></span><h3 className="m-0">{t("air.speechStudentTitle")}</h3></div>
      {text && <div className="mt-2"><SpeakingFeedback text={text} annotations={speakingReviewAnnotations(check.edits, check.speech?.uncertain)} /></div>}
      {comment && <div className="aicomment mt-3">{comment}</div>}
      {sections.map(({ title, items }) => {
        const displayed = items?.filter((item) => item.trim()) ?? [];
        return displayed.length > 0 && <div className="mt-3" key={title}>
          <b className="small">{t(title)}</b>
          <ul className="m-0 mt-1 pl-5 small">{displayed.map((item, index) => <li key={index}>{item}</li>)}</ul>
        </div>;
      })}
    </div>;
  }
  const order = [...check.edits].sort((a, b) => a.start - b.start);
  return (
    <div className="aireview student">
      <div className="aireview-bar"><span className="tk-aiico"><Icon name="check" size="sm" /></span><b className="grow">{t("air.studentTitle")}</b>
        {text && <div className="seg xs"><button type="button" aria-pressed={view === "mine"} onClick={() => setView("mine")}>{t("air.myText")}</button><button type="button" aria-pressed={view === "fixed"} onClick={() => setView("fixed")}>{t("air.corrected")}</button></div>}
      </div>
      {check.summary.comment_to_student && <div className="aicomment mt-3">{check.summary.comment_to_student}</div>}
      {text && (view === "mine" ? <MarkedText text={text} edits={check.edits} /> : <CorrectedText text={text} edits={check.edits} />)}
      {order.length > 0 && (
        <ol className="airows ro">
          {order.map((e) => (
            <li key={e.id} className={e.type}>
              <span>{e.type === "improvement" && <span className="pill blue mr-1">{t("air.better")}</span>}<del>{e.original}</del> → <b>{e.corrected || "—"}</b></span>
              {e.explanation && <span className="small muted">{e.explanation}</span>}
            </li>
          ))}
        </ol>
      )}
      {(check.summary.strengths.length > 0 || check.summary.next_steps.length > 0) && (
        <div className="aisum-grid two mt-3">
          {check.summary.strengths.length > 0 && <div><b className="small">{t("air.strengthsS")}</b><ul className="m-0 mt-1 pl-5 small">{check.summary.strengths.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
          {check.summary.next_steps.length > 0 && <div><b className="small">{t("air.nextS")}</b><ul className="m-0 mt-1 pl-5 small">{check.summary.next_steps.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
        </div>
      )}
      {check.scores && check.scores.criteria.length > 0 && (
        <div className="aiscores mt-3">
          {check.scores.criteria.map((c, i) => <div key={i} className="aiscore"><span className="grow small">{c.name}</span><b>{c.score}</b></div>)}
          {check.scores.overall && <div className="aiscore"><b className="grow small">{t("air.overall")}</b><b>{check.scores.overall}</b></div>}
        </div>
      )}
    </div>
  );
}
