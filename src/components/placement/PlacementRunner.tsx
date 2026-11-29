"use client";
import { createContext, useContext, useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useT as useTBase } from "@/lib/i18n/client";
import { dictionaries, translate, type DictKey as DK } from "@/lib/i18n/dict";
import type { DictKey } from "@/lib/i18n/dict";
import { Flag } from "./Flag";
import { Dialog } from "../Dialog";
import { answerCore, draftText, finishPlacement, finishTexts, goSection, notePlay, peekCore, peekSpeak, reviseCore, saveWriting, startPlacement } from "@/lib/placement/actions";
import { fixFragment, fixWords, parseFixAnswer, type FixSpan } from "@/lib/placement/fix-answer";
import type { PView } from "@/lib/placement/run";
import { Icon } from "../Icon";
import type { IconName } from "../icon-paths";

// Внутри теста названия разделов — по-английски (как и сами задания); кнопки и пояснения — на языке интерфейса.
const EN_KEYS = new Set(["pl.recTab", "pl.textTab"]);
// Placement test Teens: фразы на «ты» (ключи plt.*) подменяют обычные pl.*
const TeenCtx = createContext(false);
function useT() {
  const b = useTBase();
  const teen = useContext(TeenCtx);
  return { ...b, t: (k: DK, v?: Record<string, string | number>) => {
    if (EN_KEYS.has(k) || k.startsWith("pl.part.")) return translate("en", k, v);
    const tk = k.replace(/^pl\./, "plt.") as DK;
    return teen && tk in dictionaries[b.lang] ? translate(b.lang, tk, v) : b.t(k, v);
  } };
}
/** Инструкция к заданию; у Teens на A1–A2 — с переводом на русский. */
const Instr = ({ en, ru }: { en?: string; ru?: string }) => <p className="plinstr">{en}{ru && <span className="plinstr-ru">{ru}</span>}</p>;

// Пометить вопрос «на проверку» — только учителю, который проходит тест сам
const FlagCtx = createContext<{ attempt: string; can: boolean }>({ attempt: "", can: false });
function FlagButton(p: { itemId: string; qid?: string; small?: boolean }) {
  const { attempt, can } = useContext(FlagCtx);
  return can ? <Flag {...p} attempt={attempt} /> : null;
}

const PARTS = ["core", "vocab", "reading", "listening", "writing", "speaking"] as const;
/** Через сколько секунд на одном задании показать напоминание про «I don't know»: с вариантами / с вводом ответа. */
const SLOW_CHOICE = 45, SLOW_TYPED = 75;
type Part = (typeof PARTS)[number];
const PART_ICON: Record<Part, IconName> = { core: "book", vocab: "cards", reading: "note", listening: "sound", writing: "pencil", speaking: "mic" };
type V = PView;
type Core = Extract<V, { section: "core" | "vocab" }>;
type CoreItemV = NonNullable<Core["item"]>;
type TQ = { id: string; q: string; options: string[]; v: number | null };
type TItem = { id: string; title: string; questions: TQ[]; passage?: string; situation?: string; audio?: string; plays?: number; used?: number };
type TextV = { section: "reading" | "listening"; instr?: string; extra?: boolean; n?: number; items: TItem[] };
type WriteV = Extract<V, { section: "writing" }>;
type SpeakV = Extract<V, { section: "speaking" }>;

const wc = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

