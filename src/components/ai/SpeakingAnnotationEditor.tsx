"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { isSpeechObservation, SPEAKING_MANUAL_CATEGORIES, type CheckResult, type Edit, type SpeakingManualCategory } from "@/lib/ai/check-core";
import { useT } from "@/lib/i18n/client";
import { RawSpeakingTranscript, SpeakingFeedback, speakingReviewAnnotations } from "./SpeakingFeedback";

type Fragment = { start: number; end: number };
type Selection = Fragment & { x: number; y: number; above: boolean };
type RemarkFields = Pick<Edit, "corrected" | "explanation"> & { category: SpeakingManualCategory };

function RemarkForm({ original, edit, onSave, onCancel, onDelete, pending }: {
  original: string; edit?: Edit; onSave: (fields: RemarkFields) => void; onCancel: () => void;
  onDelete?: () => void; pending: boolean;
}) {
  const { t } = useT();
  const [category, setCategory] = useState(edit?.category ?? "");
  const [corrected, setCorrected] = useState(edit?.corrected ?? "");
  const [explanation, setExplanation] = useState(edit?.explanation ?? "");
  const valid = !!category && (!!explanation.trim() || (!!corrected.trim() && corrected.trim() !== original));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid && !pending) onSave({ category: category as SpeakingManualCategory, corrected: corrected.trim(), explanation: explanation.trim() });
  };
  return <form className="speech-remark-inputs" onSubmit={submit} onKeyDown={(event) => {
    if (event.key === "Escape" && !pending) { event.preventDefault(); onCancel(); }
  }}>
    <label className="field">{t("air.category")}
      <select className="select sm" autoFocus required value={category} onChange={(event) => setCategory(event.target.value as SpeakingManualCategory)}>
        <option value="" disabled>{t("air.speechChooseCategory")}</option>
        {SPEAKING_MANUAL_CATEGORIES.map((item) => <option key={item} value={item}>{t(`air.cat.${item}`)}</option>)}
      </select>
    </label>
    <label className="field">{t("pl.annotationOriginal")}
      <span className="speech-remark-quote">{original}</span>
    </label>
    <label className="field">{t("pl.annotationProposed")}
      <input className="input sm" maxLength={1000} value={corrected} onChange={(event) => setCorrected(event.target.value)} />
    </label>
    <label className="field">{t("air.expl")}
      <textarea className="textarea sm" rows={2} maxLength={600} value={explanation} onChange={(event) => setExplanation(event.target.value)} />
    </label>
    <div className="flex flex-wrap gap-2">
      <button type="submit" className="btn primary sm" disabled={pending || !valid}>{t("common.save")}</button>
      <button type="button" className="btn plain sm" disabled={pending} onClick={onCancel}>{t("common.cancel")}</button>
      {onDelete && <button type="button" className="btn plain sm" disabled={pending} onClick={onDelete}>{t("common.delete")}</button>}
    </div>
  </form>;
}

