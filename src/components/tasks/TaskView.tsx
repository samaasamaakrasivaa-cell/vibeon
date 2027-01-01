"use client";
import { DifficultyContext, DifficultySlot, DifficultyPair, useTestFeedback } from "./DifficultySlot";
// Задание глазами ученика: показ и проверка для всех типов конструктора.
// Используется в превью конструктора («Ученик увидит»), в «Поделиться», а на этапах 5–6 — в уроке и кабинете ученика.
import { PlanReviewCtx, PlanReview } from "./PlanReview";
import { materialAnswerOn } from "@/lib/tasks/image-answer";
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { arrowCheck } from "@/lib/homework-self-check";
import { arrowErrorRowVisible, arrowRowDecision } from "@/lib/homework-arrow";
import { useT } from "@/lib/i18n/client";
import type { DictKey } from "@/lib/i18n/dict";
import { isTaskTimerSeconds, numbered, type TaskOptions, type TaskType } from "@/lib/tasks/catalog";
import { builderRevision } from "@/lib/tasks/builder-revision";
import { buildCrossword, dictationGrade, fmtTime, parse, same, series, shuffle, type Seg } from "@/lib/tasks/parse";
import { availableDragWord, GAP_DRAG_TILE_TYPE, occupiedDragTiles, parseGapDragTile, type GapDragTile } from "@/lib/tasks/drag-bank";
import { TaskVideo } from "./TaskVideo";
import { Icon } from "../Icon";
import { HomeworkArrowReview } from "../class/HomeworkArrowReview";
import { HomeworkDiscussionContext, HomeworkThread } from "../class/HomeworkThread";
import { HomeworkInstantReward, rewardFromCheck, useHomeworkReward } from "../class/HomeworkReward";
import { AnswerInput, AnswerTextarea, FittingTextarea } from "./AnswerText";
import { isFreeSort } from "@/lib/tasks/free-columns";
import { FreeRank } from "./FreeRank";
import { FreeColumns } from "./FreeColumns";
import { WordSetCard } from "./WordSetCard";
import { closedSnapshot } from "@/lib/tasks/closed-result";
import { finalGap, legacyGapCheck, typedGap, typedGapMatches } from "@/lib/tasks/gap-result";
import { PublishedSlots, useTaskAnswer, useClassroomChecks, useRecordingLesson, useSlot, useTaskRole, type AnswerWriteMeta } from "./store";
import { AiTalk } from "../ai/AiTalk";
import { SpeakingFeedback, speechAnnotation } from "../ai/SpeakingFeedback";
import { transcribe } from "../ai/audio";
import { fixSpeech } from "@/lib/ai/actions";
import { readableSpeechText, speechRemarks, type SpeechReport } from "@/lib/ai/speech-review";
import { wordDiff } from "@/lib/ai/diff";
import { formattedMarkLines, inlineHtml, richHtml } from "@/lib/tasks/rich-html";
export { inlineHtml };

export type TaskData = { id: string; type: TaskType; title: string; content: string; options: TaskOptions };
type Mark = "ok" | "bad" | "spell" | "alt" | undefined;

type Try = { v: string; ok: boolean };

/** Попытки ученика у поля — в самом уроке, у учителя и у ученика (в конструкторе их нет: там ещё нечего показывать).
 *  Ученик видит свои попытки и комментарий учителя, но не правильный ответ и не поле комментария.
 *  Три точки вертикально рядом с ответом: серые — попыток нет, красная — неверная, зелёная — верная.
 *  Нажать — какие варианты ученик вводил по очереди и комментарий учителя к этому ответу (его видит ученик). */
function Tries({ hist = [], answer, tid, k, noKey, comment, gapIndex, option, wrong }: {
  option?: number; wrong?: boolean;
  gapIndex?: number;
  hist?: Try[]; answer: string; tid: string; k: string; noKey?: boolean; comment?: { label: string; answered: boolean };
}) {
  const { t, lang } = useT();
  const role = useTaskRole();
  const renderFlag = useContext(DifficultyContext);
  const flag = gapIndex === undefined ? null : renderFlag?.(gapIndex, true, option);
  const [editing, setEditing] = useState(false);
  const key = useKey();
  const discussion = useContext(HomeworkDiscussionContext);
  const [notes, setNotes] = useSlot<Record<string, string>>(tid, "gnotes", {});
  const thread = discussion && option === undefined;
  const note = thread ? "" : notes[k] ?? "";
  const [open, setOpenRaw] = useState(false);
  const [draft, setDraft] = useState(note);
  const box = useRef<HTMLSpanElement>(null);
  // окно — поверх страницы (карточка задания обрезает всё, что выходит за её край)
  const setOpen = (v: boolean) => {
    setEditing(false);
    setOpenRaw(v);
  };
  useLayoutEffect(() => {
    const anchor = box.current;
    const pop = anchor?.querySelector<HTMLElement>(".tk-tries-pop");
    if (!open || !anchor || !pop) return;
    // Scrolling a field into view (including mobile keyboard focus) must
    // reposition its menu, not dismiss it between the two clicks.
    const fit = () => {
      const r = anchor.getBoundingClientRect();
      const above = r.top - 14, below = innerHeight - r.bottom - 14;
      const up = below < pop.scrollHeight && above > below;
      pop.style.maxHeight = Math.max(80, up ? above : below) + "px";
      pop.style.left = Math.max(8, Math.min(r.left - 16, innerWidth - pop.offsetWidth - 8)) + "px";
      pop.style.top = (up ? r.top - pop.offsetHeight - 6 : r.bottom + 6) + "px";
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(pop);
    window.addEventListener("scroll", fit, true);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", fit, true);
      window.removeEventListener("resize", fit);
    };
  }, [open, editing]);
  useEffect(() => { if (!open) setDraft(note); }, [note, open]);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => {
      if (!box.current || box.current.contains(e.target as Node)) return;
      box.current.querySelector("textarea")?.blur();
      setOpen(false);
    };
    document.addEventListener("mousedown", off);
    return () => document.removeEventListener("mousedown", off);
  }, [open]);
  const save = () => { const v = draft.trim(); if (v !== note) setNotes((n) => { const x = { ...n }; if (v) x[k] = v; else delete x[k]; return x; }); };
  // конструктор: точек нет; правильный ответ всплывает зелёным словом при наведении на сам пропуск (data-ans),
  // а у перефраза он показан строкой под заданием — рядом с полем ничего не дублируем
  if (role === "guest") return null;
  const student = role === "student";
  const dots = hist.length <= 3 ? hist : [hist[0], hist[1], hist[hist.length - 1]];
  const gapMenu = gapIndex !== undefined && !thread;
  const attempts = hist.map((h, i) => (
    <span key={i} className={h.ok ? "ok" : "bad"}>{t("tk.tryN", { n: i + 1 })}: {h.v} {h.ok ? "✓" : "✗"}</span>
  ));
  const history = <>
    {key && !student && !noKey && <span className="tk-tries-ans">✓ {answer}</span>}
    {student && hist.length > 0 && <b className="small">{t("tk.myTries")}</b>}
    {attempts.length ? (gapMenu ? <span className="tk-attempts">{attempts}</span> : attempts)
      : <span className="muted">{t("tk.noTries")}</span>}
  </>;
  if (thread && comment) return <HomeworkThread flag={flag} index={gapIndex} taskId={tid} row={k} legacy={notes[k]} {...comment}
    attempts={{ dots: dots.map(({ ok }) => ok), history: <div className="hw-attempt-history">{history}</div> }} />;
  // ученик видит свои точки, если уже отвечал или учитель оставил комментарий
  if (student && !hist.length && !note) return null;
  if (option !== undefined && !note && (!flag || (!wrong && !flag.marked))) return null;
  const title = option === undefined ? t("tk.tries") : (lang === "en" ? "Option " : "Вариант ") + String.fromCharCode(65 + option);
  return (
    <span ref={box} className={gapMenu ? "tk-tries tk-gap-menu" : "tk-tries"} onKeyDown={e => {
      if (open && e.key === "Escape") {
        e.stopPropagation();
        box.current?.querySelector("button")?.focus({ preventScroll: true });
        setOpen(false);
      }
    }}>
      <button type="button" className={`tk-tries-dots ${note ? "noted" : ""}`} aria-expanded={open}
        data-option={option} data-difficulty={flag ? gapIndex : undefined} data-marked={flag?.marked} aria-invalid={flag?.failed}
        aria-label={flag?.marked ? title + " · " + (lang === "en" ? "Difficulty marked" : "Отмечено затруднение") : title} title={title} onClick={() => setOpen(!open)}>
        {option !== undefined ? <i className={wrong ? "bad" : ""} /> : [0, 1, 2].map((i) => <i key={i} className={dots[i] ? (dots[i].ok ? "ok" : "bad") : ""} />)}
        {flag?.marked && <svg className="tk-flag-badge" aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" stroke="currentColor" strokeWidth="1.6">
          <path d="M4 18V3q3-2 6 0t6 0v9q-3 2-6 0t-6 0" /></svg>}
      </button>
      {open && (
        <span className="tk-tries-pop on" style={{ position: "fixed" }}>
          {gapMenu && !student && <b>{title}</b>}
          {option === undefined && history}
          {!thread && (student ? note && <span className="tk-gnote-box"><b className="small">{t("tk.noteFromTeacher")}</b><span className="tk-gnote-txt">{note}</span></span> : <>
            {flag && <button type="button" className="tk-comment-toggle" aria-expanded={editing} onClick={() => setEditing(!editing)}>
              {note ? (lang === "en" ? "Edit comment" : "Изменить комментарий") : (lang === "en" ? "Add comment" : "Добавить комментарий")} <span aria-hidden="true">{editing ? "⌃" : "⌄"}</span>
            </button>}
            {flag && !editing ? note && <span className="tk-gnote-txt">{note}</span> : <>
              <textarea autoFocus={!!flag} className="tk-tries-note" rows={2} value={draft} placeholder={t("tk.notePh")} aria-label={t("tk.notePh")}
                onChange={(e) => setDraft(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); setOpen(false); } }} />
              <span className="small muted">{t("tk.noteHint")}</span>
            </>}
            {(option === undefined || wrong || flag?.marked) && flag?.control}
          </>)}
        </span>
      )}
    </span>
  );
}

/** Общая логика проверки: «сразу» (до 3 попыток) или кнопкой «Проверить». */
function useChecker(o: TaskOptions, task: TaskData) {
  const id = task.id;
  const answer = useTaskAnswer(id);
  const closed = useClassroomChecks() ? closedSnapshot(task, answer) : undefined;
  const instant = (o.checkMode ?? "button") === "instant";
  // учитель подставил ответ за ученика — это не попытка ученика: в точки и счётчик попыток не идёт
  const homework = useContext(HomeworkDiscussionContext);
  const byTeacher = useTaskRole() === "teacher";
  const [checked, setChecked] = useSlot(id, "checked", false);
  const [tries, setTries] = useSlot<Record<string, number>>(id, "tries", {});
  const bump = (k: string) => !byTeacher && setTries((t) => ({ ...t, [k]: (t[k] ?? 0) + 1 }));
  const reveal = (k: string) => !o.noreveal && (tries[k] ?? 0) >= 3;
  // история попыток по каждому полю: что ученик отвечал и верно ли (учитель видит её по точкам у поля)
  const [hist, setHist] = useSlot<Record<string, Try[]>>(id, "hist", {});
  const record = (k: string, v: string, ok: boolean) => {
    if (!v.trim() || byTeacher) return;
    setHist((h) => { const a = h[k] ?? []; if (a.length && a[a.length - 1].v === v) return h; return { ...h, [k]: [...a, { v, ok }].slice(-10) }; });
  };
  // в этом поле ученик ошибался (была красная попытка) — для «Разобрать ошибки», даже если потом исправил
  const wasWrong = (k: string) => (hist[k] ?? []).some((h) => !h.ok);
  return { id, closed, locked: !!closed && checked, showSolutions: !!homework && checked === true && !instant && !o.noreveal, instant, checked: instant || checked, setChecked, tries, bump, reveal, hist, record, wasWrong, reset: () => { setChecked(false); setTries({}); setHist({}); } };
}

export function Solution({ text, skipped, number }: { text: string; skipped: boolean; number?: number }) {
  const { lang } = useT();
  const label = skipped ? lang === "en" ? "Skipped" : "Пропущено" : lang === "en" ? "Correct answer" : "Верный ответ";
  return <span className="hw-solution"><b>{number ? number + ". " : ""}{label}</b> · {text}</span>;
}

function CheckBar({ ck, errors, total, onReset, onCheck, checkMeta, resetMode, resetHint }: { ck: ReturnType<typeof useChecker>; errors: number; total: number; onReset: () => void; onCheck?: () => void; checkMeta?: AnswerWriteMeta; resetMode?: "all" | "external"; resetHint?: string }) {
  const { t, lang } = useT();
  const role = useTaskRole();
  const reward = useHomeworkReward();
  if (ck.instant) return null; // в режиме «сразу» каждое поле проверяется само
  if (role === "teacher")
    return ck.checked ? <div className="tk-bar"><span className={`small font-semibold ${errors ? "text-bad" : "text-ok"}`}>{errors ? t("tk.right", { n: total - errors, total }) : `✓ ${t("tk.allRight")}`}</span></div> : null;
  return (
    <div className="tk-bar">
      {!ck.checked ? (
        <button type="button" className="btn primary sm" onClick={(event) => {
          const from = event.currentTarget.getBoundingClientRect();
          ck.setChecked(true, ck.closed ? { closedAnswers: { ...ck.closed, ...checkMeta?.closedAnswers } } : checkMeta);
          if (!ck.closed) onCheck?.();
          if (role === "student") reward?.celebrate({ key: ck.id, from, kind: rewardFromCheck(errors, total, ck.hist) });
        }}>{t("tk.check")}</button>
      ) : (
        <>
          <span className={`small font-semibold ${errors ? "text-bad" : "text-ok"}`}>
            {errors ? `${t("tk.right", { n: total - errors, total })} · ${t("tk.mistakesHelp")}` : `✓ ${t("tk.allRight")}`}
          </span>
          {ck.closed ? <span className="small muted">{lang === "ru" ? "Ответ сохранён. Для повтора начните новую попытку." : "Answer saved. Start a new attempt to try again."}</span> : resetMode === "external" ? resetHint && <span className="small muted">{resetHint}</span> :
            (errors > 0 || resetMode === "all") && <button type="button" className="btn secondary sm" onClick={() => { onReset(); ck.setChecked(false); }}>
              {resetMode === "all" ? (lang === "ru" ? "Решить весь тест заново" : "Restart the entire test") : t("tk.resetErrors")}
            </button>}
        </>
      )}
    </div>
  );
}