/** Прохождение вводного теста. Каждый ответ сразу сохраняется — можно уйти и продолжить позже. */
export function PlacementRunner({ id, initial, sample, done, home, canFlag = false }: { id: string; initial: V; sample: string; done: React.ReactNode; home: string | null; canFlag?: boolean }) {
  const { t } = useT();
  const router = useRouter();
  const [v, setV] = useState<V>(initial);
  const [between, setBetween] = useState<{ from: Part; to: Part } | null>(null);
  const [paused, setPaused] = useState(false);
  const [back, setBack] = useState(0); // сколько заданий ядра назад смотрим (0 — текущее)
  const [past, setPast] = useState<{ item: CoreItemV; given: string | number | null; dk: boolean } | null>(null);
  const [firstConfidenceItem, setFirstConfidenceItem] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const shownAt = useRef(Date.now());
  const step = (fn: () => Promise<{ ok: boolean; view?: V; error?: string }>) =>
    start(async () => {
      setErr(null);
      const r = await fn().catch(() => ({ ok: false, error: "net" }) as const);
      if (!r.ok) { setErr(r.error === "done" ? t("pl.err.done") : r.error === "plays" ? t("pl.err.plays") : r.error === "empty" ? t("pl.err.empty") : r.error === "coverage" ? t("pl.err.coverage") : t("pl.err.net")); if (r.error === "done") location.reload(); return; }
      if (!r.view) return;
      const from = v.section, to = r.view.section;
      setV(r.view); shownAt.current = Date.now();
      if (from !== to) {
        window.scrollTo({ top: 0 });
        // экран «раздел завершён» — только когда раздел закрылся, а не при переключении вкладок
        const closed = from === "core" || from === "vocab" || ((PARTS as readonly string[]).includes(from) && !(r.view.open ?? []).includes(from));
        setPast(null); setBack(0);
        if (to === "done") router.refresh();
        else if (closed && (PARTS as readonly string[]).includes(from) && (PARTS as readonly string[]).includes(to)) setBetween({ from: from as Part, to: to as Part });
      }
    });
  const ms = () => Date.now() - shownAt.current;
  const block = v.section === "core" || v.section === "vocab";
  const currentItem = block ? (v as Core).item : null;
  if (!paused && !between && !past && currentItem?.ask && firstConfidenceItem === null) {
    setFirstConfidenceItem(currentItem.id);
  }
  const curIdx = block ? ((v as Core).n ?? 1) - 1 : 0;
  const from = block ? (v as Core).from ?? 0 : 0;
  const openPast = (b: number) => start(async () => {
    const r = await peekCore(id, curIdx - b).catch(() => null);
    if (r?.ok) { setPast({ item: r.item as CoreItemV, given: r.given ?? null, dk: !!r.dk }); setBack(b); window.scrollTo({ top: 0 }); }
  });
  const revise = (val: string | number | null, dk: boolean) => start(async () => { // подсказку на исправлении не учитываем
    const r = await reviseCore(id, past!.item.id, val, dk).catch(() => null);
    if (!r?.ok) { setErr(t("pl.err.net")); return; }
    if (back > 1) { const q = await peekCore(id, curIdx - back + 1).catch(() => null); if (q?.ok) { setPast({ item: q.item as CoreItemV, given: q.given ?? null, dk: !!q.dk }); setBack(back - 1); return; } }
    setPast(null); setBack(0); shownAt.current = Date.now();
  });
  const open = v.open ?? [];
  const vp = v as { parts?: string[]; todo?: string[] };
  const parts = PARTS.filter((p) => (vp.parts ?? PARTS).includes(p));

  if (v.section === "done") return <>{done}</>;
  if (paused) return <Paused home={home} onBack={() => setPaused(false)} />;
  return (
    <TeenCtx.Provider value={!!v.teen}>
    <FlagCtx.Provider value={{ attempt: id, can: canFlag }}>
    <div className="flex flex-col gap-4">
      {v.section !== "intro" && (
        <div className="flex flex-col gap-2">
          <div className="plprog" aria-label={t("pl.progress")}>
            {parts.map((p) => {
              const isDone = p === "core" ? v.section !== "core" : p === "vocab" ? !block : !block && !open.includes(p);
              const locked = !block && (v.locked ?? []).includes(p);
              const can = !between && !pending && open.includes(p) && !locked && p !== v.section;
              const cls = p === v.section && !between ? "on" : isDone ? "done" : can ? "can" : locked ? "locked" : "";
              return can
                ? <button key={p} type="button" className={cls} onClick={() => step(() => goSection(id, p))} title={t("pl.switchTo")}>{t(`pl.part.${p}` as DictKey)}</button>
                : <span key={p} className={cls} title={locked ? t("pl.lockedWS") : undefined} data-tip={locked ? t("pl.lockedWS") : undefined}>{isDone && <Icon name="check" size="sm" />}{locked && <Icon name="lock" size="sm" />}{t(`pl.part.${p}` as DictKey)}</span>;
            })}
          </div>
          {block && !between && (
            <div className="plcorebar" role="progressbar" aria-label={t("pl.coreProgress")} aria-valuenow={Math.round(((v as Core).progress ?? 0) * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div style={{ width: `${Math.max(4, ((v as Core).progress ?? 0) * 100)}%` }} />
            </div>
          )}
        </div>
      )}
      {between ? <Between from={between.from} to={between.to} onGo={() => { setBetween(null); shownAt.current = Date.now(); }} /> : <>
        {v.section === "intro" && <Intro sample={sample} pending={pending} parts={PARTS.filter((p) => (vp.todo ?? vp.parts ?? PARTS).includes(p))} onStart={() => step(() => startPlacement(id))} />}
        {block && (past && back > 0
          ? <CoreStep key={`past-${past.item.id}`} item={past.item} n={curIdx - back - from + 1} initial={past.dk ? "" : past.given ?? ""} initialDk={past.dk} past pending={pending} onBack={curIdx - back > from ? () => openPast(back + 1) : undefined} onAnswer={revise} />
          : currentItem && <CoreStep key={currentItem.id} item={currentItem} n={curIdx - from + 1} pending={pending} explainConfidence={currentItem.id === firstConfidenceItem} onBack={curIdx > from ? () => openPast(1) : undefined} onAnswer={(val, dk, h, tr, sure) => step(() => answerCore(id, currentItem.id, val, ms(), dk, h, tr, sure))} />)}
        {(v.section === "reading" || v.section === "listening") && (
          <TextStep key={(v as unknown as TextV).items.map((x) => x.id).join()} v={v as unknown as TextV} pending={pending} attempt={id} onFinish={() => step(() => finishTexts(id))} />
        )}
        {v.section === "writing" && <WriteStep v={v as WriteV} pending={pending} onSave={(text, final) => final ? step(() => saveWriting(id, text, true)) : saveWriting(id, text, false)} />}
        {v.section === "speaking" && <SpeakStep v={v as SpeakV} attempt={id} pending={pending} last={open.length <= 1} onFinish={(noMic) => step(() => finishPlacement(id, noMic))} />}
      </>}
      {err && <div className="alert">{err}</div>}
      {v.section !== "intro" && !between && (
        <div className="plpausebar">
          <button type="button" className="btn plain sm" onClick={() => setPaused(true)}><Icon name="clock" size="sm" />{t("pl.saveLater")}</button>
          {/* примерно на середине грамматики — мягко напоминаем, что можно передохнуть */}
          {block && curIdx >= 15 && curIdx < 19 ? <span className="small pltired" role="status"><Icon name="info" size="sm" />{t("pl.tiredTip")}</span> : <span className="small muted">{t("pl.saved")}</span>}
        </div>
      )}
    </div>
    </FlagCtx.Provider>
    </TeenCtx.Provider>
  );
}

function Paused({ home, onBack }: { home: string | null; onBack: () => void }) {
  const { t } = useT();
  return (
    <section className="card flex flex-col items-center gap-3 text-center">
      <span className="plck ok big"><Icon name="check" /></span>
      <h2 className="m-0">{t("pl.pausedTitle")}</h2>
      <p className="muted m-0" style={{ maxWidth: 460 }}>{home ? t(home.startsWith("/student") ? "pl.pausedStudent" : "pl.pausedTeacher") : t("pl.pausedGuest")}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <button className="btn primary" onClick={onBack}>{t("pl.backToTest")}</button>
        {home && <a className="btn secondary" href={home}>{t("pl.exitNow")}</a>}
      </div>
    </section>
  );
}

/** Экран между разделами: раздел завершён, что дальше. */
function Between({ from, to, onGo }: { from: Part; to: Part; onGo: () => void }) {
  const { t } = useT();
  return (
    <section className="card plbetween">
      <span className="plck ok big"><Icon name="check" /></span>
      <h2 className="m-0">{t("pl.partDone", { part: t(`pl.part.${from}` as DictKey) })}</h2>
      <p className="muted m-0">{from === "core" ? t("pl.coreLocked") : t("pl.partLocked")}</p>
      <div className="plnext">
        <span className="plico sm"><Icon name={PART_ICON[to]} /></span>
        <div className="grow text-left"><div className="small muted">{t("pl.nextPart")}</div><b>{t(`pl.part.${to}` as DictKey)}</b><div className="small muted">{t(`pl.partHint.${to}` as DictKey)} · {t(`pl.partTime.${to}` as DictKey)}</div></div>
      </div>
      <button className="btn primary lg" onClick={onGo}>{t("pl.goOn")}</button>
    </section>
  );
}

// ───────── Вводный экран ─────────

function Intro({ sample, pending, onStart, parts = [...PARTS] }: { sample: string; pending: boolean; onStart: () => void; parts?: (typeof PARTS)[number][] }) {
  const { t } = useT();
  const [snd, setSnd] = useState<"idle" | "play" | "ok">("idle");
  const [mic, setMic] = useState<"idle" | "rec" | "ok" | "err">("idle");
  const [back, setBack] = useState<string | null>(null);
  const [hello, setHello] = useState(false);
  // один плеер на проверку звука и «Послушать себя» — его можно остановить
  const ia = useRef<HTMLAudioElement | null>(null);
  const [mine, setMine] = useState(false);
  const stopAll = () => { ia.current?.pause(); ia.current = null; setMine(false); setSnd((x) => (x === "play" ? "ok" : x)); };
  useEffect(() => () => { ia.current?.pause(); }, []);
  const playSample = () => { stopAll(); const a = new Audio(sample); ia.current = a; setSnd("play"); a.onended = () => setSnd("ok"); a.play().catch(() => setSnd("idle")); };
  const playMine = (url: string) => { stopAll(); const a = new Audio(url); ia.current = a; setMine(true); a.onended = () => setMine(false); a.play().catch(() => setMine(false)); };
  const testMic = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream), chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => { stream.getTracks().forEach((x) => x.stop()); const url = URL.createObjectURL(new Blob(chunks, { type: rec.mimeType })); setBack(url); setMic("ok"); playMine(url); };
      setMic("rec"); rec.start(); setTimeout(() => rec.state !== "inactive" && rec.stop(), 3000);
    } catch { setMic("err"); }
  };
  return (
    <section className="card plintro">
      <div className="plhero">
        <h2 className="m-0">{t("pl.introTitle")}</h2>
        <p className="muted m-0">{t("pl.introLead")}</p>
        <div className="plfacts">
          <span><Icon name="clock" size="sm" />{t("pl.factTime")}</span>
          <span><Icon name="target" size="sm" />{t("pl.factLevels")}</span>
          <span><Icon name="spark" size="sm" />{t("pl.factAdaptive")}</span>
        </div>
      </div>
      <div className="plpartgrid">
        {parts.map((p, i) => (
          <div key={p} className="plpart">
            <span className="plico sm"><Icon name={PART_ICON[p]} /></span>
            <div><b>{i + 1}. {t(`pl.part.${p}` as DictKey)}</b><div className="small muted">{t(`pl.partHint.${p}` as DictKey)}</div><div className="small plpart-t">{t(`pl.partTime.${p}` as DictKey)}</div></div>
          </div>
        ))}
      </div>
      <div className="plrules">
        <div><Icon name="check" size="sm" /><span>{t("pl.rule1")}</span></div>
        <div><Icon name="qmark" size="sm" /><span>{t("pl.rule2")}</span></div>
        <div><Icon name="right" size="sm" /><span>{t("pl.rule3")}</span></div>
      </div>
      <div className="plchecks">
        <div className="plcheck">
          <span className={`plck ${snd === "ok" ? "ok" : ""}`}><Icon name={snd === "ok" ? "check" : "sound"} size="sm" /></span>
          <div className="grow"><b>{t("pl.sound")}</b><div className="small muted">{t("pl.soundHint")}</div></div>
          {snd === "play"
            ? <button type="button" className="btn secondary sm" onClick={stopAll}>{t("pl.stopSound")}</button>
            : <button type="button" className="btn secondary sm" onClick={playSample}>{snd === "ok" ? t("pl.again") : t("pl.check")}</button>}
        </div>
        <div className="plcheck">
          <span className={`plck ${mic === "ok" ? "ok" : mic === "err" ? "bad" : ""}`}><Icon name={mic === "ok" ? "check" : "mic"} size="sm" /></span>
          <div className="grow"><b>{t("pl.mic")}</b><div className="small muted">{mic === "err" ? t("pl.micErr") : mic === "rec" ? t("pl.micRec") : t("pl.micHint")}</div></div>
          {back && mic === "ok" && (mine
            ? <button type="button" className="btn plain sm" onClick={stopAll}>{t("pl.stopSound")}</button>
            : <button type="button" className="btn plain sm" onClick={() => playMine(back)}>{t("pl.listenMine")}</button>)}
          <button type="button" className="btn secondary sm" onClick={testMic} disabled={mic === "rec"}>{mic === "rec" ? "…" : t("pl.check")}</button>
        </div>
      </div>
      <button className="btn primary lg self-center" disabled={pending} onClick={() => setHello(true)}>{t("pl.start")}</button>
      {/* напутствие перед первым вопросом: «I don't know» не стыдно, не гуглить, ошибки разберём с учителем, можно передохнуть */}
      <Dialog open={hello} onClose={() => setHello(false)} title={t("pl.welTitle")}>
        <div className="plwelcome">
          {(["Dk", "Google", "Mist", "Pause"] as const).map((k) => (
            <div key={k} className="plwel"><span className="plico sm"><Icon name={k === "Dk" ? "qmark" : k === "Google" ? "search" : k === "Mist" ? "check" : "clock"} /></span><span>{t(`pl.wel${k}` as DictKey)}</span></div>
          ))}
        </div>
        <div className="flex justify-end mt-4"><button className="btn primary" disabled={pending} onClick={() => { setHello(false); onStart(); }}>{t("pl.welOk")}</button></div>
      </Dialog>
    </section>
  );
}

