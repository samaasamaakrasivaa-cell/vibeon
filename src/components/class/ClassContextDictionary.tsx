"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { dictionaryQuery } from "@/lib/ai/dictionary";
import { useT } from "@/lib/i18n/client";
import type { WordConfirmation } from "@/lib/student/save-personal-word";
import { Icon } from "../Icon";
import type { SavedWord } from "./ClassDictionary";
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

function getLessonSelection(): Selection | null {
  const selected = document.getSelection();
  if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return null;
  const range = selected.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const end = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
  const container = start?.closest<HTMLElement>("[data-lesson-context]");
  if (!container?.dataset.lessonContext || !end || !container.contains(end) || start?.closest("button, a, input, textarea, .tk-actions")) return null;

  const selectedText = renderedText(range);
  const raw = compact(selectedText);
  if (!raw || !/[a-z]/i.test(raw) || raw.length > 400) return null;
  const query = (phraseOf(raw) || raw).slice(0, 80);
  const block = start?.closest("p, li, h3, .tk-line, .tk-opt, .tk-clue, .tk-note, .tk-rich") ?? container;
  const full = document.createRange();
  full.selectNodeContents(block);
  const before = full.cloneRange();
  before.setEnd(range.startContainer, range.startOffset);
  const plain = renderedText(full);
  const offset = renderedText(before).length;
  let sentence = compact(plain).slice(0, 320);
  for (const { segment, index } of sentences?.segment(plain) ?? []) {
    if (offset < index || offset + selectedText.length > index + segment.length) continue;
    const next = compact(segment);
    if (next.length <= 320 && next.toLowerCase().includes(query.toLowerCase())) sentence = next;
    break;
  }
  if (!sentence.toLowerCase().includes(query.toLowerCase())) sentence = query;
  return { taskId: container.dataset.lessonContext, query, sentence, raw };
}

function caretAt(x: number, y: number): Range | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  const range = doc.caretRangeFromPoint?.(x, y);
  if (range) return range;
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (!pos) return null;
  const next = document.createRange();
  next.setStart(pos.offsetNode, pos.offset);
  next.collapse(true);
  return next;
}

function pointInSelection(x: number, y: number) {
  const selected = document.getSelection();
  if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return false;
  const caret = caretAt(x, y);
  if (!caret) return false;
  try { return selected.getRangeAt(0).isPointInRange(caret.startContainer, caret.startOffset); }
  catch { return false; }
}