export function SpeakingAnnotationEditor({ text, raw, work, pending, save }: {
  text: string; raw?: string; work: CheckResult; pending: boolean;
  save: (edits: Edit[]) => Promise<boolean>;
}) {
  const { t } = useT();
  const anchor = useRef<HTMLDivElement>(null);
  const passage = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [adding, setAdding] = useState<Fragment | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [overlap, setOverlap] = useState(false);
  const keyboardHelp = useId();
  const closeForm = () => { setAdding(null); setEditing(null); setOverlap(false); passage.current?.focus(); };

  useEffect(() => {
    if (adding || editing !== null || pending) return;
    const update = () => {
      const selected = window.getSelection(), content = passage.current, container = anchor.current;
      if (!content || !container || !selected?.rangeCount || selected.isCollapsed) { setSelection(null); return; }
      const range = selected.getRangeAt(0);
      if (!content.contains(range.startContainer) || !content.contains(range.endContainer)) { setSelection(null); return; }
      const before = document.createRange();
      before.selectNodeContents(content);
      before.setEnd(range.startContainer, range.startOffset);
      const start = before.toString().length;
      const original = range.toString();
      const backwards = selected.focusNode === range.startContainer && selected.focusOffset === range.startOffset;
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
      const rect = backwards ? rects[0] : rects.at(-1);
      if (!rect || !original.trim() || text.slice(start, start + original.length) !== original) { setSelection(null); return; }
      const box = container.getBoundingClientRect();
      const above = rect.bottom > window.innerHeight - 80 && rect.top > 65;
      setSelection({ start, end: start + original.length, x: (rect.left + rect.right) / 2 - box.left,
        y: (above ? rect.top : rect.bottom) - box.top, above });
    };
    document.addEventListener("selectionchange", update);
    window.addEventListener("resize", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("resize", update);
    };
  }, [text, adding, editing, pending]);

  const store = async (fragment: Fragment, fields: RemarkFields, id?: number) => {
    const { start, end } = fragment;
    const overlaps = (item: Fragment) => start < item.end && item.start < end;
    if ((id === undefined && work.edits.length >= 200) || work.edits.some((item) => item.id !== id && overlaps(item))
      || (!isSpeechObservation(fields.category) && work.speech?.uncertain.some(overlaps))) {
      setOverlap(true);
      return;
    }
    const original = text.slice(start, end);
    const edits = work.edits.filter((item) => item.id !== id);
    const edit: Edit = { id: id ?? Math.max(0, ...edits.map((item) => item.id)) + 1, start, end, original,
      ...fields, type: "error", severity: "medium", by: "teacher" };
    if (await save([...edits, edit].sort((a, b) => a.start - b.start))) {
      setActive(start);
      closeForm();
    }
  };
  const selectedIndex = active === null ? -1 : work.edits.findIndex((edit) => edit.start === active);

  return <div ref={anchor} className="speech-selection-anchor" onKeyDown={(event) => {
    if (event.key === "Escape" && selection) { window.getSelection()?.removeAllRanges(); setSelection(null); return; }
    if (event.target !== passage.current || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    const selected = window.getSelection();
    const content = passage.current;
    if (!selected?.modify || !content) return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? "forward" : "backward";
    if (!content.contains(selected.anchorNode) || !content.contains(selected.focusNode)) {
      const start = document.createRange();
      start.selectNodeContents(content);
      start.collapse(direction === "forward");
      selected.removeAllRanges();
      selected.addRange(start);
    }
    selected.modify(event.shiftKey ? "extend" : "move", direction, "word");
    if (!content.contains(selected.focusNode)) selected.removeAllRanges();
  }}>
    <span className="sr-only" id={keyboardHelp}>{t("air.speechSelectKeyboard")}</span>
    <SpeakingFeedback text={text} annotations={speakingReviewAnnotations(work.edits, work.speech?.uncertain)} passageRef={passage}
      presentation={{
        passageDescription: keyboardHelp,
        editingIndex: selectedIndex >= 0 ? selectedIndex : undefined,
        onChoose: () => { setActive(null); setEditing(null); setOverlap(false); },
        renderControls: (index) => {
          const edit = work.edits[index];
          if (!edit || adding) return null;
          if (editing !== edit.id) return <button type="button" className="btn plain sm self-start" disabled={pending}
            onClick={() => { setActive(edit.start); setEditing(edit.id); setSelection(null); setOverlap(false); }}>{t("pl.annotationEdit")}</button>;
          return <RemarkForm key={edit.id} original={edit.original} edit={edit} pending={pending} onCancel={closeForm}
            onSave={(fields) => void store(edit, fields, edit.id)}
            onDelete={async () => { if (await save(work.edits.filter((item) => item.id !== edit.id))) { setActive(null); closeForm(); } }} />;
        },
      }} />
    {selection && !adding && editing === null && !pending && <button type="button"
      className={`btn primary sm speech-selection-action${selection.above ? " above" : ""}`}
      style={{ left: `clamp(4.5rem, ${selection.x}px, 100% - 4.5rem)`, top: selection.y }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => { setAdding(selection); setActive(null); setSelection(null); setOverlap(false); window.getSelection()?.removeAllRanges(); }}>
      + {t("air.speechAddRemark")}
    </button>}
    {adding && <RemarkForm original={text.slice(adding.start, adding.end)} pending={pending}
      onCancel={closeForm} onSave={(fields) => void store(adding, fields)} />}
    {overlap && <div className="alert" role="alert">{t(work.edits.length >= 200 ? "air.speechRemarkLimit" : "air.overlap")}</div>}
    {raw !== text && <RawSpeakingTranscript text={raw} />}
  </div>;
}