// ───────── Грамматика и лексика ─────────

function FixPrompt({ question, span, text, onSelect, onText }: { question: string; span: FixSpan | null; text: string; onSelect: (span: FixSpan) => void; onText: (text: string) => void }) {
  const { t } = useT();
  const [anchor, setAnchor] = useState<number | null>(null);
  const [endPreview, setEndPreview] = useState<number | null>(null);
  const words = fixWords(question);
  const rangeTo = (index: number): FixSpan => [Math.min(anchor ?? index, index), Math.max(anchor ?? index, index)];
  const preview = anchor === null || endPreview === null ? null : rangeTo(endPreview);
  const previewPhrase = preview && preview[1] - preview[0] + 1 < words.length ? preview : null;
  const select = (index: number) => {
    onSelect(rangeTo(index));
    setAnchor(anchor === null ? index : null);
    setEndPreview(null);
  };
  return (
    <>
      <p className="plq plfix" onMouseLeave={() => setEndPreview(null)}>
        {words.map((word, i) => {
          const selected = !!span && i >= span[0] && i <= span[1];
          const previewed = !!previewPhrase && i >= previewPhrase[0] && i <= previewPhrase[1];
          return <button key={i} type="button" className="plfixw min-h-9"
            style={{
              backgroundColor: selected || previewed ? "var(--accent-bg)" : undefined,
              boxShadow: selected ? "inset 0 -2px 0 var(--accent)" : undefined,
            }}
            aria-pressed={selected} onMouseEnter={() => { if (anchor !== null) setEndPreview(i); }}
            onClick={() => select(i)}>{word}</button>;
        })}
      </p>
      {span && (
        <label className="plfixin"><span className="small muted">{t("pl.fixHow", { w: fixFragment(words, span) })}</span>
          <input className="input plgap" value={text} onChange={(e) => onText(e.target.value)}
            onFocus={() => { setAnchor(null); setEndPreview(null); }}
            autoCapitalize="off" autoComplete="off" spellCheck={false} aria-label={t("pl.answer")} />
        </label>
      )}
    </>
  );
}