export const Num = ({ i, o }: { i: number; o: TaskOptions }) => (o.nonum ? null : <span className="tk-n">{i + 1}.</span>);

/** Режим «ответы» у учителя (урок, конструктор, редактор): правильный ответ виден заранее. Ученику — никогда. */
export const KeyCtx = createContext(false);
/** «Только ошибки»: строки с ошибкой, без ответа и засчитанные преподавателем. Точный ключ без ошибки скрыт. */
export const ErrOnlyCtx = createContext<boolean | null>(null);

// ErrCard mounts on entering review. Keep only the initial row mask for the
// student: checking, typing or resetting must not remove the field being edited.
function useReviewRows<T>(items: T[], include: (item: T, index: number) => boolean) {
  const filtered = useContext(ErrOnlyCtx);
  const role = useTaskRole();
  const [initial] = useState(() => filtered !== null && role === "student" ? items.map(include) : null);
  return (i: number) => !filtered || (initial?.[i] ?? include(items[i], i));
}
function useKey() { const on = useContext(KeyCtx); const role = useTaskRole(); return on && role !== "student"; }
function Key({ text, pre = "✓", mode = "inline" }: { text: string; pre?: string; mode?: "inline" | "pop" | "block" }) {
  const on = useKey();
  if (!on || !text) return null;
  if (mode === "pop") return <span className="tk-key-dot" tabIndex={0} aria-label={`${pre} ${text}`}><i /><i /><i /><span className="tk-key-pop">{text}</span></span>;
  if (mode === "block") return <span className="tk-key-line">✓ {text}</span>;
  return <span className="tk-key-hint">{pre} {text}</span>;
}

/** Выпадающий список пропуска — свой, а не системный: у учителя правильный вариант подсвечен зелёным прямо в списке. */
function visibleFrame(anchor: HTMLElement) {
  let left = 12;
  let top = 12;
  let right = document.documentElement.clientWidth - 12;
  let bottom = window.innerHeight - 12;
  const tighten = (box: DOMRect, pad = 8) => {
    if (box.width < 200 || box.height < 80) return;
    left = Math.max(left, box.left + pad);
    top = Math.max(top, box.top + pad);
    right = Math.min(right, box.right - pad);
    bottom = Math.min(bottom, box.bottom - pad);
  };
  const card = anchor.closest("article.tk, main.cls-main");
  if (card) tighten(card.getBoundingClientRect());
  let node = anchor.parentElement;
  while (node && node !== document.body) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|hidden|clip)/.test(style.overflow + style.overflowX + style.overflowY)) tighten(node.getBoundingClientRect());
    node = node.parentElement;
  }
  return { left, top, right: Math.max(left + 160, right), bottom: Math.max(top + 80, bottom) };
}

export function Drop({ disabled, value, options, answers = [], onChange, mark, label }: { disabled?: boolean; value: string; options: string[]; answers?: string[]; onChange: (v: string) => void; mark?: string; label: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const key = useKey();
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", h); document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const menu = pop.current;
      const anchor = box.current?.querySelector("button") ?? box.current;
      if (!menu || !anchor) return;
      const bounds = visibleFrame(anchor);
      const width = Math.min(440, bounds.right - bounds.left);
      const anchorBox = anchor.getBoundingClientRect();
      menu.style.position = "fixed";
      menu.style.width = "max-content";
      menu.style.maxWidth = `${width}px`;
      menu.style.left = `${anchorBox.left}px`;
      menu.style.top = `${anchorBox.bottom + 6}px`;
      let rect = menu.getBoundingClientRect();
      if (rect.width > width + 1) menu.style.width = `${width}px`;
      rect = menu.getBoundingClientRect();
      let left = anchorBox.left;
      if (rect.right > bounds.right) left -= rect.right - bounds.right;
      if (left < bounds.left) left = bounds.left;
      menu.style.left = `${left}px`;
      rect = menu.getBoundingClientRect();
      const roomBelow = bounds.bottom - (anchorBox.bottom + 6);
      const roomAbove = anchorBox.top - 6 - bounds.top;
      const openUp = roomBelow < Math.min(rect.height, 120) && roomAbove > roomBelow;
      menu.style.maxHeight = `${Math.max(80, Math.min(260, openUp ? roomAbove : Math.max(roomBelow, 80)))}px`;
      menu.style.top = `${openUp ? Math.max(bounds.top, anchorBox.top - 6 - menu.getBoundingClientRect().height) : anchorBox.bottom + 6}px`;
    };
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); document.removeEventListener("scroll", place, true); };
  }, [open, options]);
  return (
    <span className="tk-dd" ref={box}>
      <button disabled={disabled} type="button" className={`tk-sel ${mark ?? ""} ${value ? "full" : ""}`} aria-haspopup="listbox" aria-expanded={open} aria-label={label} data-ans={key ? answers.join(" / ") : undefined} onClick={() => setOpen((x) => !x)}>
        {value && <span className="grow">{value}</span>}<Icon name="chevd" size="sm" />
      </button>
      {!disabled && open && (
        <span className="tk-dd-pop" role="listbox" ref={pop}>
          {options.map((x) => (
            <button key={x} type="button" role="option" aria-selected={value === x} className={`tk-dd-opt ${value === x ? "on" : ""} ${key && answers.includes(x) ? "right" : ""}`} onClick={() => { onChange(x); setOpen(false); }}>{x}</button>
          ))}
        </span>
      )}
    </span>
  );
}

// ───────── Пропуски / выбор из списка ─────────
// A match on a carried draft is feedback on that value only. It neither
// submits the attempt nor marks a teacher correction as an accepted answer.
function useRevisionMatch(task: TaskData) {
  const [matches] = useSlot<Record<string, unknown>>(task.id, "revisionMatches", {});
  return (id: number | string, value: unknown) => !!task.options.previousCardId && value != null &&
    matches?.[id] != null && JSON.stringify(matches[id]) === JSON.stringify(value);
}

