"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { translationLimit, translationText, type TranslationResult } from "@/lib/ai/lesson-translation";
import { AddDictionaryWord } from "./AddDictionaryWord";
import { TranslationSource } from "./TranslationSource";
import { dictionaryQuery } from "@/lib/ai/dictionary";
import { useT } from "@/lib/i18n/client";
import type { WordConfirmation } from "@/lib/student/save-personal-word";
import { Icon } from "../Icon";
import type { SavedWord } from "./ClassDictionary";
import { installLessonSelection } from "./lesson-selection";
import styles from "./ClassRoom.module.css";

type Selection = { taskId: string; query: string; sentence: string; raw: string };
type Suggestion = { translation: string; example: string };
type Place = { top: number; left: number; above: boolean };
const sentences = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "sentence" }) : null;
const compact = (text: string) => text.replace(/\s+/g, " ").trim();

function renderedText(range: Range) {
  const contents = range.cloneContents();
  for (const line of contents.querySelectorAll("br")) line.replaceWith(" ");
  return contents.textContent ?? "";
}

function phraseOf(raw: string) {
  return compact(raw).replace(/^\d+(?:\.\d+)*\s+/, "").replace(/^[^a-zA-Z]+/, "").replace(/[^a-zA-Z'’ -]+$/g, "");
}

function getLessonSelection(v2: boolean): Selection | null {
  const selected = document.getSelection();
  if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return null;
  const range = selected.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const end = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
  const container = start?.closest<HTMLElement>("[data-lesson-context]");
  if (!container?.dataset.lessonContext || !end || !container.contains(end) || start?.closest("button, a, input, textarea, .tk-actions, [data-native-select]")) return null;

  if (v2 && (end.closest("button, a, input, textarea, [data-native-select]") ||
      range.cloneContents().querySelector("button, a, input, textarea, [data-native-select]"))) return null;
  const selectedText = renderedText(range);
  const raw = compact(selectedText);
  if (!raw || !/[a-z]/i.test(raw) || (!v2 && raw.length > 400)) return null;
  const query = v2 ? raw : (phraseOf(raw) || raw).slice(0, 80);
  const block = start?.closest("p, li, h3, .tk-line, .tk-opt, .tk-clue, .tk-note, .tk-rich") ?? container;
  const full = document.createRange();
  full.selectNodeContents(block);
  const before = full.cloneRange();
  before.setEnd(range.startContainer, range.startOffset);
  const plain = renderedText(full);
  const offset = renderedText(before).length;
  let sentence = v2 ? query : compact(plain).slice(0, 320);
  for (const { segment, index } of sentences?.segment(plain) ?? []) {
    if (offset < index || offset + selectedText.length > index + segment.length) continue;
    const next = compact(segment);
    if (next.length <= (v2 ? translationLimit : 320) && next.toLowerCase().includes(query.toLowerCase())) sentence = next;
    break;
  }
  if (!sentence.toLowerCase().includes(query.toLowerCase())) sentence = query;
  return { taskId: container.dataset.lessonContext, query, sentence, raw };
}

function placeFor(range: Range): Place {
  const rect = range.getBoundingClientRect();
  const width = Math.min(260, window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const above = rect.bottom + 168 > window.innerHeight && rect.top > 168;
  return { top: above ? rect.top - 8 : rect.bottom + 8, left, above };
}

function speak(word: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const utterance = new SpeechSynthesisUtterance(word);
  utterance.lang = "en-GB";
  utterance.rate = 0.9;
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}

type Props = {
  translateV2?: boolean;
  lessonId: string;
  canSave: boolean;
  save: (word: string, translation: string, confirmation?: WordConfirmation) => Promise<SavedWord>;
};

export function ClassContextDictionary(props: Props) {
  const v2 = !!props.translateV2;
  const popup = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  useEffect(() => {
    const settle = () => {
      const next = getLessonSelection(v2);
      const range = document.getSelection()?.rangeCount ? document.getSelection()?.getRangeAt(0) : null;
      if (!next || !range) { setSelected(null); setPlace(null); return; }
      setSelected(current => current && JSON.stringify(current) === JSON.stringify(next) ? current : next);
      setPlace(placeFor(range));
    };
    const uninstall = installLessonSelection({
      inPopup: node => !!node && !!popup.current?.contains(node),
      onOutside: () => { setSelected(null); setPlace(null); },
      onSettle: settle,
    });
    // Native touch handles and keyboard selections can change after pointerup.
    let timer: ReturnType<typeof setTimeout>;
    let dragging = false;
    const down = (event: PointerEvent) => {
      dragging = true;
      clearTimeout(timer);
      if (!popup.current?.contains(event.target as Node)) setSelected(null);
    };
    const up = () => { dragging = false; };
    const changed = () => {
      clearTimeout(timer);
      const selection = document.getSelection();
      if (dragging || (selection?.isCollapsed && popup.current?.contains(document.activeElement)) || popup.current?.contains(selection?.anchorNode ?? null)) return;
      if (selection?.isCollapsed) { setSelected(null); return; }
      setSelected(current => current && JSON.stringify(current) === JSON.stringify(getLessonSelection(true)) ? current : null);
      timer = setTimeout(settle, 220);
    };
    if (v2) {
      document.addEventListener("pointerdown", down);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
      document.addEventListener("selectionchange", changed);
    }
    return () => {
      clearTimeout(timer);
      uninstall();
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      document.removeEventListener("selectionchange", changed);
    };
  }, [v2]);

  useEffect(() => {
    if (!selected) return;
    const follow = () => {
      const sel = document.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return;
      setPlace(placeFor(sel.getRangeAt(0)));
    };
    document.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      document.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  }, [selected]);

  if (!selected || !place || typeof document === "undefined") return null;
  return <TranslationPopup key={JSON.stringify([props.lessonId, v2, selected])}
    {...props} selected={selected} place={place} popup={popup} />;
}

function TranslationPopup({ lessonId, canSave, save, translateV2, selected, place, popup }: Props & {
  selected: Selection; place: Place; popup: React.RefObject<HTMLDivElement | null>;
}) {
  const { t, lang } = useT();
  const ru = lang === "ru";
  const [context, setContext] = useState(false);
  const query = context ? selected.sentence : selected.query;
  const [selectionResult, setSelectionResult] = useState<TranslationResult>();
  const [sentenceResult, setSentenceResult] = useState<TranslationResult>();
  const result = context ? sentenceResult : selectionResult;
  const setResult = context ? setSentenceResult : setSelectionResult;
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedWord | null>(null);
  const [own, setOwn] = useState(false);
  const [custom, setCustom] = useState("");

  useEffect(() => {
    if (translateV2 || !dictionaryQuery(selected.query)) return;
    const controller = new AbortController();
    setLoading(true);
    setSuggestions([]);
    setError(false);
    fetch(`/api/class/${encodeURIComponent(lessonId)}/context-dictionary`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(selected), signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error("dictionary");
      const result: { suggestions: Suggestion[] } = await response.json();
      if (!controller.signal.aborted) setSuggestions(result.suggestions ?? []);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [lessonId, selected, translateV2]);

  useEffect(() => {
    if (!translateV2 || result || !translationText(query)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/class/${encodeURIComponent(lessonId)}/context-dictionary`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ v2: true, taskId: selected.taskId, query }), signal: controller.signal,
        });
        const data: TranslationResult = await response.json();
        if (!controller.signal.aborted) setResult(data);
      } catch {
        if (!controller.signal.aborted) setResult({ error: "unavailable" });
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [translateV2, lessonId, query, selected.taskId, result, setResult]);

  const add = async (translation: string, confirmation?: WordConfirmation) => {
    if (!selected || !translation.trim() || saving) return;
    setSaving(true);
    try { setSaved(await save(selected.query, translation.trim(), confirmation)); } catch { setSaved({ ok: false }); }
    finally { setSaving(false); }
  };

  const phrase = dictionaryQuery(selected.query);
  const confirmation = saved?.ok && saved.status === "confirm" ? saved : null;
  const done = saved?.ok && (saved.status === "added" || saved.status === "updated" || saved.status === "existing");
  const output = result && "translations" in result ? result : null;
  const translations = translateV2 ? output?.translations ?? [] : suggestions.map(item => item.translation);
  const valid = !!translationText(query);
  return createPortal(
    <div ref={popup} className={styles.wordPop} data-word-pop role="dialog" aria-label={selected.query}
      style={{ top: translateV2 ? Math.max(8, Math.min(place.top, window.innerHeight - 8)) : place.top,
        ...(translateV2 ? { maxHeight: Math.max(96, place.above ? place.top - 8 : window.innerHeight - place.top - 8),
          overflowY: "auto", overflowWrap: "anywhere" } as const : {}), left: place.left, transform: place.above ? "translateY(-100%)" : undefined }}
      onPointerDown={(event) => { if (!(event.target as HTMLElement).closest(translateV2 ? "input, textarea, a" : "input, textarea, a, button")) event.preventDefault(); }}>
      <div className={styles.wordHead}>
        <button type="button" className="iconbtn" aria-label={t("tk.listen")} onClick={() => speak(query)}><Icon name="sound" size="sm" /></button>
        <b lang="en">{context ? query : selected.raw}</b>
        <span className={styles.hintWrap}>
          <button type="button" className={styles.hint} aria-label={t("cls.dictAmbiguous")}>?</button>
          <span className={styles.hintTip} role="tooltip">{t("cls.dictAmbiguous")} {phrase && <a href={`https://dictionary.cambridge.org/dictionary/english-russian/${encodeURIComponent(phrase)}`} target="_blank" rel="noreferrer">{t("cls.dictLook")}</a>}</span>
        </span>
      </div>
      <button type="button" className={styles.wordRow} onClick={() => { void navigator.clipboard?.writeText(selected.raw); }}>
        <Icon name="copy" size="sm" />{t("cls.copyPhrase")}
      </button>
      {translateV2 ? <>
        {!valid ? <p role="status" className="small muted m-0">{query.length > translationLimit
          ? (ru ? `Выделите до ${translationLimit} символов` : `Select up to ${translationLimit} characters`)
          : t("cls.dictInput")}</p>
          : !result ? <p role="status" className="small muted m-0">{t("cls.dictLoading")}</p>
          : "error" in result ? <p role="status" className="small m-0">{result.error === "limit" ? t("cls.dictLimit") :
            result.error === "timeout" ? (ru ? "Время ожидания истекло" : "Translation timed out") : t("cls.dictUnavailable")}</p>
          : <><TranslationSource {...result} />{!translations.length && <p className="small muted">{t("cls.contextNoResult")}</p>}</>}
        {selected.sentence !== selected.query && translationText(selected.sentence) &&
          <button type="button" disabled={saving} className={styles.wordRow} onClick={() => {
            setContext(!context); setOwn(false);
          }}>{context ? (ru ? "К выделению" : "Back to selection") : (ru ? "Перевести предложение" : "Translate sentence")}</button>}
      </> : <>
      {loading && <p className="small muted m-0" role="status">{t("cls.dictLoading")}</p>}
      {!loading && phrase && error && <p className="small m-0" role="status">{t("cls.dictUnavailable")}</p>}
      {!loading && phrase && !error && !suggestions.length && <p className="small muted m-0" role="status">{t("cls.contextNoResult")}</p>}
      {!phrase && <p className="small muted m-0">{t("cls.dictInput")}</p>}
      </>}
      {done && saved?.ok && "translation" in saved && <p className="small text-ok m-0">{t("cls.dictSaved", { word: selected.query, translation: saved.translation ?? "" })}</p>}
      {saved && !saved.ok && <p className="small text-bad m-0">{t("cls.dictSaveFailed")}</p>}
      {!context && confirmation && <>
        <button type="button" className={styles.wordRow} disabled={saving}
          onClick={() => void add(confirmation.value, { id: confirmation.existing.id, translation: confirmation.existing.translation })}>
          <Icon name="plus" size="sm" />{t("wd.updateTranslation")}{translateV2 && ` · ${confirmation.value}`}
        </button>
        {translateV2 && <button type="button" className={styles.wordRow} disabled={saving}
          onClick={() => setSaved(null)}>{t("common.cancel")}</button>}
      </>}
      {translations.map(translation => !translateV2 && canSave && !context && !!phrase && translation.length <= 200 ? (
        <button type="button" className={styles.wordRow} key={translation} disabled={saving || !!done} onClick={() => void add(translation)}>
          <Icon name="plus" size="sm" /><span>{translation}</span>
        </button>
      ) : (
        <div className={translateV2 ? "px-2 py-1 break-words" : styles.wordRow} key={translation}><span>{translation}</span></div>
      ))}
      {translateV2 && canSave && !context && phrase && valid && !own && !done && !confirmation && !saving &&
        <AddDictionaryWord lessonId={lessonId} query={selected.query} taskId={selected.taskId} sentence={selected.sentence} add={add} />}
      {canSave && !context && phrase && !done && (own ? (
        <form onSubmit={(event) => { event.preventDefault(); void add(custom); }}>
          <input className={styles.wordOwn} value={custom} maxLength={200} autoFocus placeholder={t("cls.dictOwn")} aria-label={t("cls.dictOwn")}
            onChange={(event) => setCustom(event.target.value)} />
        </form>
      ) : (
        <button type="button" className={styles.wordRow} onClick={() => setOwn(true)}>
          <Icon name="pencil" size="sm" /><span className="muted">{t("cls.dictOwn")}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