function CoreStep({ item: it, n, pending, onAnswer, onBack, initial, initialDk, past, explainConfidence }: { item: CoreItemV; n: number; pending: boolean; onAnswer: (val: string | number | null, dk: boolean, hinted: boolean, tried?: number[], sure?: boolean) => void; onBack?: () => void; initial?: string | number; initialDk?: boolean; past?: boolean; explainConfidence?: boolean }) {
  const { t } = useT();
  const confidenceId = useId();
  const [val, setVal] = useState<string | number>(initial ?? "");
  const [dk, setDk] = useState(!!initialDk);
  const [showHint, setShowHint] = useState(false);
  // что ученик выбирал до итогового ответа (индексы вариантов, -1 — «Не знаю») — учителю на разборе
  const tried = useRef<number[]>([]);
  const pick = (k: string | number) => { if (typeof k === "number") tried.current.push(k); setVal(k); setDk(false); };
  // долго думает над заданием — мягко напоминаем, что лучше честное «I don't know», чем угадывание (один раз на задание)
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (past) return;
    const h = setTimeout(() => setSlow(true), (it.type === "mcq" ? SLOW_CHOICE : SLOW_TYPED) * 1000);
    return () => clearTimeout(h);
  }, [it.id, it.type, past]);
  const originalFix = it.type === "fix" ? parseFixAnswer(initial) : null;
  const [fixSpan, setFixSpan] = useState<FixSpan | null>(() => originalFix?.span ?? null);
  const [fixT, setFixT] = useState(() => originalFix?.text ?? "");
  // Старый ответ с неявной заменой всей конструкции сохраняем в исходном формате.
  const unchangedFix = originalFix?.legacy && fixSpan?.[0] === originalFix.span[0] && fixSpan[1] === originalFix.span[1] && fixT.trim() === originalFix.text;
  const fixVal = fixSpan && fixT.trim() ? (unchangedFix ? initial! : `${fixSpan[0]}-${fixSpan[1]}::${fixT.trim()}`) : "";
  const value = it.type === "fix" ? fixVal : val;
  // на проверке тем вместо «Дальше» — «Уверен / Не уверен»: так видно, знает ли ученик правило или угадал
  const ask = !!it.ask && !past;
  const submit = (sure?: boolean) => onAnswer(dk ? null : value, dk, showHint, tried.current, sure);
  const input = (
    <input className="input plgap" autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} value={String(val)} onChange={(e) => pick(e.target.value)}
      onKeyDown={(e) => { if (e.key === "Enter" && String(val).trim() && !ask) onAnswer(String(val), false, showHint); }} aria-label={t("pl.answer")} />
  );
  const parts = (s2: string) => { const [a, b] = s2.split("___"); return <p className="plq">{a}{input}{b}</p>; };
  const empty = !dk && (value === "" || (typeof value === "string" && !value.trim()));
  const typed = it.type !== "mcq" && it.type !== "fix";
  return (
    <section className="card flex flex-col gap-4" data-item={it.id}>
      {past && <div className="plpast"><Icon name="chevl" size="sm" />{t("pl.pastNote", { n })}</div>}
      <div className="plinstrrow"><Instr en={it.instr} ru={it.instrRu ?? undefined} />{!past && <FlagButton itemId={it.id} />}</div>
      <div className="plqbox">
        {it.type === "mcq" && <p className="plq">{it.q.split("___").map((x, i, a) => <span key={i}>{x}{i < a.length - 1 && <span className="plblank">{typeof val === "number" ? it.options![val] : "\u00a0"}</span>}</span>)}</p>}
        {it.type === "wordform" && <><div className="plword"><span className="plbase">{it.base}</span><Icon name="right" size="sm" /><span className="muted small">?</span></div>{parts(it.q)}</>}
        {(it.type === "gap" || it.type === "brackets") && parts(it.q)}
        {it.type === "fix" && <FixPrompt question={it.q} span={fixSpan} text={fixT}
          onSelect={(span) => { setFixSpan(span); setDk(false); }}
          onText={(value) => { setFixT(value); setDk(false); }} />}
        {it.type === "transform" && (
          <>
            <p className="plq m-0">{it.q}</p>
            <div className="plword"><span className="small muted">{t("pl.useWord")}</span><span className="plbase">{it.key}</span></div>
            {parts(it.frame ?? "___")}
          </>
        )}
      </div>
      {it.type === "mcq" && <div className="ploptions">{it.options!.map((o, k) => <button key={k} type="button" className={`topt ${!dk && val === k ? "on" : ""}`} aria-pressed={!dk && val === k} onClick={() => pick(k)}>{o}</button>)}</div>}
      {/* «I don't know» — отдельным вариантом под ответами: лучше честно, чем угадывать */}
      <div className="pldkrow">
        <button type="button" className={`topt dk pldk ${dk ? "on" : ""}`} aria-pressed={dk} data-tip={t("pl.dkTip")} aria-describedby="pl-dk-tip"
          onClick={() => { if (!dk) tried.current.push(-1); setDk(!dk); if (!dk) setVal(""); }}><Icon name="qmark" size="sm" />I don&apos;t know</button>
        <span id="pl-dk-tip" className="pldkcap">{t("pl.dkTip")}</span>
        {slow && !dk && <div className="pldkslow" role="status"><Icon name="info" size="sm" />{t("pl.dkSlow")}<button type="button" className="plain" aria-label={t("pl.hideTip")} onClick={() => setSlow(false)}><Icon name="close" size="sm" /></button></div>}
      </div>
      {typed && (
        <div className="pltips">
          {it.hint && (showHint
            ? <span className="plhint"><Icon name="info" size="sm" />{t("pl.hintWord", { h: it.hint })}</span>
            : <button type="button" className="plhintbtn" onClick={() => setShowHint(true)}><Icon name="qmark" size="sm" />{t("pl.hintShow")}</button>)}
          {it.type === "brackets" ? <span className="pltip">{t("pl.bracketsHint")}</span>
            : it.type === "gap" && /вспомогательн|модальн|to be/.test(it.hint ?? "") ? <span className="pltip">{t("pl.gapNote")}</span> : null}
        </div>
      )}
      <div className="plactions">
        {onBack && <button type="button" className="btn plain mr-auto" disabled={pending} onClick={onBack}><Icon name="chevl" size="sm" />{t("pl.prevQ")}</button>}
        {ask && !dk ? (
          <div className="plsure" role="group" aria-labelledby={confidenceId} aria-describedby={explainConfidence ? `${confidenceId}-hint` : undefined}>
            {explainConfidence && <p id={`${confidenceId}-hint`} className="small muted basis-full m-0">{t("pl.sureHint")}</p>}
            <span id={confidenceId} className="small muted">{t("pl.sureQ")}</span>
            <button className="btn secondary" disabled={pending || empty} onClick={() => submit(false)}>{t("pl.notSure")}</button>
            <button className="btn primary" disabled={pending || empty} onClick={() => submit(true)}>{t("pl.sure")}</button>
          </div>
        ) : <button className="btn primary" disabled={pending || empty} onClick={() => submit()}>{past ? t("pl.saveFix") : t("pl.next")}</button>}
      </div>
    </section>
  );
}