function Gaps({ task, kind }: { task: TaskData; kind: "gap" | "dropdown" }) {
  const revisionMatch = useRevisionMatch(task);
  const { t } = useT();
  const o = task.options;
  const p = useMemo(() => parse(task.type, task.content), [task.type, task.content]);
  const drag = kind === "gap" && (task.type === "drag" || o.mode === "drag");
  const ck = useChecker(o, task);
  const role = useTaskRole();
  const typed = typedGap(task);
  const protectedGap = useClassroomChecks() && typed;
  const saved = useTaskAnswer(task.id);
  const legacy = (k: string) => protectedGap && legacyGapCheck(task, saved, k);
  const matches = (k: string, value: string, answers: string[]) =>
    typed ? typedGapMatches(value, answers, legacy(k)) : same(value, answers);
  const [val, setVal] = useSlot<Record<string, string>>(task.id, "val", {});
  const [pick, setPick] = useState<GapDragTile | null>(null);
  const visible = useReviewRows(p.kind === "gaps" ? p.lines : [], (line, i) =>
    line.some((s, si) => s.t === "gap" && (!matches(`${i}:${si}`, val[`${i}:${si}`] ?? "", s.answers) || ck.wasWrong(`${i}:${si}`))));
  const key = useKey(); // учителю правильный ответ всплывает зелёным словом при наведении на пропуск
  if (p.kind !== "gaps") return null;
  const groups = series(p.lines.map((l, i) => ({ l, i })), o.split ? (o.seriesSize ?? 5) : undefined);
  const gapKeys: { k: string; s: Extract<Seg, { t: "gap" }> }[] = [];
  p.lines.forEach((l, li) => l.forEach((s, si) => s.t === "gap" && gapKeys.push({ k: `${li}:${si}`, s })));
  const gapNumbers = new Map(gapKeys.map(({ k }, index) => [k, index + 1]));
  const markOf = (k: string, s: Extract<Seg, { t: "gap" }>): Mark => {
    const v = val[k];
    if (!v || (typed && !v.trim()) || (!ck.checked && !final(k) && !(revisionMatch(k, v) && matches(k, v, s.answers)))) return undefined;
    return matches(k, v, s.answers) ? "ok" : "bad";
  };
  const errors = gapKeys.filter(({ k, s }) => !matches(k, val[k] ?? "", s.answers)).length;
  const ansOf = (k: string) => gapKeys.find((x) => x.k === k)?.s.answers ?? [];
  const set = (k: string, v: string) => { setVal((x) => ({ ...x, [k]: v })); if (ck.instant && v) { ck.bump(k); ck.record(k, v, same(v, ansOf(k))); } };
  const final = (k: string) => protectedGap && finalGap(ck.hist[k], val[k], ansOf(k), !ck.instant && ck.checked, legacy(k));
  const recordAll = () => gapKeys.forEach(({ k, s }) => val[k] && ck.record(k, val[k], matches(k, val[k], s.answers)));

  return (
    <div className="flex flex-col gap-4">
      {groups.map((g, gi) => {
        const bank = shuffle(g.flatMap(({ l }) => l.flatMap((s) => (s.t === "gap" ? [s.answers[0]] : []))), task.id + gi);
        const used = occupiedDragTiles(bank, g.flatMap(({ l, i }) => l.flatMap((s, si) => s.t === "gap" ? [val[`${i}:${si}`] ?? ""] : [])));
        const pickedWord = availableDragWord(pick, task.id, gi, bank, used);
        const place = (k: string, tile: GapDragTile | null) => {
          const word = availableDragWord(tile, task.id, gi, bank, used);
          if (word !== undefined && val[k] !== word) set(k, word);
        };
        return (
          <div key={gi} className={groups.length > 1 ? "tk-series" : ""}>
            {groups.length > 1 && <div className="small mb-2 font-semibold text-text3">{t("tk.series", { n: gi + 1 })}</div>}
            {drag && (
              <div className="tk-bank">
                {bank.map((w, wi) => {
                  const tile = { taskId: task.id, series: gi, index: wi, word: w };
                  const selected = pickedWord !== undefined && pick?.index === wi;
                  return (
                    <button key={wi} type="button" className={`tk-chip ${selected ? "on" : ""}`} disabled={ck.locked || used.has(wi)} aria-pressed={selected}
                      onClick={() => setPick(selected ? null : tile)}
                      draggable={!ck.locked && !used.has(wi)} onDragStart={(e) => {
                        if (used.has(wi)) { e.preventDefault(); return; }
                        e.dataTransfer.setData(GAP_DRAG_TILE_TYPE, JSON.stringify(tile));
                        e.dataTransfer.effectAllowed = "move";
                      }}>{w}</button>
                  );
                })}
              </div>
            )}
            <ol className="tk-lines">
              {g.filter(({ i }) => visible(i)).map(({ l, i }) => (
                <li key={i}>
                  <Num i={i} o={o} />
                  <div className="min-w-0">
                    {l.map((s, si) => {
                      if (s.t === "text") return <Inl key={si} text={s.v} />;
                      const k = `${i}:${si}`;
                      const m = markOf(k, s);
                      const shown = ck.reveal(k) && m === "bad";
                      return (
                        <span key={si} className="tk-gapw" data-ans={key && kind !== "dropdown" && !drag ? s.answers.join(" / ") : undefined}>
                          {kind === "dropdown" ? (
                            <Drop disabled={ck.locked} value={val[k] ?? ""} options={s.options!} answers={s.answers} onChange={(v) => set(k, v)} mark={m} label={`gap ${i + 1}`} />
                          ) : drag ? (
                            <button disabled={ck.locked} type="button" data-ans={key ? s.answers.join(" / ") : undefined} className={`tk-slot ${m ?? ""} ${val[k] ? "full" : ""}`}
                              aria-label={`gap ${gapNumbers.get(k)}${val[k] ? `: ${val[k]}` : ""}`}
                              onClick={() => {
                                if (pick) { place(k, pick); setPick(null); } else set(k, "");
                              }}
                              onDragOver={(e) => {
                                if (e.dataTransfer.types.includes(GAP_DRAG_TILE_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }
                              }} onDrop={(e) => {
                                e.preventDefault();
                                place(k, parseGapDragTile(e.dataTransfer.getData(GAP_DRAG_TILE_TYPE)));
                                setPick(null);
                              }}>
                              {val[k] || " "}
                            </button>
                          ) : <>
                            <AnswerInput readOnly={protectedGap && ((!ck.instant && ck.checked) || final(k))} data-revision-field={k} className={`tk-gap ${m ?? ""}`} value={val[k] ?? ""} size={Math.max(4, Math.max((s.answers[0] ?? "").length, (val[k] ?? "").length) + 1)}
                              onAnswer={(value) => setVal((x) => ({ ...x, [k]: value }))} onBlur={(e) => { if (ck.instant && e.target.value.trim()) { if (protectedGap) { if (role === "student" && !final(k)) setVal(v => v, { gapField: k }); return; } ck.bump(k); ck.record(k, e.target.value, typedGapMatches(e.target.value, s.answers)); } }}
                              aria-label={`gap ${i + 1}`} />
                            {s.hint && <span className="tk-hint" title={t("tk.baseWord")}>{s.hint}</span>}
                            {shown && <span className="tk-ans">{s.answers[0]}</span>}
                          </>}
                          {ck.showSolutions && s.answers.length > 0 && !matches(k, val[k] ?? "", s.answers) &&
                            <Solution skipped={!val[k]?.trim()} text={s.answers.join(" / ")} />}
                          <Tries gapIndex={gapNumbers.get(k)! - 1} hist={ck.hist[k]} answer={s.answers.join(" / ")} tid={task.id} k={k}
                            comment={{ label: t("tk.gapComment", { n: gapNumbers.get(k)! }), answered: !!val[k]?.trim() }} />
                        </span>
                      );
                    })}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        );
      })}
      <CheckBar ck={ck} errors={errors} total={gapKeys.length}
        checkMeta={protectedGap ? { gapValues: val } : undefined}
        resetMode={protectedGap && gapKeys.every(({ k }) => final(k)) ? "external" : undefined}
        onCheck={protectedGap ? undefined : recordAll} onReset={() => !protectedGap && setVal((v) => Object.fromEntries(Object.entries(v).filter(([k]) => { const g = gapKeys.find((x) => x.k === k); return g && matches(k, v[k], g.s.answers); })))} />
    </div>
  );
}

// ───────── Найди и исправь ошибку (два шага) ─────────
function Errors({ task }: { task: TaskData }) {
  const { t } = useT();
  const o = task.options;
  const p = useMemo(() => parse("errors", task.content), [task.content]);
  const ck = useChecker(o, task);
  const [found, setFound] = useSlot<Record<number, boolean>>(task.id, "found", {});
  const [miss, setMiss] = useSlot<Record<string, boolean>>(task.id, "miss", {});
  const [fix, setFix] = useSlot<Record<number, string>>(task.id, "fix", {});
  const revisionMatch = useRevisionMatch(task);
  const keyE = useKey();
  const role = useTaskRole();
  const visible = useReviewRows(p.kind === "gaps" ? p.lines : [], (line, i) => {
    const gap = line.find((s) => s.t === "gap");
    return !!gap && (!found[i] || !same(fix[i] ?? "", gap.answers) || ck.wasWrong(String(i)));
  });
  if (p.kind !== "gaps") return null;
  const errors = p.lines.filter((l, i) => { const g = l.find((s) => s.t === "gap") as Extract<Seg, { t: "gap" }> | undefined; return !g || !found[i] || !same(fix[i] ?? "", g.answers); }).length;
  return (
    <div className="flex flex-col gap-3">
      <p className="hint m-0">{t("tk.errorsHint")}</p>
      <ol className="tk-lines">
        {p.lines.map((l, i) => {
          if (!visible(i)) return null;
          return (
          <li key={i}>
            {!found[i] && <DifficultySlot index={i} />}<Num i={i} o={o} />
            <div className="min-w-0">
              {l.map((s, si) => {
                if (s.t === "text")
                  return s.v.split(/(\s+)/).map((w, wi) => (/^\s+$/.test(w) || !w ? w : (
                    <span key={`${si}-${wi}`} className={`tk-word ${miss[`${i}:${si}:${wi}`] ? "bad" : ""}`} onClick={() => !ck.locked && !found[i] && setMiss((m) => ({ ...m, [`${i}:${si}:${wi}`]: true }))}>{w}</span>
                  )));
                const wrong = s.options!.find((x) => !s.answers.includes(x)) ?? s.options![0];
                // учителю: слово с ошибкой подсвечено, а как правильно — всплывает при наведении (без точек, их легко принять за попытки)
                if (!found[i]) return <span key={si} className="tk-gapw" data-ans={keyE ? `→ ${s.answers[0]}` : undefined}><span className={`tk-word ${keyE ? "tk-key-err" : ""}`} onClick={() => !ck.locked && setFound((f) => ({ ...f, [i]: true }))}>{wrong}</span></span>;
                const m: Mark = (ck.checked || (revisionMatch(i, fix[i]) && same(fix[i], s.answers))) && fix[i] ? (same(fix[i], s.answers) ? "ok" : "bad") : undefined;
                return (
                  <span key={si} className="tk-gapw">
                    <s className="text-bad">{wrong}</s>{" "}
                    <span className="tk-gapw" data-ans={keyE ? s.answers.join(" / ") : undefined}>
                      <AnswerInput readOnly={ck.locked} data-revision-field={String(i)} autoFocus={role === "student"} className={`tk-gap ${m ?? ""}`} value={fix[i] ?? ""} size={Math.max(4, (s.answers[0] ?? "").length + 1)} onAnswer={(value) => setFix((x) => ({ ...x, [i]: value }))}
                        onBlur={(e) => { if (ck.instant && e.target.value) { ck.bump(String(i)); ck.record(String(i), e.target.value, same(e.target.value, s.answers)); } }} aria-label="fix" />
                    </span>
                    {ck.reveal(String(i)) && m === "bad" && <span className="tk-ans">{s.answers[0]}</span>}
                    {/* точки попыток: сколько раз ученик исправлял и верно ли — как в остальных заданиях */}
                    <Tries gapIndex={i} hist={ck.hist[String(i)]} answer={s.answers.join(" / ")} tid={task.id} k={String(i)}
                      comment={{ label: t("tk.rowComment", { n: i + 1 }), answered: !!fix[i]?.trim() }} />
                  </span>
                );
              })}
              {!found[i] && <AnswerDiscussion taskId={task.id} row={String(i)} value={fix[i]} />}
            </div>
          </li>
          );
        })}
      </ol>
      <CheckBar ck={ck} errors={errors} total={p.lines.length} onReset={() => { setMiss({}); }}
        onCheck={() => p.lines.forEach((l, i) => { const g = l.find((x) => x.t === "gap") as Extract<Seg, { t: "gap" }> | undefined; if (g && found[i] && fix[i]) ck.record(String(i), fix[i], same(fix[i], g.answers)); })} />
    </div>
  );
}

// ───────── Выдели слова в тексте ─────────
// Инструмент работы с текстом: ученик нажимает на слова — они выделяются для него, повторное нажатие снимает. Правильных ответов нет.
// На уроке (MarkCtx): учитель по умолчанию работает со своими выделениями; выделения ученика смотрит по выбору
// (в группе — имя ученика у задания, на индивидуальном уроке — «Мои / Ученик»). «Показать ученикам» — ученики видят
// выделения учителя подчёркиванием его цвета, поверх своих. Цвета: 4 — у учителя и у ученика.
export type MarkMap = Record<string, number>; // слово → цвет
export type MarkLayer = {
  teacher: boolean; group: boolean; student: string; // student — чьи выделения смотрим (в группе — выбранный ученик, иначе пусто)
  mine: Record<string, MarkMap>; shown: string[]; setMine: (taskId: string, m: MarkMap) => void; toggleShown: (taskId: string) => void;
  view: Record<string, "mine" | "student">; setView: (taskId: string, v: "mine" | "student") => void; // индивидуальный урок: что смотрит учитель (не сбрасывается при смене секции)
  members?: { sid: string; name: string }[]; sid?: string; pick?: (taskId: string, sid: string) => void; // группа: переключатель «Мои / ученики» прямо у задания
};
export const MarkCtx = createContext<MarkLayer | null>(null);
export const MARK_COLORS = ["yellow", "green", "blue", "red"] as const;
let LAST_COLOR = 0; // выбранный цвет помним между заданиями и секциями
/** Старые выделения: список слов → всё жёлтым (0). */
export const markMap = (x: unknown): MarkMap => (Array.isArray(x) ? Object.fromEntries(x.map((i) => [String(i), 0])) : x && typeof x === "object" ? (x as MarkMap) : {});

function MarkWords({ task, content }: { task: TaskData; content?: string }) {
  const { t } = useT();
  const lines = useMemo(() => formattedMarkLines(content ?? task.content), [content, task.content]);
  const [sel, setSel] = useSlot<Record<number, boolean | number>>(task.id, "sel", {});
  const ctx = useContext(MarkCtx);
  const role = useTaskRole();
  const teacher = !!ctx?.teacher && role === "teacher";
  const view: "own" | "mine" | "student" = !teacher ? "own" : ctx!.group ? (ctx!.student ? "student" : "mine") : ctx!.view[task.id] ?? "mine";
  const [color, setColorS] = useState(LAST_COLOR);
  const setColor = (c: number) => { LAST_COLOR = c; setColorS(c); };
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const dragRef = useRef(drag); dragRef.current = drag;
  const mine = useMemo(() => markMap(ctx?.mine[task.id]), [ctx?.mine, task.id]);
  // ученик: true из старых ответов — жёлтый; число — 1 + номер цвета
  const own = useMemo(() => Object.fromEntries(Object.entries(sel).filter(([, v]) => v).map(([k, v]) => [k, typeof v === "number" ? v - 1 : 0])) as MarkMap, [sel]);
  const shown = !!ctx?.shown.includes(task.id);
  const canEdit = view === "own" || view === "mine";
  const cur: MarkMap = view === "mine" ? mine : own;
  const put = (n: MarkMap) => {
    if (view === "mine") ctx!.setMine(task.id, n);
    else setSel(Object.fromEntries(Object.entries(n).map(([k, c]) => [k, c + 1])));
  };
  // фрагмент — соседние слова одного цвета
  const run = (i: number, M: MarkMap) => { const c = M[i]; const r = [i]; for (let k = i - 1; M[k] === c; k--) r.push(k); for (let k = i + 1; M[k] === c; k++) r.push(k); return r; };
  const tap = (i: number) => {
    if (!canEdit) return;
    const n = { ...cur };
    if (n[i] !== undefined && n[i] === color) run(i, n).forEach((k) => delete n[k]); // нажали на фрагмент этого цвета — снять
    else if (n[i] !== undefined) run(i, n).forEach((k) => { n[k] = color; }); // другого цвета — перекрасить
    else n[i] = color;
    put(n);
  };
  const range = (a: number, b: number) => {
    if (!canEdit) return;
    const lo = Math.min(a, b), hi = Math.max(a, b), n = { ...cur };
    const all = Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
    if (all.every((k) => n[k] === color)) all.forEach((k) => delete n[k]); else all.forEach((k) => { n[k] = color; });
    put(n);
  };
  useEffect(() => {
    if (!drag) return;
    const up = () => { const d = dragRef.current; setDrag(null); if (!d) return; if (d.from === d.to) tap(d.from); else range(d.from, d.to); };
    const cancel = () => setDrag(null);
    window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cancel);
    return () => { window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cancel); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag !== null]);
  const inDrag = (i: number) => !!drag && i >= Math.min(drag.from, drag.to) && i <= Math.max(drag.from, drag.to);
  // заливка — свои выделения (ученика или учителя); подчёркивание — выделения учителя, показанные ученику
  const layers = (i: number): { fill?: number; line?: number } => {
    if (view === "mine") return { fill: mine[i] };
    if (view === "student") return { fill: own[i], line: shown ? mine[i] : undefined };
    return { fill: own[i], line: shown ? mine[i] : undefined };
  };
  const cls = (l: { fill?: number; line?: number }) => `${l.fill !== undefined ? `on c${l.fill}` : ""} ${l.line !== undefined ? `tch t${l.line}` : ""}`;
  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const el = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest("[data-w]");
    const w = el ? Number(el.getAttribute("data-w")) : NaN;
    if (Number.isFinite(w) && w !== drag.to) setDrag({ ...drag, to: w });
  };
  const has = Object.keys(cur).length > 0;
  return (
    <div className="flex flex-col gap-3">
      <div className="tk-mkbar">
        {teacher && !ctx!.group && (
          <div className="seg" role="group" aria-label={t("tk.markView")}>
            <button type="button" aria-pressed={view === "mine"} onClick={() => ctx!.setView(task.id, "mine")}>{t("tk.markMine")}</button>
            <button type="button" aria-pressed={view === "student"} onClick={() => ctx!.setView(task.id, "student")}>{t("tk.markStudent", { name: ctx!.student })}</button>
          </div>
        )}
        {teacher && ctx!.group && ctx!.members?.length && ctx!.pick ? (
          <div className="seg" role="group" aria-label={t("tk.markView")}>
            <button type="button" aria-pressed={view === "mine"} onClick={() => ctx!.pick!(task.id, "")}>{t("tk.markMine")}</button>
            {ctx!.members.map((m) => <button key={m.sid} type="button" aria-pressed={ctx!.sid === m.sid} onClick={() => ctx!.pick!(task.id, m.sid)}>{m.name.split(" ")[0]}</button>)}
          </div>
        ) : teacher && ctx!.group && <span className="small muted">{view === "student" ? t("tk.markOf", { name: ctx!.student }) : t("tk.markMineHint")}</span>}
        {canEdit && (
          <span className="tk-mkcolors" role="radiogroup" aria-label={t("tk.markColor")}>
            {MARK_COLORS.map((c, ci) => <button key={c} type="button" role="radio" aria-checked={color === ci} aria-label={t(`tk.mc.${c}` as DictKey)} title={t(`tk.mc.${c}` as DictKey)} className={`tk-mkc c${ci} ${color === ci ? "on" : ""}`} onClick={() => setColor(ci)} />)}
          </span>
        )}
        {view === "mine" && <button type="button" className={`btn sm ${shown ? "primary" : "secondary"}`} disabled={!has && !shown} onClick={() => ctx!.toggleShown(task.id)}><Icon name={shown ? "eye" : "eyeoff"} size="sm" />{shown ? t(ctx!.group ? "tk.markShownAll" : "tk.markShown") : t(ctx!.group ? "tk.markShowAll" : "tk.markShow")}</button>}
        {canEdit && has && <button type="button" className="btn plain sm" onClick={() => put({})}>{view === "mine" ? t("tk.markClearMine") : t("tk.markClear")}</button>}
      </div>
      {!teacher && <p className="hint m-0">{t("tk.markFree")}{shown && Object.keys(mine).length ? ` ${t("tk.markTeacherOn")}` : ""}</p>}
      <div className={`tk-marktext ${canEdit ? "" : "ro"}`} onPointerMove={onMove}>
        {lines.map((line, li) => (
          <p key={li} className="m-0">
            {task.type === "mark" && <DifficultySlot index={li} />}
            {line.length === 0 ? "\u00a0" : line.map((x, k) => {
              const label = x.html ? <InlineMarkup html={x.html} /> : x.v;
              if (x.t === "x") {
                // промежуток внутри фрагмента закрашивается вместе со словами — фрагмент выглядит одной плашкой
                const a = line[k - 1], b = line[k + 1];
                if (a?.t !== "w" || b?.t !== "w") return <span key={k}>{label}</span>;
                const la = layers(a.i), lb = layers(b.i);
                const g = { fill: la.fill !== undefined && la.fill === lb.fill ? la.fill : undefined, line: la.line !== undefined && la.line === lb.line ? la.line : undefined };
                const c = `${cls(g)} ${inDrag(a.i) && inDrag(b.i) ? "drag" : ""}`.trim();
                return <span key={k} className={c ? `tk-mk-gap ${c}` : undefined}>{label}</span>;
              }
              const l = layers(x.i);
              return (
                <span key={k} data-w={x.i} role="button" tabIndex={0} aria-pressed={l.fill !== undefined || l.line !== undefined} className={`tk-mk ${cls(l)} ${inDrag(x.i) ? "drag" : ""}`}
                  onPointerDown={(e) => { if (!canEdit || e.button > 0) return; e.preventDefault(); setDrag({ from: x.i, to: x.i }); }}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); tap(x.i); } }}>{label}</span>
              );
            })}
          </p>
        ))}
      </div>
    </div>
  );
}