function selectBetween(anchor: Range, caret: Range) {
  const selected = document.getSelection();
  if (!selected) return;
  const range = document.createRange();
  try {
    if (caret.compareBoundaryPoints(Range.START_TO_START, anchor) < 0) {
      range.setStart(caret.startContainer, caret.startOffset);
      range.setEnd(anchor.startContainer, anchor.startOffset);
    } else {
      range.setStart(anchor.startContainer, anchor.startOffset);
      range.setEnd(caret.startContainer, caret.startOffset);
    }
  } catch { return; }
  selected.removeAllRanges();
  if (!range.collapsed) selected.addRange(range);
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

export function ClassContextDictionary({ lessonId, canSave, save }: {
  lessonId: string;
  canSave: boolean;
  save: (word: string, translation: string, confirmation?: WordConfirmation) => Promise<SavedWord>;
}) {
  const { t } = useT();
  const popup = useRef<HTMLDivElement>(null);
  const shown = useRef("");
  const [selected, setSelected] = useState<Selection | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedWord | null>(null);
  const [own, setOwn] = useState(false);
  const [custom, setCustom] = useState("");

  useEffect(() => {
    let arm = false;
    let snap: { next: Selection; place: Place } | null = null;
    let anchor: Range | null = null;
    const remember = () => {
      if (!arm) return;
      const next = getLessonSelection();
      const range = document.getSelection()?.rangeCount ? document.getSelection()?.getRangeAt(0) : null;
      if (!next || !range) return;
      snap = { next, place: placeFor(range) };
    };
    const down = (event: PointerEvent) => {
      const target = event.target as Node;
      if (popup.current?.contains(target)) return;
      const el = target instanceof Element ? target : target.parentElement;
      if (el?.closest(".tk-read")) { arm = true; snap = null; return; }
      arm = false;
      snap = null;
      if (el?.closest("[data-word-pop]")) return;
      document.getSelection()?.removeAllRanges();
      setSelected(null);
      setPlace(null);
    };
    const restart = (event: MouseEvent) => {
      if (event.button !== 0 || event.shiftKey || event.detail > 1) return;
      const node = event.target;
      const el = node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
      if (!el?.closest(".tk-read") || el.closest("input, textarea, select, button, a, [contenteditable='true']")) return;
      if (!pointInSelection(event.clientX, event.clientY)) { anchor = null; return; }
      const caret = caretAt(event.clientX, event.clientY);
      if (!caret) return;
      event.preventDefault();
      anchor = caret.cloneRange();
      const selected = document.getSelection();
      selected?.removeAllRanges();
      selected?.addRange(anchor.cloneRange());
    };
    const extend = (event: MouseEvent) => {
      if (!anchor || !(event.buttons & 1)) return;
      const caret = caretAt(event.clientX, event.clientY);
      if (caret) selectBetween(anchor, caret);
    };
    const up = (event: PointerEvent) => {
      if (anchor) {
        const caret = caretAt(event.clientX, event.clientY);
        if (caret) selectBetween(anchor, caret);
        anchor = null;
      }
      if (popup.current?.contains(event.target as Node)) return;
      const live = getLessonSelection();
      const range = document.getSelection()?.rangeCount ? document.getSelection()?.getRangeAt(0) : null;
      const next = live ?? (arm ? snap?.next ?? null : null);
      const box = live && range ? placeFor(range) : snap?.place ?? null;
      const armed = arm;
      arm = false;
      if (!next || !box) { if (armed) { setSelected(null); setPlace(null); } return; }
      const key = `${next.taskId}:${next.raw}`;
      if (key !== shown.current) { setSaved(null); setOwn(false); setCustom(""); }
      shown.current = key;
      setSelected(next);
      setPlace(box);
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("mousedown", restart, true);
    document.addEventListener("mousemove", extend);
    document.addEventListener("selectionchange", remember);
    document.addEventListener("pointerup", up);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("mousedown", restart, true);
      document.removeEventListener("mousemove", extend);
      document.removeEventListener("selectionchange", remember);
      document.removeEventListener("pointerup", up);
    };
  }, []);

  useEffect(() => {
    if (!selected || !dictionaryQuery(selected.query)) return;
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
  }, [lessonId, selected]);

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

  const add = async (translation: string, confirmation?: WordConfirmation) => {
    if (!selected || !translation.trim() || saving) return;
    setSaving(true);
    try { setSaved(await save(selected.query, translation.trim(), confirmation)); } catch { setSaved({ ok: false }); }
    finally { setSaving(false); }
  };

  if (!selected || !place || typeof document === "undefined") return null;
  const phrase = dictionaryQuery(selected.query);
  const confirmation = saved?.ok && saved.status === "confirm" ? saved : null;
  const done = saved?.ok && (saved.status === "added" || saved.status === "updated" || saved.status === "existing");
  return createPortal(
    <div ref={popup} className={styles.wordPop} data-word-pop role="dialog" aria-label={selected.query}
      style={{ top: place.top, left: place.left, transform: place.above ? "translateY(-100%)" : undefined }}
      onPointerDown={(event) => { if (!(event.target as HTMLElement).closest("input, textarea, a, button")) event.preventDefault(); }}>
      <div className={styles.wordHead}>
        <button type="button" className="iconbtn" aria-label={t("tk.listen")} onClick={() => speak(selected.query)}><Icon name="sound" size="sm" /></button>
        <b lang="en">{selected.raw}</b>
        <span className={styles.hintWrap}>
          <button type="button" className={styles.hint} aria-label={t("cls.dictAmbiguous")}>?</button>
          <span className={styles.hintTip} role="tooltip">{t("cls.dictAmbiguous")} {phrase && <a href={`https://dictionary.cambridge.org/dictionary/english-russian/${encodeURIComponent(phrase)}`} target="_blank" rel="noreferrer">{t("cls.dictLook")}</a>}</span>
        </span>
      </div>
      <button type="button" className={styles.wordRow} onClick={() => { void navigator.clipboard?.writeText(selected.raw); }}>
        <Icon name="copy" size="sm" />{t("cls.copyPhrase")}
      </button>
      {loading && <p className="small muted m-0" role="status">{t("cls.dictLoading")}</p>}
      {!loading && phrase && error && <p className="small m-0" role="status">{t("cls.dictUnavailable")}</p>}
      {!loading && phrase && !error && !suggestions.length && <p className="small muted m-0" role="status">{t("cls.contextNoResult")}</p>}
      {!phrase && <p className="small muted m-0">{t("cls.dictInput")}</p>}
      {done && saved?.ok && "translation" in saved && <p className="small text-ok m-0">{t("cls.dictSaved", { word: selected.query, translation: saved.translation ?? "" })}</p>}
      {saved && !saved.ok && <p className="small text-bad m-0">{t("cls.dictSaveFailed")}</p>}
      {confirmation && (
        <button type="button" className={styles.wordRow} disabled={saving}
          onClick={() => void add(confirmation.value, { id: confirmation.existing.id, translation: confirmation.existing.translation })}>
          <Icon name="plus" size="sm" />{t("wd.updateTranslation")}
        </button>
      )}
      {suggestions.map((suggestion) => canSave ? (
        <button type="button" className={styles.wordRow} key={suggestion.translation} disabled={saving || !!done} onClick={() => void add(suggestion.translation)}>
          <Icon name="plus" size="sm" /><span>{suggestion.translation}</span>
        </button>
      ) : (
        <div className={styles.wordRow} key={suggestion.translation}><span>{suggestion.translation}</span></div>
      ))}
      {canSave && phrase && !done && (own ? (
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