// ───────── Чтение и аудирование ─────────

function TextStep({ v, pending, onFinish, attempt }: { v: TextV; pending: boolean; onFinish: () => void; attempt: string }) {
  const { t } = useT();
  // открыт всегда один текст: после «Next» к нему не вернуться, следующий выбирается по результату
  const it = v.items[0];
  const [ans, setAns] = useState<Record<string, number>>(() => Object.fromEntries(v.items.flatMap((x) => x.questions.filter((q) => q.v !== null).map((q) => [q.id, q.v!]))));
  const [playing, setPlaying] = useState(false);
  const [lastPlay, setLastPlay] = useState(false); // идёт последнее прослушивание — «Дальше» уже можно нажать
  const listen = v.section === "listening";
  const pick = (qid: string, k: number) => { setAns((a) => ({ ...a, [qid]: k })); void draftText(attempt, qid, k); };
  const left = it ? it.questions.filter((q) => ans[q.id] === undefined).length : 0;
  const finish = () => {
    if (left && !confirm(t("pl.nextLeft", { n: left }))) return;
    onFinish();
  };
  if (!it) return null;
  return (
    <section className="card flex flex-col gap-4" data-text={it.id}>
      <div className="flex flex-wrap items-center gap-2"><span className="pill">{t(listen ? "pl.recTab" : "pl.textTab", { n: v.n ?? 1 })}</span>{(v.n ?? 1) > 1 && !v.extra && <span className="small muted">{t("pl.byPrev")}</span>}</div>
      {v.extra && <div className="alert ok" style={{ background: "var(--accent-bg)", color: "var(--accent-text)" }}>{t("pl.extraText")}</div>}
      <div className="plinstrrow"><Instr en={v.instr} ru={(v as { instrRu?: string }).instrRu} /><FlagButton itemId={it.id} /></div>
      <h3 className="m-0">{it.title}</h3>
      {listen ? <Player key={it.id} it={it} attempt={attempt} onPlaying={(p, last) => { setPlaying(p); setLastPlay(!!last); }} /> : <div className="tpassage plpassage">{it.passage}</div>}
      {it.questions.map((q, n) => (
        <fieldset key={q.id} className="tq">
          <legend><span className="tk-num">{n + 1}</span>{q.q}<FlagButton itemId={it.id} qid={q.id} small /></legend>
          <div className="flex flex-col gap-2">
            {q.options.map((o, k) => <label key={k} className={`topt ${ans[q.id] === k ? "on" : ""}`}><input type="radio" name={q.id} checked={ans[q.id] === k} onChange={() => pick(q.id, k)} />{o}</label>)}
            <label className={`topt dk ${ans[q.id] === -1 ? "on" : ""}`}><input type="radio" name={q.id} checked={ans[q.id] === -1} onChange={() => pick(q.id, -1)} />I don&apos;t know</label>
          </div>
        </fieldset>
      ))}
      <div className="plactions">
        <button className="btn primary" disabled={pending || (playing && !lastPlay)} onClick={finish}>{t("pl.next")}<Icon name="right" size="sm" /></button>
      </div>
      <p className="small muted m-0 text-right">{left ? t("pl.leftQ", { n: left }) : t("pl.allAnswered")}</p>
    </section>
  );
}