// ───────── Тест ─────────
export function TaskChoiceOption({ text, index, name, checked, onChange, multi, mark, right, showKey, disabled }: {
  text: string; index: number; name: string; checked: boolean; onChange: () => void;
  multi?: boolean; mark?: Mark; right?: boolean; showKey?: boolean; disabled?: boolean;
}) {
  return (
    <label data-right={right ? "1" : undefined} aria-disabled={disabled || undefined} style={disabled ? { cursor: "default" } : undefined} className={`tk-opt ${checked ? "sel" : ""} ${mark ?? ""} ${showKey && right ? "tk-right" : ""}`}>
      <input type={multi ? "checkbox" : "radio"} name={name} checked={checked} disabled={disabled} onChange={onChange} />
      <span>{String.fromCharCode(65 + index)}. {text}</span>
    </label>
  );
}

function Test({ task }: { task: TaskData }) {
  const revisionMatch = useRevisionMatch(task);
  const { lang } = useT();
  const role = useTaskRole();
  const recordingLesson = useRecordingLesson();
  const persistentStudent = role === "student" && !!recordingLesson;
  const homework = useContext(HomeworkDiscussionContext);
  const errorsOnly = useContext(ErrOnlyCtx);
  const o = task.options;
  const p = useMemo(() => parse("test", task.content), [task.content]);
  const ck = useChecker(o, task);
  const [ans, setAns] = useSlot<Record<number, number[]>>(task.id, "ans", {});
  const keyT = useKey();
  const { pass, notes, feedback } = useTestFeedback(task.id);
  const locked = !ck.instant && ck.checked;
  const revealCorrect = locked && !o.noreveal;
  const questions = p.kind === "test" ? p.qs : [];
  const ok = (qi: number) => [...(ans[qi] ?? [])].sort().join() === [...questions[qi].correct].sort().join();
  const visible = useReviewRows(questions, (_, i) => !ok(i) || (ck.tries[String(i)] ?? 0) >= 2);
  if (p.kind !== "test") return null;
  const errors = p.qs.filter((_, i) => !ok(i)).length;
  return (
    <div className="flex flex-col gap-4">
      {p.context && <p className="m-0 italic"><Inl text={p.context} /></p>}
      {p.qs.map((q, qi) => {
        if (!visible(qi)) return null;
        const multi = q.correct.length > 1 || o.multi;
        const questionFlag = feedback?.(qi);
        const marked = q.options.map((_, oi) => feedback?.(qi, true, oi).marked);
        const hasOption = marked.some(Boolean) || (ck.checked && ans[qi]?.some(oi => !q.correct.includes(oi)));
        return (
          <div key={qi} data-hw-item={qi + 1}>
            <div className={`mb-2 font-semibold${locked && !ok(qi) ? " text-bad" : ""}`}>{(!hasOption || questionFlag?.marked) && questionFlag?.control}<Num i={qi} o={o} /> <Inl text={q.q} /></div>
            <div className="flex flex-col gap-1.5">
              {q.options.map((op, oi) => {
                const sel = (ans[qi] ?? []).includes(oi);
                const m: Mark = (ck.checked || (revisionMatch(qi, ans[qi]) && ok(qi))) && sel ? (q.correct.includes(oi) ? "ok" : "bad") : revealCorrect && q.correct.includes(oi) ? "ok" : undefined;
                const noteKey = `test:${pass}:${qi}:${oi}`;
                const wrong = sel && m === "bad";
                return (
                  <div className="tk-option-row" key={oi}>
                    <TaskChoiceOption text={op} index={oi} name={`${task.id}-${qi}`} checked={sel} mark={m}
                    right={q.correct.includes(oi)} showKey={keyT} multi={multi} disabled={locked}
                    onChange={() => { if (locked) return; setAns((a) => ({ ...a, [qi]: multi ? (sel ? (a[qi] ?? []).filter((x) => x !== oi) : [...(a[qi] ?? []), oi]) : [oi] })); if (ck.instant) ck.bump(String(qi)); }} />
                    {((feedback && wrong) || marked[oi] || notes?.[noteKey]) &&
                      <Tries key={pass} tid={task.id} k={noteKey} option={oi}
                        gapIndex={qi} wrong={wrong} answer="" noKey />}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      <CheckBar ck={ck} errors={errors} total={p.qs.length} checkMeta={{ testAnswers: ans }}
        resetMode={persistentStudent || errorsOnly ? "external" : "all"}
        resetHint={persistentStudent ? (homework
          ? (lang === "ru" ? "Для новой тренировки нажми «Потренироваться» ниже. Проверенный ответ сохранится." : "Choose ‘Practise on my own’ below. Your checked answer is preserved.")
          : (lang === "ru" ? "Для нового прохода выбери «Решить заново» в панели задания." : "Choose ‘Do it again’ in the task toolbar for a new attempt.")) : undefined}
        onReset={() => setAns({})} />
    </div>
  );
}

// ───────── Верно / неверно ─────────
function TF({ task }: { task: TaskData }) {
  const revisionMatch = useRevisionMatch(task);
  const { t } = useT();
  const o = task.options;
  const p = useMemo(() => parse("tf", task.content), [task.content]);
  const ck = useChecker(o, task);
  const [ans, setAns] = useSlot<Record<number, string>>(task.id, "ans", {});
  const keyF = useKey();
  const visible = useReviewRows(p.kind === "tf" ? p.items : [], (item, i) =>
    ans[i] !== item.a || (ck.tries[String(i)] ?? 0) >= 2);
  if (p.kind !== "tf") return null;
  const opts: ["T" | "F" | "NS", string][] = [["T", t("tk.true")], ["F", t("tk.false")], ...(p.ns || o.ns ? [["NS", t("tk.ns")] as ["NS", string]] : [])];
  const errors = p.items.filter((it, i) => ans[i] !== it.a).length;
  return (
    <div className="flex flex-col gap-3">
      {p.items.map((it, i) => !visible(i) ? null : (
        <div key={i} className="tk-tf">
          <span className="grow"><DifficultySlot index={i} /><Num i={i} o={o} /> <Inl text={it.s} /></span>
          <div className="seg xs">
            {opts.map(([v, l]) => {
              const sel = ans[i] === v;
              const m: Mark = (ck.checked || (revisionMatch(i, ans[i]) && v === it.a)) && sel ? (v === it.a ? "ok" : "bad") : undefined;
              return <button key={v} disabled={ck.locked} type="button" aria-pressed={sel} className={`${m ? `tk-${m}` : ""} ${keyF && v === it.a ? "tk-right" : ""}`} onClick={() => { setAns((a) => ({ ...a, [i]: v })); if (ck.instant) ck.bump(String(i)); }}>{l}</button>;
            })}
          </div>
        </div>
      ))}
      <CheckBar ck={ck} errors={errors} total={p.items.length} onReset={() => setAns((a) => Object.fromEntries(Object.entries(a).filter(([k, v]) => p.items[+k].a === v)))} />
    </div>
  );
}

// ───────── Соедини пары ─────────
export const LINK_COLORS = ["#0A84FF", "#A55CF5", "#34C759", "#5AC8FA", "#5856D6", "#30B0C7", "#AF52DE", "#64D2FF"]; // без красного и оранжевого — их принимают за ошибку
function Pairs({ task }: { task: TaskData }) {
  const { t } = useT();
  const o = task.options;
  const p = useMemo(() => parse("pairs", task.content), [task.content]);
  const ck = useChecker(o, task);
  const [link, setLink] = useSlot<Record<number, number>>(task.id, "link", {}); // левый → индекс правого
  const [sel, setSel] = useState<number | null>(null);
  // учителю: навёл или нажал на левую карточку — её пара справа мягко подсвечивается зелёным (без текста-подсказки)
  const key = useKey();
  const [hov, setHov] = useState<number | null>(null);
  if (p.kind !== "pairs") return null;
  const hint = key ? sel ?? hov : null;
  const right = shuffle(p.pairs.map((_, i) => i), task.id);
  const usedR = new Map(Object.entries(link).map(([l, r]) => [r, +l]));
  const okPair = (l: number) => link[l] === l;
  const errors = p.pairs.filter((_, i) => !okPair(i)).length;
  const done = ck.checked ? p.pairs.map((_, i) => i).filter(okPair) : [];
  return (
    <div className="flex flex-col gap-3">
      <div className="tk-pairs">
        <div className="flex flex-col gap-2">
          {p.pairs.map((pr, i) => done.includes(i) ? null : (
            <DifficultyPair key={i} index={i}><button disabled={ck.locked} type="button" className={`tk-card ${sel === i ? "on" : ""} ${ck.checked && link[i] !== undefined && !okPair(i) ? "bad" : ""}`}
              style={link[i] !== undefined ? { boxShadow: `inset 4px 0 0 ${LINK_COLORS[i % 8]}` } : undefined}
              onMouseEnter={() => setHov(i)} onMouseLeave={() => setHov((h) => (h === i ? null : h))} onFocus={() => setHov(i)} onBlur={() => setHov((h) => (h === i ? null : h))}
              onClick={() => setSel(sel === i ? null : i)}>{pr[0]}</button></DifficultyPair>
          ))}
        </div>
        <div className="flex flex-col gap-2">
          {right.map((ri) => done.includes(ri) ? null : (
            <button disabled={ck.locked} key={ri} type="button" className={`tk-card ${hint === ri ? "keyhit" : ""}`}
              style={usedR.has(ri) ? { boxShadow: `inset 4px 0 0 ${LINK_COLORS[usedR.get(ri)! % 8]}` } : undefined}
              onClick={() => {
                if (sel === null) { if (usedR.has(ri)) setLink((x) => { const y = { ...x }; delete y[usedR.get(ri)!]; return y; }); return; }
                setLink((x) => { const y = Object.fromEntries(Object.entries(x).filter(([, r]) => r !== ri)); y[sel] = ri; return y; });
                if (ck.instant) ck.bump(String(sel));
                setSel(null);
              }}>{p.pairs[ri][1]}</button>
          ))}
        </div>
      </div>
      {done.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {done.map((i) => <div key={i} className="tk-done"><DifficultySlot index={i} />✓ {p.pairs[i][0]} — {p.pairs[i][1]}</div>)}
        </div>
      )}
      {!ck.checked && <p className="hint m-0">{t("tk.pairsHint")}</p>}
      <CheckBar ck={ck} errors={errors} total={p.pairs.length} onReset={() => setLink((x) => Object.fromEntries(Object.entries(x).filter(([l, r]) => +l === r)))} />
    </div>
  );
}

// ───────── Распредели по колонкам / слово к картинке ─────────
function Sort({ task, pictures }: { task: TaskData; pictures?: boolean }) {
  const { t } = useT();
  const o = task.options;
  const p = useMemo(() => parse(task.type, task.content), [task.type, task.content]);
  const ck = useChecker(o, task);
  const [place, setPlace] = useSlot<Record<string, number>>(task.id, "place", {});
  const [pick, setPick] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const key = useKey(); // учителю: нажать или навести на слово — нужная колонка подсвечивается зелёным
  const buckets: { name: string; words: string[]; pic?: string }[] = p.kind === "columns" ? p.cols.map((c) => ({ name: c.name, words: c.words })) : p.kind === "words" ? p.items.map((x, i) => ({ name: x.word, words: [x.word], pic: o.pics?.[i] })) : [];
  const sourceWords = buckets.flatMap(b => b.words);
  const all = shuffle(sourceWords, task.id);
  const truth = (w: string) => buckets.findIndex((b) => b.words.includes(w));
  const errors = all.filter((w) => place[w] !== truth(w)).length;
  return (
    <div className="flex flex-col gap-3">
      <div className="tk-bank">
        {all.filter((w) => place[w] === undefined).map((w) => (
          <DifficultyPair key={w} index={sourceWords.indexOf(w)}><button disabled={ck.locked} type="button" className={`tk-chip ${pick === w ? "on" : ""}`} onClick={() => setPick(pick === w ? null : w)}
            onMouseEnter={() => setHover(w)} onMouseLeave={() => setHover(null)}
            draggable={!ck.locked} onDragStart={(e) => e.dataTransfer.setData("text/plain", w)}>{w}</button></DifficultyPair>
        ))}
        {all.every((w) => place[w] !== undefined) && <span className="hint">{t("tk.allPlaced")}</span>}
      </div>
      <div className={pictures ? "tk-pics" : "tk-cols"}>
        {buckets.map((b, bi) => {
          const here = all.filter((w) => place[w] === bi);
          const drop = (w: string) => { if (ck.locked) return; setPlace((x) => ({ ...x, [w]: bi })); setPick(null); if (ck.instant) ck.bump(w); };
          return (
            <div key={bi} className={`tk-col ${key && (hover ?? pick) !== null && truth((hover ?? pick)!) === bi ? "keyhit" : ""}`} onClick={() => pick && drop(pick)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); drop(e.dataTransfer.getData("text/plain")); }}>
              {pictures ? (b.pic ? <img src={b.pic} alt="" className="tk-pic" /> : <div className="tk-pic empty"><Icon name="image" /></div>) : <div className="tk-colh">{b.name}</div>}
              {pictures && <Key text={b.name} />}
              <div className="flex min-h-[38px] flex-wrap gap-1.5">
                {here.map((w) => (
                  <DifficultyPair key={w} index={sourceWords.indexOf(w)}><button disabled={ck.locked} type="button" className={`tk-chip ${ck.checked ? (truth(w) === bi ? "ok" : "bad") : ""}`} onMouseEnter={() => setHover(w)} onMouseLeave={() => setHover(null)} onClick={(e) => { e.stopPropagation(); setPlace((x) => { const y = { ...x }; delete y[w]; return y; }); }}>{w}</button></DifficultyPair>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <CheckBar ck={ck} errors={errors} total={all.length} onReset={() => setPlace((x) => Object.fromEntries(Object.entries(x).filter(([w, b]) => truth(w) === b)))} />
    </div>
  );
}

// ───────── Собери предложение / слово из букв ─────────
/** Строка ответа, которая растёт по высоте: длинный ответ виден целиком (на телефоне конец не уходит за край). Enter — не перенос. */
export function GrowLine({ readOnly, value, onChange, onBlur, className, label, maxLength }: { readOnly?: boolean; value: string; onChange: (v: string) => void; onBlur?: (v: string) => void; className: string; label: string; maxLength?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const resize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  };
  useEffect(resize, [value]);
  return <AnswerTextarea readOnly={readOnly} ref={ref} rows={1} className={`${className} tk-grow`} value={value} aria-label={label} spellCheck={false} maxLength={maxLength}
    normalize={(v) => v.replace(/\n/g, " ")} onAnswer={onChange} onType={resize} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} onBlur={(e) => onBlur?.(e.target.value)} />;
}

function Build({ task, letters }: { task: TaskData; letters?: boolean }) {
  const { t } = useT();
  const o = task.options;
  const p = useMemo(() => parse(task.type, task.content), [task.type, task.content]);
  const ck = useChecker(o, task);
  const items = p.kind === "sentences" ? p.items.map((toks) => ({ toks, hint: "" })) : p.kind === "words" ? p.items.map((x) => ({ toks: x.word.split(""), hint: x.hint })) : [];
  const [built, setBuilt] = useSlot<Record<number, number[]>>(task.id, "built", {});
  const [left, setLeft] = useState(o.limitSec ?? 0);
  useEffect(() => {
    if (!letters || !o.limitSec || left <= 0) return;
    const id = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(id);
  }, [letters, o.limitSec, left]);
  const answer = (i: number) => (built[i] ?? []).map((k) => items[i].toks[k]).join(letters ? "" : " ");
  const right = (i: number) => (letters ? answer(i).toLowerCase() === items[i].toks.join("").toLowerCase() : same(answer(i), [items[i].toks.join(" ")]));
  const errors = items.filter((_, i) => !right(i)).length;
  // Собранное можно править до проверки: нажали на слово в строке — оно выбрано; нажали на другое слово — выбранное встаёт
  // перед ним; «в конец» — в конец; ещё раз на выбранное — слово уходит обратно вниз. На компьютере слова можно перетаскивать.
  const [sel, setSel] = useState<{ i: number; at: number } | null>(null);
  const [dragAt, setDragAt] = useState<{ i: number; at: number } | null>(null);
  const put = (i: number, nb: number[]) => {
    setBuilt((x) => ({ ...x, [i]: nb }));
    if (ck.instant && nb.length === items[i].toks.length) ck.bump(String(i));
  };
  const moveTo = (i: number, from: number, to: number) => {
    const b = [...(built[i] ?? [])];
    if (from === to || from < 0 || from >= b.length) return;
    const [v] = b.splice(from, 1);
    b.splice(to > from ? to - 1 : to, 0, v);
    put(i, b);
  };
  return (
    <div className="flex flex-col gap-4">
      {letters && o.limitSec ? <div className={`pill ${left > 0 ? "blue" : "red"} self-start`}><Icon name="clock" size="sm" />{left > 0 ? `0:${String(left).padStart(2, "0")}` : t("tk.timeUp")}</div> : null}
      {items.map((it, i) => {
        const order = shuffle(it.toks.map((_, k) => k), task.id + i);
        const b = built[i] ?? [];
        const m: Mark = ck.checked && b.length ? (right(i) ? "ok" : "bad") : undefined;
        const selAt = sel?.i === i ? sel.at : null;
        const tap = (bi: number) => {
          if (selAt === null) { setSel({ i, at: bi }); return; }
          if (selAt === bi) { put(i, b.filter((_, j) => j !== bi)); setSel(null); return; } // второй раз — убрать вниз
          moveTo(i, selAt, bi); setSel(null);
        };
        return (
          <div key={i} className="flex gap-2">
            <DifficultySlot index={i} /><Num i={i} o={o} />
            <div className="grow flex flex-col gap-2">
              {it.hint && <span className="small muted">{it.hint}</span>}
              <div className={`tk-build ${m ?? ""}`}>
                {b.length === 0 ? <span className="hint">{t("tk.tapWords")}</span> : b.map((k, bi) => (
                  <button disabled={ck.locked} key={bi} type="button" className={`tk-chip ${selAt === bi ? "sel" : ""} ${dragAt?.i === i && dragAt.at === bi ? "dragover" : ""}`} aria-pressed={selAt === bi}
                    draggable={!ck.locked} onDragStart={(e) => { e.dataTransfer.setData("text/plain", String(bi)); setSel(null); }}
                    onDragOver={(e) => { e.preventDefault(); setDragAt({ i, at: bi }); }} onDragLeave={() => setDragAt(null)}
                    onDrop={(e) => { e.preventDefault(); setDragAt(null); moveTo(i, Number(e.dataTransfer.getData("text/plain")), bi); }}
                    onClick={() => tap(bi)}>{it.toks[k]}</button>
                ))}
                {b.length > 0 && (selAt !== null || dragAt?.i === i) && (
                  <button disabled={ck.locked} type="button" className={`tk-chip tk-end ${dragAt?.i === i && dragAt.at === b.length ? "dragover" : ""}`}
                    onDragOver={(e) => { e.preventDefault(); setDragAt({ i, at: b.length }); }}
                    onDrop={(e) => { e.preventDefault(); setDragAt(null); moveTo(i, Number(e.dataTransfer.getData("text/plain")), b.length); }}
                    onClick={() => { if (selAt !== null) { moveTo(i, selAt, b.length); setSel(null); } }}>{t("tk.toEnd")}</button>
                )}
              </div>
              {selAt !== null && <span className="small muted">{t("tk.moveHint")}</span>}
              <div className="tk-bank">
                {order.map((k) => (
                  <button key={k} type="button" className="tk-chip" disabled={ck.locked || b.includes(k) || (letters && !!o.limitSec && left <= 0)}
                    onClick={() => {
                      // выбрано слово в строке — новое встаёт перед ним, иначе в конец
                      const nb = selAt !== null ? [...b.slice(0, selAt), k, ...b.slice(selAt)] : [...b, k];
                      if (selAt !== null) setSel(null);
                      put(i, nb);
                    }}>{it.toks[k]}</button>
                ))}
              </div>
              {ck.reveal(String(i)) && m === "bad" ? <span className="tk-ans self-start">{it.toks.join(letters ? "" : " ")}</span> : <Key text={it.toks.join(letters ? "" : " ")} mode="block" />}
            </div>
          </div>
        );
      })}
      <CheckBar ck={ck} errors={errors} total={items.length} onReset={() => setBuilt((x) => Object.fromEntries(Object.entries(x).filter(([k]) => right(+k))))} />
    </div>
  );
}

// ───────── Текст по порядку ─────────
// Закреплённые строки (options.fixed) стоят на своих местах и не перемешиваются; ученик двигает только остальные.
// В ответе хранится порядок свободных строк; старые ответы (все строки) приводятся к нему.
function Order({ task }: { task: TaskData }) {
  const { t } = useT();
  const o = task.options;
  const p = useMemo(() => parse("textorder", task.content), [task.content]);
  const items = p.kind === "lines" ? p.items : [];
  const fixed = new Set((o.fixed ?? []).filter((i) => i < items.length));
  const free = items.map((_, i) => i).filter((i) => !fixed.has(i));
  const [saved, setOrd] = useSlot<number[]>(task.id, "ord", () => shuffle(free, task.id));
  const freeOrd = [...saved.filter((v, k) => free.includes(v) && saved.indexOf(v) === k), ...free.filter((v) => !saved.includes(v))];
  let k = 0;
  const ord = items.map((_, i) => (fixed.has(i) ? i : freeOrd[k++]));
  const ck = useChecker(o, task);
  const [drag, setDrag] = useState<number | null>(null);
  // позиции — места в списке; двигаем только между свободными местами
  const move = (from: number, to: number) => {
    const a = free.indexOf(from), b = free.indexOf(to);
    if (a < 0 || b < 0 || a === b) return;
    const y = [...freeOrd]; const [v] = y.splice(a, 1); y.splice(b, 0, v); setOrd(y);
  };
  const near = (i: number, d: -1 | 1) => { const fi = free.indexOf(i) + d; return fi >= 0 && fi < free.length ? free[fi] : null; };
  const errors = free.filter((i) => ord[i] !== i).length;
  return (
    <div className="flex flex-col gap-2">
      {ord.map((v, i) => fixed.has(i) ? (
        <div key={`f${v}`} className="tk-row pinned" title={t("tk.fixedRow")}>
          <Icon name="pin" size="sm" className="text-text3" />
          <DifficultySlot index={v} /><span className="grow">{items[v]}</span>
          <span className="small text-text3">{t("tk.fixedRow")}</span>
        </div>
      ) : (
        <div key={v} className={`tk-row ${ck.checked ? (v === i ? "ok" : "bad") : ""}`} draggable={!ck.locked} onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }}>
          <Icon name="move" size="sm" className="text-text3" />
          <DifficultySlot index={v} /><span className="grow">{items[v]}</span><Key text={String(v + 1)} pre="№" />
          <button type="button" className="iconbtn" aria-label="up" disabled={ck.locked || near(i, -1) === null} onClick={() => move(i, near(i, -1)!)}>↑</button>
          <button type="button" className="iconbtn" aria-label="down" disabled={ck.locked || near(i, 1) === null} onClick={() => move(i, near(i, 1)!)}>↓</button>
        </div>
      ))}
      <p className="hint m-0">{t("tk.orderHint")}</p>
      <CheckBar ck={ck} errors={errors} total={free.length} checkMeta={{ closedAnswers: { ord: freeOrd } }} onReset={() => {}} />
    </div>
  );
}

function AnswerDiscussion({ taskId, row, value, label }: { taskId: string; row: string; value?: string; label?: string }) {
  const [notes] = useSlot<Record<string, string>>(taskId, "gnotes", {});
  return <HomeworkThread taskId={taskId} row={row} answered={!!value?.trim()} legacy={notes[row]} label={label} />;
}

// ───────── Перефразирование / перевод ─────────
function Arrow({ task }: { task: TaskData }) {
  const revisionMatch = useRevisionMatch(task);
  const { t } = useT();
  const o = task.options;
  const p = useMemo(() => parse(task.type, task.content), [task.type, task.content]);
  const ck = useChecker(o, task);
  const [val, setVal] = useSlot<Record<number, string>>(task.id, "val", {});
  const discussion = useContext(HomeworkDiscussionContext);
  const lessonId = discussion?.lessonId;
  const savedRows = discussion?.acceptedRows?.[task.id];
  const [localVerdicts, setLocalVerdicts] = useState<{
    lessonId: string; savedRows: typeof savedRows; rows: Record<number, { answer: string; accepted: boolean }>;
  }>();
  const [corrections] = useSlot<Record<string, string>>(task.id, "corrSent", {});
  const items = p.kind === "pairsArrow" ? p.items : [];
  const keyMatch = (index: number) => items[index].answers.length > 0 && same(val[index] ?? "", items[index].answers);
  const exerciseAccepted = !!discussion?.approved?.includes(task.id);
  const decisions = items.map((_, index) => {
    const answer = val[index] ?? "";
    const local = localVerdicts?.lessonId === lessonId && localVerdicts?.savedRows === savedRows ? localVerdicts?.rows[index] : undefined;
    const change = local?.answer === answer ? local : undefined;
    const accepted = change ? (change.accepted ? answer : null) : savedRows?.[index];
    return arrowRowDecision(answer, accepted, exerciseAccepted, discussion?.summaries[task.id]?.[index]?.correction);
  });
  const visible = useReviewRows(items, (item, i) => arrowErrorRowVisible({
    hasKey: item.answers.length > 0,
    filled: !!val[i]?.trim(),
    keyMatch: keyMatch(i),
    wasWrong: ck.wasWrong(String(i)),
    manuallyAccepted: decisions[i].manual,
    exerciseAccepted,
  }));
  if (p.kind !== "pairsArrow") return null;
  const recordVerdict = (index: number, accepted: boolean) => {
    if (!lessonId) return;
    setLocalVerdicts((previous) => ({
      lessonId, savedRows,
      rows: { ...(previous?.lessonId === lessonId && previous.savedRows === savedRows ? previous.rows : {}), [index]: { answer: val[index], accepted } },
    }));
  };
  const errors = p.items.filter((it, i) => it.answers.length && !keyMatch(i) && !decisions[i].approved).length;
  const skips = !!discussion && !ck.instant && ck.checked && arrowCheck(task, { checked: true, val }, items) === "skipped";
  const showCheckResult = !discussion || !ck.checked || errors > 0 || p.items.every((_, i) => keyMatch(i) || decisions[i].approved);
  return (
    <div className="flex flex-col gap-4">
      {p.items.map((it, i) => {
        if (!visible(i)) return null;
        const matched = keyMatch(i);
        const { manual, rejected, approved } = decisions[i];
        const countedAlternative = !matched && approved && (!!it.answers.length || manual);
        const m: Mark = rejected && !matched ? "bad" : countedAlternative ? "alt"
          : approved || (discussion && matched && (ck.checked || discussion.role === "teacher")) ? "ok"
          : (ck.checked || discussion?.role === "teacher") && val[i] && it.answers.length ? (matched ? "ok" : "bad") : undefined;
        const field = <span className="flex items-center gap-2">
          <GrowLine className={`input tk-line ${m ?? (matched && revisionMatch(i, val[i]) ? "ok" : "")}`} value={val[i] ?? ""} onChange={(v) => setVal((x) => ({ ...x, [i]: v }))}
            onBlur={(v) => { if (ck.instant && v) { ck.bump(String(i)); ck.record(String(i), v, same(v, it.answers)); } }} label={`answer ${i + 1}`} />
          <Tries gapIndex={i} hist={ck.hist[String(i)]} answer={it.answers.join(" / ")} tid={task.id} k={String(i)} noKey
            comment={{ label: t("tk.rowComment", { n: i + 1 }), answered: !!val[i]?.trim() }} />
        </span>;
        const reference = countedAlternative && it.answers.length > 0
          ? <div className="hw-key-slot"><b>{t("tk.keyAnswer")}</b><span>{it.answers.join(" / ")}</span></div>
          : ck.showSolutions && !approved && !matched && it.answers.length
          ? <Solution skipped={!val[i]?.trim()} text={it.answers.join(" / ")} />
          : (!discussion || m === "bad") && (ck.reveal(String(i)) && m === "bad"
          ? <span className="tk-ans">{it.answers[0]}</span> : <Key text={it.answers.join(" / ")} mode="block" />);
        return (
          <div key={i}>
            <div className="mb-1.5"><Num i={i} o={o} /> {it.q} {it.key && <span className="tk-hint tk-kw" title={t("tk.keyWord")}>{it.key}</span>}</div>
            {discussion ? field : <Fixable tid={task.id} k={String(i)} src={val[i] ?? ""} rows={2}>{field}</Fixable>}
            {discussion ? <HomeworkArrowReview key={`${lessonId}:${i}`} taskId={task.id} row={String(i)} answer={val[i] ?? ""} keyText={it.answers.join(" / ")} matched={matched} approved={approved}
              manuallyAccepted={manual} oldCorrection={corrections[i]} onVerdict={(accepted) => recordVerdict(i, accepted)}
              reference={reference} pending={!skips && ck.checked && m === "bad" && discussion.role === "student" ? <span className="small text-text2">{t("tk.teacherWillSee")}</span> : undefined} /> : <>
              {m === "bad" && <span className="small text-text2">{t("tk.teacherWillSee")}</span>}
              {reference}
            </>}
          </div>
        );
      })}
      {showCheckResult && <CheckBar ck={ck} errors={errors} total={p.items.filter((x) => x.answers.length).length} onCheck={() => p.items.forEach((it, i) => it.answers.length && val[i] && ck.record(String(i), val[i], same(val[i], it.answers)))} onReset={() => setVal((x) => Object.fromEntries(Object.entries(x).filter(([k, v]) => decisions[+k]?.approved || same(v, p.items[+k].answers))))} />}
    </div>
  );
}

// ───────── Диктант ─────────
const speak = (text: string) => {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-GB"; u.rate = 0.9;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
};
function Dictation({ task }: { task: TaskData }) {
  const { t } = useT();
  const o = task.options;
  const p = useMemo(() => parse("dictation", task.content), [task.content]);
  const ck = useChecker(o, task);
  const [val, setVal] = useSlot<Record<number, string>>(task.id, "val", {});
  if (p.kind !== "lines") return null;
  const grade = (i: number) => dictationGrade(val[i] ?? "", p.items[i]);
  const errors = p.items.filter((_, i) => grade(i) !== "exact").length;
  return (
    <div className="flex flex-col gap-3">
      {p.items.map((s, i) => {
        const g = ck.checked && val[i] ? grade(i) : undefined;
        return (
          <div key={i} className="flex items-center gap-2">
            <DifficultySlot index={i} /><Num i={i} o={o} />
            <button type="button" className="iconbtn" style={{ background: "var(--accent-bg)", color: "var(--accent)" }} onClick={() => speak(s)} aria-label={t("tk.listen")}><Icon name="sound" size="sm" /></button>
            <div className="grow">
              <GrowLine readOnly={ck.locked} className={`input tk-line ${g === "exact" ? "ok" : g === "spelling" ? "spell" : g === "wrong" ? "bad" : ""}`} value={val[i] ?? ""} onChange={(v) => setVal((x) => ({ ...x, [i]: v }))} onBlur={(v) => { if (ck.instant && v) ck.bump(String(i)); }} label={`sentence ${i + 1}`} />
              {g === "spelling" && <span className="small text-warn">{t("tk.spelling")}: {s}</span>}
              {g === "wrong" && ck.reveal(String(i)) ? <span className="tk-ans">{s}</span> : <Key text={s} mode="block" />}
            </div>
          </div>
        );
      })}
      <CheckBar ck={ck} errors={errors} total={p.items.length} onReset={() => setVal((x) => Object.fromEntries(Object.entries(x).filter(([k]) => grade(+k) === "exact")))} />
    </div>
  );
}

// ───────── Кроссворд ─────────
function CrosswordView({ task }: { task: TaskData }) {
  const { t } = useT();
  const o = task.options;
  const cw = useMemo(() => { const p = parse("crossword", task.content); return p.kind === "words" && p.items.length ? buildCrossword(p.items) : null; }, [task.content]);
  const ck = useChecker(o, task);
  const [cell, setCell] = useSlot<Record<string, string>>(task.id, "cell", {});
  const refs = useRef<Record<string, HTMLInputElement | null>>({});
  // направление ввода: держится, пока ученик сам его не сменит (клик по той же клетке, стрелки, клик по вопросу)
  const [dir, setDir] = useState<"across" | "down">("across");
  const [at, setAt] = useState<string | null>(null);
  const dirRef = useRef(dir); dirRef.current = dir;
  const backRef = useRef<(k: string) => void>(() => {});
  const keyC = useKey();
  const teacher = useTaskRole() === "teacher";
  if (!cw) return <p className="hint">{t("tk.empty")}</p>;
  const nums = new Map(cw.words.map((w) => [`${w.row},${w.col}`, w.n]));
  const cellsOf = (w: (typeof cw.words)[number]) => w.word.split("").map((_, i) => `${w.across ? w.row : w.row + i},${w.across ? w.col + i : w.col}`);
  const wordOk = (w: (typeof cw.words)[number]) => w.word.split("").every((ch, i) => (cell[cellsOf(w)[i]] ?? "").toUpperCase() === ch);
  const errors = cw.words.filter((w) => !wordOk(w)).length;
  const okCells = new Set(cw.words.filter(wordOk).flatMap(cellsOf));
  // в каких направлениях есть слово через клетку
  const dirs = new Map<string, Set<"across" | "down">>();
  for (const w of cw.words) for (const k of cellsOf(w)) { const x = dirs.get(k) ?? new Set(); x.add(w.across ? "across" : "down"); dirs.set(k, x); }
  const has = (k: string) => !!refs.current[k];
  const step = (k: string, d: "across" | "down", by: 1 | -1) => { const [r, c] = k.split(",").map(Number); return d === "across" ? `${r},${c + by}` : `${r + by},${c}`; };
  const go = (k: string) => refs.current[k]?.focus();
  // текущее слово — подсветка клеток
  const active = at ? cw.words.find((w) => (w.across ? "across" : "down") === dir && cellsOf(w).includes(at)) ?? cw.words.find((w) => cellsOf(w).includes(at)) : null;
  const inWord = new Set(active ? cellsOf(active) : []);
  const onFocus = (k: string) => {
    setAt(k);
    const ds = dirs.get(k);
    if (ds && !ds.has(dirRef.current)) setDir([...ds][0]); // в клетке есть слово только другого направления
  };
  // Backspace: стереть букву и перейти на предыдущую клетку (в пустой клетке — стереть предыдущую)
  const back = (k: string) => {
    const d = dirRef.current, prev = step(k, d, -1);
    if (cell[k]) { setCell((x) => ({ ...x, [k]: "" })); if (has(prev)) go(prev); return; }
    if (has(prev)) { setCell((x) => ({ ...x, [prev]: "" })); go(prev); }
  };
  backRef.current = back;
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>, k: string) => {
    if (e.key === "Backspace" && !teacher) { e.preventDefault(); back(k); return; }
    const arrows: Record<string, ["across" | "down", 1 | -1]> = { ArrowRight: ["across", 1], ArrowLeft: ["across", -1], ArrowDown: ["down", 1], ArrowUp: ["down", -1] };
    const a = arrows[e.key];
    if (a) { e.preventDefault(); setDir(a[0]); const n = step(k, a[0], a[1]); if (has(n)) go(n); }
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="tk-cw" style={{ gridTemplateColumns: `repeat(${cw.cols}, 34px)` }}>
        {cw.grid.flatMap((row, r) => row.map((ch, c) => {
          const k = `${r},${c}`;
          if (!ch) return <div key={k} />;
          const m = ck.checked && cell[k] ? (okCells.has(k) ? "ok" : cell[k].toUpperCase() === ch ? "" : "bad") : "";
          return (
            <div key={k} className={`tk-cell ${inWord.has(k) ? "inword" : ""}`}>
              {nums.has(k) && <span className="tk-cn">{nums.get(k)}</span>}
              {keyC && !cell[k] && <span className="tk-cw-key" aria-hidden>{ch}</span>}
              <AnswerInput readOnly={ck.locked} ref={(el) => {
                  refs.current[k] = el;
                  // телефон: Backspace в пустой клетке приходит только как beforeinput
                  if (!teacher && el && !el.dataset.bs) { el.dataset.bs = "1"; el.addEventListener("beforeinput", (ev) => { if ((ev as InputEvent).inputType === "deleteContentBackward" && !el.value) { ev.preventDefault(); el.dispatchEvent(new CustomEvent("cw-back")); } }); el.addEventListener("cw-back", () => backRef.current(k)); }
                }}
                maxLength={1} className={m} value={cell[k] ?? ""} aria-label={`cell ${r + 1}-${c + 1}`} autoComplete="off" autoCapitalize="characters" spellCheck={false}
                onFocus={() => onFocus(k)}
                onMouseDown={() => { const ds = dirs.get(k); if (at === k && ds && ds.size > 1) setDir((d) => (d === "across" ? "down" : "across")); }}
                onKeyDown={(e) => onKey(e, k)}
                normalize={(v) => v.slice(-1)}
                onAnswer={(v) => setCell((x) => ({ ...x, [k]: v }))}
                onType={(v) => { if (v && !teacher) { const n = step(k, dirRef.current, 1); if (has(n)) go(n); } }} />
            </div>
          );
        }))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {[true, false].map((across) => (
          <div key={String(across)}>
            <div className="small mb-1 font-semibold text-text2">{across ? t("tk.across") : t("tk.down")}</div>
            {cw.words.filter((w) => w.across === across).sort((a, b) => a.n - b.n).map((w) => (
              <DifficultyPair key={w.n + w.word} index={cw.words.indexOf(w)}><button type="button" className={`tk-clue small ${ck.checked ? (wordOk(w) ? "text-ok" : "") : ""} ${active === w ? "on" : ""}`} onClick={() => { setDir(w.across ? "across" : "down"); const first = cellsOf(w).find((x) => !cell[x]) ?? cellsOf(w)[0]; go(first); }}><b>{w.n}.</b> {w.clue || "—"} ({w.word.length})</button></DifficultyPair>
            ))}
          </div>
        ))}
      </div>
      <CheckBar ck={ck} errors={errors} total={cw.words.length} onReset={() => setCell((x) => Object.fromEntries(Object.entries(x).filter(([k]) => okCells.has(k))))} />
    </div>
  );
}

/** Короткий текст с оформлением (вопрос, утверждение, строка задания). */
const InlineMarkup = memo(function InlineMarkup({ html }: { html: string }) {
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
});

export function Inl({ text }: { text: string }) {
  return /[*_={]/.test(text) ? <InlineMarkup html={inlineHtml(text)} /> : <>{text}</>;
}

// Replacing identical HTML invalidates the reader's scroll anchor and selection in WebKit.
export const Rich = memo(function Rich({ text, flow = false }: { text: string; flow?: boolean }) {
  return <div className="tk-rich" dangerouslySetInnerHTML={{ __html: richHtml(text, flow) }} />;
});

type TaskPhoto = NonNullable<TaskOptions["images"]>[number];
export const LessonImageContext = createContext<((image: TaskPhoto, className: string) => React.ReactNode) | null>(null);

/** Картинка: размер (s — поменьше, l — во всю ширину), по нажатию — увеличить на весь экран. */
function Pic({ im, cls = "" }: { im: TaskPhoto; cls?: string }) {
  const [zoom, setZoom] = useState(false);
  const lessonImage = useContext(LessonImageContext);
  if (lessonImage) return lessonImage(im, cls);
  return (
    <>
      <img src={im.src} alt={im.caption ?? ""} className={`tk-img ${im.size ? `sz-${im.size}` : ""} ${cls}`} onClick={() => setZoom(true)} />
      {zoom && <div className="tk-zoom" role="dialog" aria-modal onClick={() => setZoom(false)}><img src={im.src} alt={im.caption ?? ""} /><button type="button" className="tk-zoom-x" aria-label="close"><Icon name="close" /></button></div>}
    </>
  );
}

function PlanSlot({ task, slot, text, children }: { task: TaskData; slot: string; text: string; children: React.ReactNode }) {
  return task.type === "speak" ? <Fixable tid={task.id} k={slot} src={text}>{children}</Fixable> : children;
}

function WrittenSlot({ task, index }: { task: TaskData; index: number }) {
  const locked = useContext(PublishedSlots);
  const { t } = useT();
  const [val, setVal] = useSlot<Record<string, string>>(task.id, "val", {});
  const key = String(index);
  const text = val[key] ?? "";
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const lim = task.options.limitWords;
  return (
    <div className="mt-2 flex flex-col gap-2">
      <DifficultySlot index={index} />
      <PlanSlot task={task} slot={key} text={text}>
        <AnswerTextarea readOnly={locked.includes(key)} fit className="textarea" style={{ minHeight: 140 }} value={text} onAnswer={(value) => setVal((current) => ({ ...current, [key]: value }))} placeholder={t("tk.essayPh")} aria-label={t("tk.essayPh")} />
        <span className={`small ${lim && words > lim ? "text-bad" : "text-text3"}`}>{t("tk.words", { n: words })}{lim ? ` / ${lim}` : ""} · {t("tk.teacherChecks")}</span>
      </PlanSlot>
      <AnswerDiscussion taskId={task.id} row={key} value={text} />
    </div>
  );
}

function Images({ task, o }: { task?: TaskData; o: TaskOptions }) {
  const { t } = useT();
  const imgs = o.images ?? [];
  const [i, setI] = useState(0);
  const answer = !!task && o.answer === true;
  useEffect(() => { for (const im of o.images ?? []) { const x = new Image(); x.src = im.src; } }, [o.images]);
  if (!imgs.length) return <div className="tk-empty"><Icon name="image" />{t("tk.noImages")}</div>;
  if (o.layout === "stack" || imgs.length === 1)
    return <div className="flex flex-col gap-3">{imgs.map((im, k) => <figure key={k} className="m-0"><Pic im={im} />{im.caption && <figcaption className="small muted mt-1">{im.caption}</figcaption>}{answer && task && <WrittenSlot task={task} index={k} />}</figure>)}</div>;
  const im = imgs[Math.min(i, imgs.length - 1)];
  const go = (delta: number) => setI((cur) => (cur + delta + imgs.length) % imgs.length);
  return (
    <div className="flex flex-col gap-2">
      <figure className="tk-gallery m-0">
        <Pic key={`${i}-${im.src}`} im={im} />
        <figcaption className="tk-gallery-bar">
          <button type="button" className="tk-nav" onClick={() => go(-1)} aria-label={t("tk.prevImage")}><Icon name="chevl" /></button>
          <span className="tk-gallery-count small muted">{im.caption ? `${im.caption} · ` : ""}{i + 1}/{imgs.length}</span>
          <button type="button" className="tk-nav" onClick={() => go(1)} aria-label={t("tk.nextImage")}><Icon name="right" /></button>
        </figcaption>
      </figure>
      {answer && task && <WrittenSlot task={task} index={Math.min(i, imgs.length - 1)} />}
    </div>
  );
}

function Script({ o }: { o: TaskOptions }) {
  const { t } = useT();
  const [open, setOpen] = useState(!!o.showScript);
  if (!o.script) return null;
  return (
    <div className="mt-3">
      <button type="button" className="btn plain sm" onClick={() => setOpen(!open)}>{open ? t("tk.hideScript") : t("tk.showScript")}</button>
      {open && <div className="tk-script"><Rich text={o.script} /></div>}
    </div>
  );
}

type SavedSpeech = { transcript: string; readable?: string; speech?: SpeechReport; recording?: string; check?: { corrected?: string } };
const MAX_SAVED_SPEECH = 20_000;
export const RecordingAttemptCtx = createContext({ generation: 0, accepted: false });
export const HomeworkSpeakingCtx = createContext<"homework" | "published" | null>(null);
export const TeacherSpeakingReviewCtx = createContext<React.ReactNode>(null);

function Recorder({ task, teacherPreview }: { task: TaskData; teacherPreview?: boolean }) {
  const { t } = useT();
  const homeworkSpeaking = useContext(HomeworkSpeakingCtx);
  const attempt = useContext(RecordingAttemptCtx);
  const teacherSpeakingReview = useContext(TeacherSpeakingReviewCtx);
  const role = useTaskRole();
  const teacher = role === "teacher" || teacherPreview;
  const lessonId = useRecordingLesson();
  const limit = isTaskTimerSeconds(task.options.limitSec) ? task.options.limitSec : undefined;
  const [starting, setStarting] = useState(false);
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [limitReached, setLimitReached] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);
  const mounted = useRef(false);
  const [saved, setSaved] = useSlot<SavedSpeech | null>(task.id, "rec", null);
  const [recording] = useSlot<string | null>(task.id, "recording", null);
  const [draftFlag] = useSlot<boolean>(task.id, "hwDraft", false);
  const savedUrl = recording && /^\/api\/class\/[\w-]+\/recording\/[\w-]{24}\.(webm|ogg|mp4|wav)$/.test(recording) ? recording : null;
  const activeRecording = uploaded ?? savedUrl;
  const currentSpeech = (!blob || !lessonId || uploaded) && (saved?.recording ?? null) === activeRecording ? saved : null;
  const transcript = typeof currentSpeech?.transcript === "string" ? currentSpeech.transcript : "";
  const formatted = currentSpeech?.speech?.text;
  const speechText = typeof formatted === "string" && readableSpeechText(transcript, formatted) === formatted ? formatted : "";
  const readable = currentSpeech?.readable;
  const readableText = typeof readable === "string" && readableSpeechText(transcript, readable) === readable ? readable : "";

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; streamRef.current?.getTracks().forEach((track) => track.stop()); };
  }, []);
  useEffect(() => {
    if (!blob) { setPreviewUrl(null); return; }
    const url = URL.createObjectURL(blob);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  useEffect(() => {
    if (!rec || deadline === null) return;
    const timer = window.setInterval(() => setRemaining(Math.max(0, Math.ceil((deadline - performance.now()) / 1000))), 200);
    const stop = window.setTimeout(() => {
      if (rec.state !== "recording") return;
      setLimitReached(true);
      rec.stop();
    }, Math.max(0, deadline - performance.now()));
    return () => { window.clearInterval(timer); window.clearTimeout(stop); };
  }, [rec, deadline]);

  const uploadAudio = async (audio: Blob) => {
    if (!lessonId) return;
    setUploading(true);
    setErr(null);
    const data = new FormData();
    data.append("file", audio, "recording");
    data.append("generation", String(attempt.generation));
    // Bind audio to the exact prompt shown at recording start (this callback
    // is captured by the recorder), just like ordinary classroom answers.
    const revision = builderRevision(task.options);
    if (revision) data.append("taskRevision", revision);
    try {
      const response = await fetch(`/api/class/${encodeURIComponent(lessonId)}/recording/${encodeURIComponent(task.id)}`, { method: "POST", body: data });
      const result = await response.json();
      if (!response.ok || typeof result.recording !== "string") throw new Error("recording");
      setUploaded(result.recording);
    } catch { setErr(t("tk.recordSaveError")); }
    finally { setUploading(false); }
  };

  const start = async () => {
    setStarting(true);
    setErr(null);
    setLimitReached(false);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      streamRef.current = stream;
      const r = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      r.ondataavailable = (event) => chunks.push(event.data);
      r.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        if (!mounted.current) return;
        const audio = new Blob(chunks, { type: r.mimeType });
        setRec(null);
        setDeadline(null);
        if (!audio.size) { setErr(t("ai.notHeard")); return; }
        if (!lessonId) setSaved(null);
        setBlob(audio); setUploaded(null);
        void uploadAudio(audio);
      };
      r.start();
      if (limit) {
        setRemaining(limit);
        setDeadline(performance.now() + limit * 1000);
      }
      setRec(r);
    } catch {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setErr(t("tk.micError"));
    } finally { setStarting(false); }
  };
  const decode = async () => {
    if (!blob) return;
    setBusy(true); setErr(null);
    try {
      const raw = transcript || await transcribe(blob);
      if (!raw.trim()) { setErr(t("ai.notHeard")); return; }
      const answer = { transcript: raw, ...(uploaded ? { recording: uploaded } : {}) };
      if (JSON.stringify(answer).length > MAX_SAVED_SPEECH) { setErr(t("air.speechTooLong")); return; }
      if (homeworkSpeaking) { setSaved(answer); return; }
      const r = await fixSpeech(task.id, raw).catch(() => ({ ok: false as const, error: t("ai.err.fail") }));
      const reviewed = r.ok && r.check.speech && readableSpeechText(raw, r.check.speech.text) === r.check.speech.text
        ? { ...answer, speech: r.check.speech } : null;
      const prepared = readableText ? { ...answer, readable: readableText } : answer;
      setSaved(reviewed && JSON.stringify(reviewed).length <= MAX_SAVED_SPEECH ? reviewed :
        JSON.stringify(prepared).length <= MAX_SAVED_SPEECH ? prepared : answer);
      if (!r.ok) setErr(r.error);
    } catch (e) { const c = String((e as Error).message); setErr(["limit", "tariff", "off", "fail"].includes(c) ? t(`ai.err.${c}` as "ai.err.fail") : c); }
    finally { setBusy(false); }
  };

  const localAudio = !!lessonId && (!!rec || uploading || !!blob && !uploaded);
  const canType = role === "student" && !!homeworkSpeaking && !attempt.accepted;
  const saveTranscript = (text: string) => {
    if (rec || uploading) return;
    const linked = activeRecording;
    if (!text.trim()) {
      setSaved(linked ? { transcript: "", recording: linked } : null);
      return;
    }
    const next: SavedSpeech = linked ? { transcript: text, recording: linked } : { transcript: text };
    if (JSON.stringify(next).length > MAX_SAVED_SPEECH) { setErr(t("air.speechTooLong")); return; }
    setErr(null);
    setSaved(next);
  };
  useEffect(() => {
    if (!localAudio) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload",warn);
  },[localAudio]);
  const url = previewUrl ?? uploaded ?? savedUrl;
  const showTranscript = !!transcript && !teacherSpeakingReview && !canType && !(teacher && draftFlag) &&
    (homeworkSpeaking === "homework" || role === "guest" || attempt.accepted);
  return (
    <div className="flex flex-col gap-2" data-local-audio={localAudio || undefined}>
      {limit ? <div className="small muted" role={deadline !== null ? "timer" : undefined}>
        {deadline !== null ? t("tk.recordRemaining", { time: fmtTime(remaining) }) : t("tk.recordTimeLimit", { time: fmtTime(limit) })}
      </div> : null}
      {teacher || attempt.accepted ? savedUrl
        ? <audio key={savedUrl} controls preload="none" src={savedUrl} className="w-full" aria-label={t("tk.listenAnswer")} onError={() => setErr(t("tk.recordPlayError"))} />
        : teacher && draftFlag
          ? <p className="small muted m-0">{t("tk.recordDraft")}</p>
          : teacher && transcript
            ? <p className="small muted m-0">{t("tk.recordTyped")}</p>
            : teacher
              ? <div role="group" tabIndex={0} title={t("tk.recordAwaiting")} aria-label={t("tk.recordAwaiting")}>
                <audio controls tabIndex={-1} aria-hidden="true" className="w-full pointer-events-none opacity-60" />
              </div>
              : null : <>
        {rec ? (
          <button type="button" className="btn danger lg w-full" onClick={() => { if (rec.state === "recording") rec.stop(); }}><span className="dot" style={{ background: "var(--bad)" }} />{t("tk.stop")}</button>
        ) : (
          <button type="button" className="btn primary lg w-full" disabled={starting || uploading || busy} onClick={start}><Icon name="mic" />{url ? t("tk.recordAgain") : t("tk.record")}</button>
        )}
        {url && <audio key={url} controls src={url} className="w-full" />}
        {limitReached && !rec && <span className="small muted" role="status">{t("tk.recordTimeReached")}</span>}
        {uploading && <span className="small muted" role="status">{t("tk.recordSaving")}</span>}
        {blob && lessonId && !uploaded && !uploading && !rec && <button type="button" className="btn secondary sm self-start" onClick={() => void uploadAudio(blob)}>{t("tk.recordRetrySave")}</button>}
        {blob && !rec && (homeworkSpeaking ? !transcript : !speechText) && (!lessonId || uploaded) && <button type="button" className="btn tinted sm self-start" disabled={busy} onClick={decode}>
          <Icon name={homeworkSpeaking ? "sound" : "spark"} size="sm" />
          {t(homeworkSpeaking ? (busy ? "air.speechTranscribing" : "air.speechTranscribe") : (busy ? "ai.thinking" : "tk.transcript"))}
        </button>}
        {canType && <label className="flex flex-col gap-1">
          <span className="small muted">{t("tk.recordType")}</span>
          <AnswerTextarea fit className="textarea" rows={5} style={{ minHeight: 120 }} disabled={!!rec || uploading || busy}
            value={typeof saved?.transcript === "string" ? saved.transcript : ""} onAnswer={saveTranscript}
            placeholder={t("tk.recordTypePh")} aria-label={t("tk.recordType")} />
          <span className="small text-text3">{t("tk.teacherChecks")}</span>
        </label>}
      </>}
      {role === "teacher" && teacherSpeakingReview}
      {showTranscript &&
        <div className="tpassage plpassage">{readableText || speechText || transcript}</div>}
      {transcript && !homeworkSpeaking && <SpeakingFeedback
        key={activeRecording ?? transcript}
        text={speechText || readableText}
        annotations={speechText ? speechRemarks(speechText, currentSpeech?.speech?.remarks).map(speechAnnotation) : []}
        selfCheckOriginal={transcript}
      />}
      {role === "student" && !homeworkSpeaking && !speechText && typeof currentSpeech?.check?.corrected === "string" && currentSpeech.check.corrected && <details>
        <summary className="small">{t("air.speechLegacySelfCheck")}</summary>
        <div className="tpassage plpassage">{currentSpeech.check.corrected}</div>
      </details>}
      {err && <span className="small text-bad" role="alert">{err}</span>}
    </div>
  );
}

// ───────── Задание целиком ─────────
export function TaskBody(props: { task: TaskData; teacherPreview?: boolean }) {
  const { task } = props;
  const { lang } = useT();
  return <>
    <TaskContent {...props} />
    {materialAnswerOn(task) && <>
      {task.type === "speak" && <p className="hint mt-3">{lang === "ru" ? "Письменный план сохраняется отдельно и не заменяет устный ответ." : "Your written plan is saved separately and does not replace your speaking response."}</p>}
      <WrittenSlot task={task} index={0} />
    </>}
  </>;
}

function TaskContent({ task, teacherPreview }: { task: TaskData; teacherPreview?: boolean }) {
  const { t } = useT();
  const o = task.options ?? {};
  const p = parse(task.type, task.content);
  switch (task.type) {
    case "gap":
    case "drag":
      return <Gaps key={task.content + o.mode + o.split + o.seriesSize} task={task} kind="gap" />;
    case "dropdown":
      return <Gaps key={task.content} task={task} kind="dropdown" />;
    case "errors": return <Errors key={task.content} task={task} />;
    case "mark": return <MarkWords key={task.content} task={task} />;
    case "test": return <Test key={task.content} task={task} />;
    case "tf": return <TF key={task.content} task={task} />;
    case "pairs": return <Pairs key={task.content} task={task} />;
    case "freerank": return <FreeRank key={task.content} task={task} />;
    case "freecolumns": return <FreeColumns key={task.content} task={task} />;
    case "columns": return <Sort key={task.content} task={task} />;
    case "picture": return <Sort key={task.content + (o.pics ?? []).join()} task={task} pictures />;
    case "sentence": return <Build key={task.content} task={task} />;
    case "letters": return <Build key={task.content + o.limitSec} task={task} letters />;
    case "textorder": return <div className="flex flex-col gap-3">{(o.images?.length ?? 0) > 0 && <Images o={o} />}<Order key={task.content} task={task} /></div>;
    case "transform":
    case "translate": return <Arrow key={task.content} task={task} />;
    case "dictation": return <Dictation key={task.content} task={task} />;
    case "crossword": return <CrosswordView key={task.content} task={task} />;
    case "image": return <Images task={task} o={o} />;
    case "video":
      return <div><TaskVideo key={o.src} title={task.title} options={o} /><Script o={o} /></div>;
    case "audio":
      return <div>{o.src ? <audio controls src={o.src} className="w-full" /> : <div className="tk-empty"><Icon name="sound" />{t("tk.noAudio")}</div>}<Script o={o} /></div>;
    case "text": return <div>{o.images?.[0] && <Pic im={o.images[0]} cls="mb-3" />}{o.markable ? <MarkWords task={task} /> : <Rich text={task.content} />}</div>;
    case "info": return <Rich text={task.content} flow />;
    case "note": return <div className="tk-note"><Rich text={task.content} flow /></div>;
    case "vocab": return p.kind === "lines" ? <div className="tk-vocab-items">{p.items.map((w, i) => <span key={i} className="tk-vocab-w"><Inl text={w} /></span>)}</div> : null;
    case "link": return o.url ? <a href={o.url} target="_blank" rel="noreferrer" className="btn tinted"><Icon name="link" size="sm" />{o.label || o.url}</a> : <div className="tk-empty"><Icon name="link" />{t("tk.noLink")}</div>;
    case "divider": return <hr className="tk-hr" />;
    case "wordset":
      return p.kind === "wordset" ? (
        <ul className="tk-words">
          {p.items.map((entry, index) => <WordSetCard key={JSON.stringify([index, entry.word, entry.tr])}
            taskId={task.id} entry={entry} index={index} speak={speak} />)}
        </ul>
      ) : null;
    case "speak":
      return (
        <div className="flex flex-col gap-3">
          {/* один вопрос — без номера строки */}
          {p.kind === "lines" && p.items.map((q, i) => <div key={i}><DifficultySlot index={i} />{p.items.length > 1 && <Num i={i} o={o} />} <Inl text={q} /></div>)}
          {/* по умолчанию — запись ответа (монолог); диалог с ИИ — только если учитель включил */}
          {o.aiTalk ? <AiTalk task={task} /> : <Recorder key={String(teacherPreview)} task={task} teacherPreview={teacherPreview} />}
        </div>
      );
    case "open": return <Open task={task} />;
    case "essay": return <Essay task={task} />;
    case "record": return <div className="flex flex-col gap-3">{task.content && <Rich text={task.content} />}<Recorder key={String(teacherPreview)} task={task} teacherPreview={teacherPreview} /></div>;
    default: return null;
  }
}

function Open({ task }: { task: TaskData }) {
  const locked = useContext(PublishedSlots);
  const { t } = useT();
  const p = parse("open", task.content);
  const [val, setVal] = useSlot<Record<number, string>>(task.id, "val", {});
  return (
    <div className="flex flex-col gap-4">
      {p.kind === "lines" && p.items.map((q, i) => (
        <div key={i}><div className="mb-1.5"><DifficultySlot index={i} />{p.items.length > 1 && <Num i={i} o={task.options} />} <Inl text={q} /></div>
          <AnswerTextarea readOnly={locked.includes(String(i))} fit className="textarea" aria-label={q} value={val[i] ?? ""} onAnswer={(value) => setVal((x) => ({ ...x, [i]: value }))} />
          <AnswerDiscussion taskId={task.id} row={String(i)} value={val[i]} /></div>
      ))}
      <span className="hint">{t("tk.teacherChecks")}</span>
    </div>
  );
}

function Essay({ task }: { task: TaskData }) {
  const locked = useContext(PublishedSlots);
  const { t } = useT();
  const [v, setV] = useSlot<string>(task.id, "text", "");
  const words = v.trim() ? v.trim().split(/\s+/).length : 0;
  const lim = task.options.limitWords;
  return (
    <div className="flex flex-col gap-2">
      {task.content && <Rich text={task.content} />}
        <AnswerTextarea readOnly={locked.includes("text")} fit className="textarea" style={{ minHeight: 180 }} value={v} onAnswer={setV} placeholder={t("tk.essayPh")} aria-label={t("tk.essayPh")} />
        <span className={`small ${lim && words > lim ? "text-bad" : "text-text3"}`}>{t("tk.words", { n: words })}{lim ? ` / ${lim}` : ""} · {t("tk.teacherChecks")}</span>
      <AnswerDiscussion taskId={task.id} row="text" value={v} />
    </div>
  );
}

/** «Исправленная версия» письменного ответа (эссе, открытый ответ, перефраз, перевод).
 *  Учитель включает бегунок: слева текст ученика, справа — его копия, которую учитель правит или дописывает комментарии;
 *  «Отправить ученику» — и только тогда у ученика появляется такой же бегунок с двумя колонками.
 *  Что учитель поменял, подсвечено: у ученика в его тексте — что исправлено, справа — как стало. */
const countOf = (x: string) => ({ c: x.length, w: x.trim() ? x.trim().split(/\s+/).length : 0 });
function FixMarks({ a, b, side }: { a: string; b: string; side: "src" | "fix" }) {
  const parts = wordDiff(a, b);
  return (
    <div className="tk-fixtext">
      {parts.map((p, i) => p.k === "same" ? <span key={i}>{p.t}</span>
        : side === "src" ? (p.k === "del" ? <mark key={i} className="tk-fix-was">{p.t}</mark> : null)
        : (p.k === "add" ? <mark key={i} className="tk-fix-now">{p.t}</mark> : null))}
    </div>
  );
}
function FixCol({ title, text, children }: { title: string; text: string; children: React.ReactNode }) {
  const { t } = useT();
  const n = countOf(text);
  return (
    <div className="tk-fixcol">
      <div className="tk-fixhead"><b>{title}</b><span>{t("tk.chars", { n: n.c })}</span><span>{t("tk.wordsN", { n: n.w })}</span></div>
      {children}
    </div>
  );
}
export const WritingReviewCtx = createContext(false);

/** A separate feedback panel, never a replacement for the learner's input. */
export function WritingCorrections({ tid, values, teacher }: { tid: string; values: Record<string, string>; teacher: boolean }) {
  const { lang } = useT();
  const [corr] = useSlot<Record<string, string>>(tid, "corr", {});
  const [sent] = useSlot<Record<string, string>>(tid, "corrSent", {});
  const entries = Object.entries(values).filter(([k, text]) => teacher ? text.trim() || corr[k] !== undefined : sent[k] !== undefined);
  if (!entries.length) return null;
  return <details className="mt-2 small" data-writing-feedback>
    <summary>{teacher ? (lang === "ru" ? "Редактировать текст для ученика" : "Edit feedback text")
      : (lang === "ru" ? "Правки преподавателя" : "Teacher feedback")}</summary>
    {entries.map(([k, text]) => <div key={k}>
      {Object.keys(values).length > 1 && <b>{lang === "ru" ? "Ответ" : "Answer"} {Number(k) + 1}</b>}
      <Fixable tid={tid} k={k} src={text}>{null}</Fixable>
    </div>)}
  </details>;
}

function Fixable({ tid, k, src, rows = 6, children }: { tid: string; k: string; src: string; rows?: number; children: React.ReactNode }) {
  const { t } = useT();
  const role = useTaskRole();
  const writingReview = useContext(WritingReviewCtx);
  const planLesson = useContext(PlanReviewCtx);
  const [corr, setCorr] = useSlot<Record<string, string>>(tid, "corr", {}); // черновик учителя — ученик его не видит
  const [sent, setSent] = useSlot<Record<string, string>>(tid, "corrSent", {}); // отправленная ученику версия
  const draft = corr[k], shown = sent[k];
  const teacher = role === "teacher";
  const has = teacher ? !!src.trim() || draft !== undefined : shown !== undefined;
  const [on, setOn] = useState(() => (teacher ? draft !== undefined : shown !== undefined));
  // учитель отправил проверку, пока ученик в уроке, — у него сразу открывается исправленная версия
  const seen = useRef(shown);
  useEffect(() => { if (!teacher && shown !== undefined && shown !== seen.current) { seen.current = shown; setOn(true); } }, [shown, teacher]);
  if (role === "guest" || !has || (teacher && writingReview)) return <>{children}</>;
  const toggle = children !== null && (
    <label className="tk-fixswitch">
      <span>{t("tk.fixToggle")}</span>
      <span className="switch"><input type="checkbox" checked={on} onChange={(e) => { const v = e.target.checked; setOn(v); if (v && teacher && draft === undefined) setCorr((c) => ({ ...c, [k]: src })); }} /><span /></span>
    </label>
  );
  if (!on && children !== null) return <>{children}{toggle}</>;
  const right = teacher ? draft ?? src : shown ?? "";
  const changed = teacher && draft !== undefined && draft !== shown;
  return (
    <>
      {toggle}
      <div className="tk-fix">
        <FixCol title={teacher ? t("tk.fixStudent") : t("tk.fixMine")} text={src}><FixMarks a={src} b={right} side="src" /></FixCol>
        <FixCol title={t("tk.fixTeacher")} text={right}>
          {teacher ? (
            <>
              <textarea className="textarea tk-fixedit" rows={rows} value={right} placeholder={t("tk.fixPh")} aria-label={t("tk.fixTeacher")} onChange={(e) => setCorr((c) => ({ ...c, [k]: e.target.value }))} />
              {planLesson && k === "0" && src.trim() && <PlanReview key={JSON.stringify([planLesson, tid, src])}
                lessonId={planLesson} taskId={tid} source={src} draft={right} edit={value => setCorr(c => ({ ...c, [k]: value }))} />}
              {right !== src && <FixMarks a={src} b={right} side="fix" />}
            </>
          ) : <FixMarks a={src} b={right} side="fix" />}
        </FixCol>
      </div>
      {teacher && (
        <div className="tk-fixbar">
          {shown !== undefined && !changed && <span className="small text-ok">✓ {t("tk.fixSent")}</span>}
          {changed && <button type="button" className="btn primary sm" onClick={() => setSent((x) => ({ ...x, [k]: right }))}>{shown === undefined ? t("tk.fixSend") : t("tk.fixResend")}</button>}
        </div>
      )}
    </>
  );
}

/** Формулировка: строки — отдельными строками, пустая строка — отступ между абзацами. */
export function TitleText({ text }: { text: string }) {
  if (!text.includes("\n")) return <Inl text={text} />;
  return <>{text.split("\n").map((l, i) => (l.trim() ? <span key={i} className="tk-tl"><Inl text={l} /></span> : <span key={i} className="tk-tgap" aria-hidden />))}</>;
}

/** Useful phrases под формулировкой: свёрнуты, ученик открывает, когда нужна помощь. */
function HelpPhrases({ task, label, below, studentPreview }: { task: TaskData; label?: string; below?: boolean; studentPreview?: boolean }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const role = useTaskRole();
  const h = task.options.help;
  const list = (x?: string) => (x ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const vocab = list(h?.vocab), grammar = list(h?.grammar);
  if (!vocab.length && !grammar.length) return null;
  if (h?.hidden && (role === "student" || studentPreview)) return null; // скрыты учителем: остаются в задании, ученик их не видит
  return (
    <div className={`tk-help${h?.hidden ? " off" : ""}${below ? " below" : ""}`}>
      <button type="button" className="tk-help-btn" aria-expanded={open} onClick={() => setOpen((x) => !x)}><Icon name={open ? "eyeoff" : "eye"} size="sm" />{label ?? t("tk.help")}{h?.hidden && <span className="tk-help-off">· {t("tk.helpHidden")}</span>}</button>
      {open && (
        <div className="tk-help-box">
          {vocab.length > 0 && <div><b>{t("tk.helpVocab")}</b><ul className="tk-help-v">{vocab.map((x, i) => <li key={i}><Inl text={x} /></li>)}</ul></div>}
          {grammar.length > 0 && <div><b>{t("tk.helpGrammar")}</b><ul className="tk-help-g">{grammar.map((x, i) => <li key={i}><Inl text={x} /></li>)}</ul></div>}
        </div>
      )}
    </div>
  );
}

/** Ответы для учителя: ученику не приходят с сервера; учитель раскрывает их сам. */
function TeacherKey({ task, studentPreview }: { task: TaskData; studentPreview?: boolean }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const role = useTaskRole();
  const k = task.options.teacherKey?.trim();
  if (!k || isFreeSort(task.type) || role === "student" || studentPreview) return null;
  return (
    <div className="tk-tkey">
      <button type="button" className="tk-tkey-btn" aria-expanded={open} onClick={() => setOpen((x) => !x)}><Icon name={open ? "eyeoff" : "eye"} size="sm" />{open ? t("tk.keyHide") : t("tk.keyShow")}</button>
      {open && <div className="tk-tkey-box"><Rich text={k} /></div>}
    </div>
  );
}

type TaskControls = {
  actions?: React.ReactNode;
  toolbar?: React.ReactNode;
  compactToolbar?: boolean;
  afterHeading?: React.ReactNode;
  footer?: React.ReactNode;
};

/** Инструменты отделены от области выделения текста. */
function TaskShell({ className, head, actions, toolbar, compactToolbar, afterHeading, footer, children, native = false }: TaskControls & {
  className?: string; head?: React.ReactNode; children: React.ReactNode; native?: boolean;
}) {
  return (
    <div className={`tk-frame ${toolbar ? "tk-in-flow" : ""}${toolbar && compactToolbar ? " tk-compact-toolbar" : ""}`}>
      <article className={`tk ${className ?? ""}`} {...(native ? { "data-native-select": "" } : {})}>
        {toolbar && <div className="tk-actions tk-toolbar">{toolbar}</div>}
        <div className="tk-read">
          {head}
          {afterHeading}
          <div className="tk-body">{children}</div>
        </div>
        {footer && <div className="tk-footer">{footer}</div>}
      </article>
      {actions && <div className="tk-actions">{actions}</div>}
    </div>
  );
}

export function TaskCard({ task, index, body, helpLabel, helpBelow, teacherPreview, ...controls }: TaskControls & {
  task: TaskData; index: number; body?: React.ReactNode; helpLabel?: string; helpBelow?: boolean; teacherPreview?: boolean;
}) {
  // In the builder's learner preview, do not render teacher-only blocks.
  const studentPreview = teacherPreview === false;
  if (studentPreview && (task.options.teacherOnly || task.options.hidden)) return null;
  if (task.type === "divider") {
    // Dividers have no content to edit, but teachers still need their position,
    // visibility and deletion tools. Learners see only the separator.
    return controls.toolbar && !studentPreview
      ? <TaskShell {...controls}><hr className="tk-hr" /></TaskShell>
      : <hr className="tk-hr" />;
  }
  if (task.type === "vocab")
    return (
      <TaskShell className="tk-vocab" {...controls} head={<header className="tk-head"><h3 className="tk-title tk-vocab-t"><Inl text={task.title || "Useful vocabulary"} /></h3></header>}>
        <TaskBody task={task} />
        <TeacherKey task={task} studentPreview={studentPreview} />
      </TaskShell>
    );
  if (task.type === "info")
    return (
      <TaskShell className="tk-info" native {...controls} head={task.title.trim() ? <header className="tk-head"><h3 className="tk-title tk-info-t"><TitleText text={task.title} /></h3></header> : undefined}>
        <Rich text={task.content} flow />
        <TeacherKey task={task} studentPreview={studentPreview} />
      </TaskShell>
    );
  const showHead = !!task.title.trim() || (index >= 0 && numbered(task));
  return (
    <TaskShell native={task.type === "note"} {...controls} compactToolbar={controls.compactToolbar && showHead} head={showHead ? <header className="tk-head">
      {index >= 0 && numbered(task) && <span className="tk-num">{index + 1}</span>}
      <h3 className="tk-title"><TitleText text={task.title} /></h3>
    </header> : undefined}>
      {!helpBelow && <HelpPhrases task={task} label={helpLabel} studentPreview={studentPreview} />}
      {body ?? <TaskBody task={task} teacherPreview={teacherPreview} />}
      <HomeworkInstantReward task={task} />
      {helpBelow && <HelpPhrases task={task} label={helpLabel} studentPreview={studentPreview} below />}
      <TeacherKey task={task} studentPreview={studentPreview} />
    </TaskShell>
  );
}
