"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { lessonHeadword, translationLimit, translationText, type TranslationResult } from "@/lib/ai/lesson-translation";
import { AddDictionaryWord } from "./AddDictionaryWord";
import { dictionaryQuery } from "@/lib/ai/dictionary";
import { useT } from "@/lib/i18n/client";
import type { WordConfirmation } from "@/lib/student/save-personal-word";
import { Icon } from "../Icon";
import type { SavedWord } from "./ClassDictionary";
import { installLessonSelection } from "./lesson-selection";
import styles from "./ClassRoom.module.css";

type Selection = { taskId: string; query: string; sentence: string; raw: string };
type Suggestion = { translation: string; example: string };
type Place = { top: number; left: number; above: boolean; width: number; height: number };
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
  const view = window.visualViewport;
  const x = (view?.offsetLeft ?? 0) + 8;
  const y = (view?.offsetTop ?? 0) + 8;
  const w = Math.max(1, (view?.width ?? window.innerWidth) - 16);
  const h = Math.max(1, (view?.height ?? window.innerHeight) - 16);
  const width = Math.min(260, w);
  const left = Math.max(x, Math.min(rect.left, x + w - width));
  const above = rect.bottom + 180 > y + h && rect.top - y > y + h - rect.bottom;
  const height = Math.min(h, Math.max(172, above ? rect.top - y - 8 : y + h - rect.bottom - 8));
  const top = above ? Math.min(y + h, Math.max(y + height, rect.top - 8))
    : Math.max(y, Math.min(y + h - height, rect.bottom + 8));
  return { top, left, above, width, height };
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
    const anchor = document.getSelection()?.rangeCount ? document.getSelection()?.getRangeAt(0).cloneRange() : null;
    const follow = () => {
      if (anchor) setPlace(placeFor(anchor));
    };
    document.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    window.visualViewport?.addEventListener("resize", follow);
    window.visualViewport?.addEventListener("scroll", follow);
    return () => {
      document.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
      window.visualViewport?.removeEventListener("resize", follow);
      window.visualViewport?.removeEventListener("scroll", follow);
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
  const query = selected.query;
  const [result, setResult] = useState<TranslationResult>();
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastMeaning, setLastMeaning] = useState("");
  const [saved, setSaved] = useState<SavedWord | null>(null);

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

  const phrase = lessonHeadword(selected.raw);
  const add = async (translation: string, confirmation?: WordConfirmation) => {
    if (!phrase || !translation.trim() || saving) return;
    setSaving(true);
    setLastMeaning(translation.trim());
    try { setSaved(await save(phrase, translation.trim(), confirmation)); } catch { setSaved({ ok: false }); }
    finally { setSaving(false); }
  };


  const confirmation = saved?.ok && saved.status === "confirm" ? saved : null;
  const done = saved?.ok && (saved.status === "added" || saved.status === "updated" || saved.status === "existing");
  const output = result && "translations" in result ? result : null;
  const translations = translateV2 ? output?.translations ?? [] : suggestions.map(item => item.translation);
  const canAdd = canSave && !!phrase && !done && !confirmation;
  const message = !translationText(query) ? (query.length > translationLimit
    ? (ru ? `Выделите до ${translationLimit} символов` : `Select up to ${translationLimit} characters`) : t("cls.dictInput"))
    : translateV2 && result && "error" in result
      ? result.error === "limit" ? t("cls.dictLimit") : result.error === "timeout"
        ? (ru ? "Время ожидания истекло" : "Translation timed out") : t("cls.dictUnavailable")
      : error ? t("cls.dictUnavailable") : loading || (translateV2 && !result) ? t("cls.dictLoading") : t("cls.contextNoResult");
  const manual = ru ? "Свой перевод" : "Your translation";
  return createPortal(
    <div ref={popup} className={styles.wordPop} data-word-pop data-source={output?.source} role="dialog" aria-label={selected.raw}
      style={{ top: place.top, left: place.left, width: place.width, maxHeight: place.height,
        transform: place.above ? "translateY(-100%)" : undefined }}
      onPointerDown={event => { if (!(event.target as HTMLElement).closest("input")) event.preventDefault(); }}>
      <div className={styles.wordHead}>
        <b lang="en">{phrase ?? selected.raw}</b>
        <button type="button" className="iconbtn" aria-label={t("tk.listen")} onClick={() => speak(phrase ?? selected.raw)}>
          <Icon name="sound" size="sm" />
        </button>
      </div>
      {translations.length ? translations.map(translation =>
        <div className={styles.wordRow} key={translation}>
          <span lang="ru">{output?.source === "yandex-translate" && <span className="sr-only">{ru ? "Яндекс Перевод" : "Yandex Translate"} — </span>}{translation}</span>
          {!translateV2 && canAdd && <button type="button" className="iconbtn" disabled={saving}
            aria-label={t("cls.dictAdd", { translation })} onClick={() => void add(translation)}><Icon name="plus" size="sm" /></button>}
        </div>) : <span role="status" className="small muted">{message}</span>}
      {translateV2 && canAdd && !saving && !custom.trim() && result &&
        <AddDictionaryWord lessonId={lessonId} query={query} taskId={selected.taskId} sentence={selected.sentence}
          displayed={translations[0]} add={add} />}
      {confirmation && <>
        <button type="button" className="btn secondary sm" disabled={saving}
          onClick={() => void add(confirmation.value, { id: confirmation.existing.id, translation: confirmation.existing.translation })}>
          {t("wd.updateTranslation")} · {confirmation.value}
        </button>
        <button type="button" className="btn plain sm" disabled={saving} onClick={() => setSaved(null)}>{t("common.cancel")}</button>
      </>}
      {canAdd && <form className={styles.wordOwn} onSubmit={event => { event.preventDefault(); void add(custom); }}>
        <input value={custom} maxLength={200} placeholder={manual} aria-label={manual} disabled={saving}
          onChange={event => setCustom(event.target.value)} />
        {!!custom.trim() && <button type="submit" className="iconbtn" aria-label={t("cls.dictAdd", { translation: custom })} disabled={saving}>
          <Icon name="plus" size="sm" />
        </button>}
      </form>}
      {done && saved?.ok && "translation" in saved && <p role="status" className="small text-ok m-0">{t("cls.dictSaved", { word: phrase ?? query, translation: lastMeaning })}</p>}
      {saved && !saved.ok && <p className="small text-bad m-0">{t("cls.dictSaveFailed")}</p>}
    </div>, document.body,
  );
}