function Player({ it, attempt, onPlaying }: { it: TItem; attempt: string; onPlaying: (p: boolean, last?: boolean) => void }) {
  const { t } = useT();
  const plays = it.plays ?? 2;
  const [used, setUsed] = useState(it.used ?? 0);
  const [playing, setPlaying] = useState(false); // прослушивание идёт (в том числе на паузе)
  const [paused, setPaused] = useState(false);
  const [pos, setPos] = useState(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const play = async () => {
    if (playing || used >= plays) return;
    const r = await notePlay(attempt, it.id).catch(() => ({ ok: false }));
    if (!r.ok) { setUsed(plays); return; }
    setUsed(used + 1);
    const a = audio.current!;
    a.currentTime = 0; setPlaying(true); setPaused(false); onPlaying(true, used + 1 >= plays);
    a.play().catch(() => { setPlaying(false); onPlaying(false); });
  };
  // пауза не тратит прослушивание: продолжить можно с того же места
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) { void a.play(); setPaused(false); } else { a.pause(); setPaused(true); }
  };
  const label = playing ? (paused ? t("pl.paused") : t("pl.playing")) : used >= plays ? t("pl.noPlays") : used ? t("pl.listenAgain") : t("pl.listen");
  return (
    <div className="plaudio">
      {it.situation && <p className="m-0">{it.situation}</p>}
      <audio ref={audio} src={it.audio} preload="auto" onTimeUpdate={(e) => setPos(e.currentTarget.duration ? e.currentTarget.currentTime / e.currentTarget.duration : 0)} onEnded={() => { setPlaying(false); setPaused(false); onPlaying(false); setPos(0); }} />
      <div className="flex flex-wrap items-center gap-3">
        {playing
          ? <button type="button" className="plplay" onClick={toggle} aria-label={paused ? t("pl.resume") : t("pl.pause")} title={paused ? t("pl.resume") : t("pl.pause")}>{paused ? <Icon name="sound" /> : <span className="plpause" aria-hidden />}</button>
          : <button type="button" className="plplay" disabled={used >= plays} onClick={play} aria-label={used ? t("pl.listenAgain") : t("pl.listen")}><Icon name="sound" /></button>}
        <div className="grow min-w-[180px]">
          <b>{label}</b>
          <div className="plbar mt-2"><div style={{ width: `${pos * 100}%` }} /></div>
        </div>
        <div className="plplays">{Array.from({ length: plays }, (_, i) => <span key={i} className={i < used ? "used" : ""}>{t("pl.playN", { n: i + 1 })}</span>)}</div>
      </div>
      {playing && used >= plays && <p className="small muted m-0">{t("pl.nextAnytime")}</p>}
    </div>
  );
}

