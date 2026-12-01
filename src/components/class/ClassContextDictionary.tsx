"use client";

import { useEffect, useRef, useState } from "react";
import { dictionaryQuery } from "@/lib/ai/dictionary";
import { useT } from "@/lib/i18n/client";
import type { WordConfirmation } from "@/lib/student/save-personal-word";
import type { SavedWord } from "./ClassDictionary";
import styles from "./ClassRoom.module.css";

type Selection = { taskId: string; query: string; sentence: string };
type Suggestion = { translation: string; example: string };
type Place = { top: number; left: number; above: boolean };
const sentences = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "sentence" }) : null;
const compact = (text: string) => text.replace(/\s+/g, " ").trim();

function renderedText(range: Range) {
  const contents = range.cloneContents();
  for (const line of contents.querySelectorAll("br")) line.replaceWith(" ");
  return contents.textContent ?? "";
}

function getLessonSelection(): Selection | null {
  const selected = document.getSelection();
  if (!selected || selected.isCollapsed || selected.rangeCount !== 1) return null;
  const range = selected.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const end = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
  const container = start?.closest<HTMLElement>("[data-lesson-context]");
  if (!container?.dataset.lessonContext || !end || !container.contains(end) || start?.closest("button, a, .bld-acts")) return null;

  const selectedText = renderedText(range);
  const query = compact(selectedText).replace(/^\d+(?:\.\d+)*\s+/, "");
  if (!query || query.length > 80) return null;
  const block = start?.closest(".tk-rich p, .tk-title, li") ?? container;
  const full = document.createRange();
  full.selectNodeContents(block);
  const before = full.cloneRange();
  before.setEnd(range.startContainer, range.startOffset);
  const offset = renderedText(before).length;
  const plain = renderedText(full);
  let sentence = compact(plain).slice(0, 320);
  for (const { segment, index } of sentences?.segment(plain) ?? []) {
    if (offset < index || offset + selectedText.length > index + segment.length) continue;
    const next = compact(segment);
    if (next.length <= 320 && next.toLowerCase().includes(query.toLowerCase())) sentence = next;
    break;
  }
  if (!sentence.toLowerCase().includes(query.toLowerCase())) sentence = query;
  return { taskId: container.dataset.lessonContext, query, sentence };
}

function placeFor(range: Range): Place {
  const rect = range.getBoundingClientRect();
  const width = Math.min(340, window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const above = rect.bottom + 180 > window.innerHeight && rect.top > 180;
  return { top: above ? rect.top - 8 : rect.bottom + 8, left, above };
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

  useEffect(() => {
    const down = (event: PointerEvent) => {
      if (popup.current?.contains(event.target as Node)) return;
      setSelected(null);
    };
    const up = (event: PointerEvent) => {
      if (popup.current?.contains(event.target as Node)) return;
      requestAnimationFrame(() => {
        const next = getLessonSelection();
        const key = next ? `${next.taskId}:${next.query}` : "";
        const range = document.getSelection()?.rangeCount ? document.getSelection()?.getRangeAt(0) : null;
        if (key !== shown.current) setSaved(null);
        shown.current = key;
        setSelected((current) => current && next && `${current.taskId}:${current.query}` === key ? current : next);
        setPlace(next && range ? placeFor(range) : null);
      });
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointerup", up);
    return () => {
      document.removeEventListener("pointerdown", down);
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
      if (!controller.signal.aborted) setSuggestions(result.suggestions);
    }).catch(() => {
      if (!controller.signal.aborted) setError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [lessonId, selected]);

  const add = async (translation: string, confirmation?: WordConfirmation) => {
    if (!selected || saving) return;
    setSaving(true);
    try { setSaved(await save(selected.query, translation, confirmation)); } catch { setSaved({ ok: false }); }
    finally { setSaving(false); }
  };

  if (!selected || !place) return null;
  const phrase = dictionaryQuery(selected.query);
  const confirmation = saved?.ok && saved.status === "confirm" ? saved : null;
  return (
    <div ref={popup} className={styles.selectionPop} role="dialog" aria-label={selected.query}
      style={{ top: place.top, left: place.left, transform: place.above ? "translateY(-100%)" : undefined }}
      onPointerDown={(event) => event.preventDefault()}>
      <b lang="en">{selected.query}</b>
      {!phrase && <p className="small muted m-0 mt-1">{t("cls.dictInput")}</p>}
      {loading && <p className="small m-0 mt-1" role="status">{t("cls.dictLoading")}</p>}
      {!loading && phrase && !error && !suggestions.length && <p className="small muted m-0 mt-1" role="status">{t("cls.contextNoResult")}</p>}
      {error && <p className="small m-0 mt-1" role="status">{t("cls.dictUnavailable")}</p>}
      {saved?.ok && (saved.status === "added" || saved.status === "updated") && <p className="small text-ok m-0 mt-1">{t("cls.dictSaved", { word: selected.query, translation: saved.translation ?? "" })}</p>}
      {saved && !saved.ok && <p className="small text-bad m-0 mt-1">{t("cls.dictSaveFailed")}</p>}
      {confirmation && (
        <div className="mt-2">
          <p className="small m-0">{t("wd.addTranslation", { word: confirmation.existing.word, value: confirmation.value })}</p>
          <button type="button" className="btn primary sm mt-2" disabled={saving}
            onClick={() => void add(confirmation.value, { id: confirmation.existing.id, translation: confirmation.existing.translation })}>
            {t("wd.updateTranslation")}
          </button>
        </div>
      )}
      <ul>
        {suggestions.map((suggestion) => (
          <li className="row" key={suggestion.translation}>
            <div className="grow">
              <b>{suggestion.translation}</b>
              <div className="small muted">{t("cls.contextExample")} <span lang="en">{suggestion.example}</span></div>
            </div>
            {canSave && phrase && (
              <button type="button" className="btn secondary sm" disabled={saving} onClick={() => void add(suggestion.translation)}>
                {t("cls.addWord")}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