// ───────── Письмо ─────────

function WriteStep({ v, pending, onSave }: { v: WriteV; pending: boolean; onSave: (text: string, final: boolean) => unknown }) {
  const { t } = useT();
  const [text, setText] = useState(v.text);
  const [ru, setRu] = useState(false);
  const last = useRef(v.text);
  const save = useRef(onSave); save.current = onSave;
  useEffect(() => {
    const h = setTimeout(() => { if (text !== last.current) { last.current = text; void save.current(text, false); } }, 3000);
    return () => clearTimeout(h);
  }, [text]);
  const it = v.item;
  if (!it) return null;
  const n = wc(text);
  const fill = Math.min(1, n / it.max);
  const submit = () => { if (n < it.min ? !confirm(t("pl.fewWords", { n, min: it.min })) : !confirm(t("pl.finishWriting"))) return; onSave(text, true); };
  return (
    <section className="card flex flex-col gap-4">
      <div className="plinstrrow"><Instr en={v.instr} ru={(v as { instrRu?: string }).instrRu} /><FlagButton itemId={it.id} /></div>
      <div className="plletter">
        <div className="plletter-h"><Icon name="msg" size="sm" /><b>{it.kind}</b><span className="grow" /><span className="small muted">{t("pl.wordsGoal", { a: it.min, b: it.max })}</span></div>
        <p className="plq m-0">{it.prompt_en}</p>
        {it.points.length > 0 && (
          <div className="plpoints"><div className="small muted mb-1">{it.points_title || t("pl.includePoints")}</div>
            {it.points.map((p) => <div key={p} className="plpoint"><span className="pldotc" />{p}</div>)}
          </div>
        )}
        {it.prompt_ru && <button type="button" className="btn plain sm self-start" onClick={() => setRu(!ru)}>{ru ? t("pl.hideRu") : t("pl.showRu")}</button>}
        {ru && it.prompt_ru && <p className="small muted m-0">{it.prompt_ru}</p>}
      </div>
      <div className="plpaper">
        <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} autoCorrect="off" placeholder={t("pl.writeHere")} aria-label={t("pl.part.writing")} />
        <div className="plpaper-f">
          <div className="plwbar"><div className={n > it.max ? "over" : n >= it.min ? "ok" : ""} style={{ width: `${fill * 100}%` }} /><i style={{ left: `${(it.min / it.max) * 100}%` }} /></div>
          <span className={`small ${n > it.max ? "text-bad" : n >= it.min ? "text-ok" : "muted"}`}>{t("pl.wordsN", { n })}</span>
        </div>
      </div>
      <div className="plactions"><button className="btn primary" disabled={pending || n < 3} onClick={submit}>{t("pl.finishPart")}</button></div>
    </section>
  );
}

// ───────── Говорение ─────────

function Ring({ left, total, rec }: { left: number; total: number; rec?: boolean }) {
  const r = 26, c = 2 * Math.PI * r;
  return (
    <span className={`plring ${rec ? "rec" : ""}`}>
      <svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r={r} className="bg" /><circle cx="32" cy="32" r={r} className="fg" strokeDasharray={c} strokeDashoffset={c * (1 - left / Math.max(1, total))} /></svg>
      <b>{left}</b>
    </span>
  );
}

function SpeakStep({ v, attempt, pending, onFinish, last }: { v: SpeakV; attempt: string; pending: boolean; onFinish: (noMic: boolean) => void; last: boolean }) {
  const { t } = useT();
  const it = v.item;
  const [done, setDone] = useState<string[]>(v.rec);
  const [ver, setVer] = useState<Record<string, number>>({});
  const first = it ? it.questions.findIndex((_, i) => !v.rec.includes(String(i + 1))) : -1;
  const [cur, setCur] = useState<number | null>(first >= 0 ? first : null);
  const [phase, setPhase] = useState<"ready" | "prep" | "rec" | "up">("ready");
  const [left, setLeft] = useState(0);
  const [micErr, setMicErr] = useState(false);
  // вопрос — только на слух; текст открывается по кнопке, и учитель видит, что ученик его открывал
  const [peek, setPeek] = useState<string[]>((v as { peek?: string[] }).peek ?? []);
  const showText = (i: number) => { const n = String(i + 1); if (!peek.includes(n)) { setPeek([...peek, n]); void peekSpeak(attempt, i + 1); } };
  // звук вопроса: один плеер, его можно остановить
  const qa = useRef<HTMLAudioElement | null>(null);
  const [qPlaying, setQPlaying] = useState(false);
  const stopQ = () => { qa.current?.pause(); qa.current = null; setQPlaying(false); };
  const replay = (src: string | null) => {
    if (!src) return;
    stopQ();
    const a = new Audio(src); qa.current = a; setQPlaying(true);
    a.onended = () => { if (qa.current === a) { qa.current = null; setQPlaying(false); } };
    a.play().catch(() => setQPlaying(false));
  };
  const rec = useRef<{ r: MediaRecorder; s: MediaStream; chunks: Blob[] } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); rec.current?.s.getTracks().forEach((x) => x.stop()); qa.current?.pause(); }, []);
  if (!it) return null;
  const q = cur !== null ? it.questions[cur] : null;
  const busy = phase !== "ready";

  const countdown = (sec: number, then: () => void) => {
    if (timer.current) clearInterval(timer.current);
    setLeft(sec);
    timer.current = setInterval(() => setLeft((x) => { if (x <= 1) { clearInterval(timer.current!); timer.current = null; then(); return 0; } return x - 1; }), 1000);
  };
  const begin = () => {
    if (!q) return;
    if (q.audio) replay(q.audio);
    setPhase("prep");
    countdown(q.prep, record);
  };
  async function record() {
    if (timer.current) { clearInterval(timer.current); timer.current = null; }
    stopQ(); // начали говорить — вопрос больше не звучит
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(s), chunks: Blob[] = [];
      r.ondataavailable = (e) => chunks.push(e.data);
      rec.current = { r, s, chunks };
      r.start(); setPhase("rec");
      countdown(q!.speak, stop);
    } catch { setMicErr(true); setPhase("ready"); }
  }
  function stop() {
    const c = rec.current; if (!c || cur === null) return;
    if (timer.current) { clearInterval(timer.current); timer.current = null; }
    setPhase("up");
    const n = String(cur + 1);
    c.r.onstop = async () => {
      c.s.getTracks().forEach((x) => x.stop());
      const fd = new FormData(); fd.append("file", new Blob(c.chunks, { type: c.r.mimeType || "audio/webm" }), "answer.webm");
      for (let tries = 0; tries < 3; tries++) {
        const res = await fetch(`/api/placement/${attempt}/rec/${n}`, { method: "POST", body: fd }).catch(() => null);
        if (res?.ok) {
          const nd = done.includes(n) ? done : [...done, n];
          setDone(nd); setVer((x) => ({ ...x, [n]: (x[n] ?? 0) + 1 })); rec.current = null; setPhase("ready");
          const nx = it!.questions.findIndex((_, i) => !nd.includes(String(i + 1)));
          setCur(nx >= 0 ? nx : null);
          return;
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      setMicErr(true); setPhase("ready");
    };
    c.r.stop();
  }
  const all = done.length >= it.questions.length;
  return (
    <section className="card flex flex-col gap-4">
      <div className="plinstrrow"><Instr en={v.instr} ru={(v as { instrRu?: string }).instrRu} /><FlagButton itemId={it.id} /></div>
      <div className="plguide"><Icon name="info" size="sm" /><span><b>{it.intro}</b> {t(`pl.speakGuide.${it.level}` as DictKey)}</span></div>
      <div className="flex flex-col gap-3">
        {it.questions.map((x, i) => {
          const n = String(i + 1), has = done.includes(n), active = cur === i;
          return (
            <div key={i} className={`plsq ${active ? "on" : ""} ${has ? "ok" : ""}`}>
              <div className="flex items-center gap-2">
                <span className={`plsq-n ${has ? "ok" : ""}`}>{has ? <Icon name="check" size="sm" /> : i + 1}</span>
                <span className="grow small muted">{t("pl.qOf", { a: i + 1, b: it.questions.length })} · {t("pl.speakLimit", { s: x.speak })}</span>
                {has && !active && <button type="button" className="btn plain sm" disabled={busy} onClick={() => { setCur(i); setPhase("ready"); }}>{t("pl.rerecord")}</button>}
              </div>
              {active && phase === "prep" && (
                <div className="flex flex-wrap items-center gap-2">
                  {x.audio && (qPlaying
                    ? <button type="button" className="btn plain sm" onClick={stopQ}><span className="plpause sm" aria-hidden />{t("pl.stopSound")}</button>
                    : <button type="button" className="btn plain sm" onClick={() => replay(x.audio)}><Icon name="sound" size="sm" />{t("pl.replayQ")}</button>)}
                  {!peek.includes(n) && <button type="button" className="btn plain sm" onClick={() => showText(i)}><Icon name="eye" size="sm" />{t("pl.showQText")}</button>}
                </div>
              )}
              {(peek.includes(n) || !x.audio) && ((active && phase !== "ready") || has) ? <p className="plq m-0">{x.q}</p> : null}
              {has && !(active && busy) && <audio controls preload="none" src={`/api/placement/${attempt}/rec/${n}?v=${ver[n] ?? 0}`} className="w-full" />}
              {active && (
                <div className="flex flex-wrap items-center gap-3">
                  {phase === "ready" && <><span className="small muted grow">{t("pl.speakReady", { p: x.prep, s: x.speak })}</span><button className="btn primary" onClick={begin}><Icon name="sound" size="sm" />{has ? t("pl.recordAgain") : t("pl.showQ")}</button></>}
                  {phase === "prep" && <><Ring left={left} total={x.prep} /><span className="small muted grow">{t("pl.prep")}</span><button className="btn primary" onClick={record}><Icon name="mic" size="sm" />{t("pl.speakNow")}</button></>}
                  {phase === "rec" && <><Ring left={left} total={x.speak} rec /><span className="small grow"><span className="recdot" />{t("pl.recording")}</span><button className="btn secondary" onClick={stop}>{t("pl.stop")}</button></>}
                  {phase === "up" && <span className="small muted">{t("pl.uploading")}</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {micErr && (
        <div className="alert flex flex-col items-start gap-2">
          <span>{t("pl.micFail")}</span>
          <button className="btn plain sm" disabled={pending} onClick={() => { if (confirm(t("pl.noMicConfirm"))) onFinish(true); }}>{t("pl.noMic")}</button>
        </div>
      )}
      {all && !busy && (
        <div className="plactions"><span className="small muted grow">{last ? t("pl.speakDone") : t("pl.speakDonePart")}</span><button className="btn primary" disabled={pending} onClick={() => { if (confirm(last ? t("pl.finishTest") : t("pl.finishSure"))) onFinish(false); }}>{last ? t("pl.finish") : t("pl.finishPart")}</button></div>
      )}
    </section>
  );
}
