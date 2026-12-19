"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/Dialog";
import { AnnotatedResponse } from "@/components/placement/AnnotatedResponse";
import { useT } from "@/lib/i18n/client";
import { languageLabels, type CheckpointEdit } from "@/lib/checkpoints/language";
import { availableCategory, noteCategories, noteExplanation, type NoteCategory, type NoteInput } from "@/lib/checkpoints/notes";

type Anchor = Pick<NoteInput, "index" | "start" | "end" | "original">;
export type NoteDecision = { note: NoteInput } | { index: number; dismissed: boolean };

function NoteForm({ anchor, edit, speech, error, saving, close, save }: {
  anchor: Anchor; edit?: CheckpointEdit; speech: boolean; error: string; saving: boolean;
  close: () => void; save: (input: NoteInput) => void;
}) {
  const { lang } = useT();
  const text = (ru: string, en: string) => lang === "ru" ? ru : en;
  const [category, choose] = useState<NoteCategory>(noteCategories.find(c => c === edit?.category) ?? "grammar");
  const observation = category === "pronunciation" || category === "transcription";
  const [remove, setRemove] = useState(Boolean(edit && !edit.corrected && !observation));
  const [checked, setChecked] = useState(edit?.category === "pronunciation");
  const [corrected, setCorrected] = useState(edit?.corrected ?? "");
  const [explanation, explain] = useState(edit?.explanation ?? "");
  const [options, alternatives] = useState(edit?.alternatives?.join("\n") ?? "");
  const [suggest, setSuggest] = useState(edit?.kind === "suggestion");
  const lines = options.split("\n").map(v => v.trim()).filter(Boolean);
  const invalid = lines.length > 5 || lines.some(v => v.length > 500);
  const valid = !invalid && (category !== "pronunciation" || checked) &&
    (observation || remove || (corrected.trim() && corrected.trim() !== anchor.original));
  return <Dialog open title={edit ? text("Изменить пометку", "Edit annotation") : text("Новая пометка", "New annotation")}
    locked={saving} onClose={close}>
    <fieldset className="grid gap-3 min-w-0" disabled={saving}>
      <div>
        <span className="small muted">{text("Исходный вариант", "Original")}</span>
        <blockquote className="m-0 p-3 rounded-xl bg-[var(--surface2)] max-h-32 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{anchor.original}</blockquote>
      </div>
      <label className="field">{text("Категория", "Category")}
        <select className="input" value={category} onChange={event => {
          const value = event.target.value as NoteCategory;
          if (value === "pronunciation" || value === "transcription" || observation) {
            explain(value === edit?.category ? edit.explanation : "");
            alternatives(value === edit?.category ? edit.alternatives?.join("\n") ?? "" : "");
            setRemove(false); setChecked(false);
          }
          choose(value);
        }}>
          {noteCategories.filter(c => availableCategory(c, speech)).map(c =>
            <option key={c} value={c}>{languageLabels[c][lang === "ru" ? 0 : 1]}</option>)}
        </select>
      </label>
      {observation ? category === "pronunciation" ?
        <label><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /> {text("Сверено с записью. Показать ученику без вычета.", "Checked against audio. Share without deduction.")}</label>
        : <p className="small muted m-0">{text("Только для учителя, без вычета. Сам текст можно исправить в поле «Расшифровка».", "Private, no deduction. Edit the transcript separately to change its text.")}</p>
        : <label><input type="checkbox" checked={suggest} onChange={e => setSuggest(e.target.checked)} /> {text("Рекомендация без вычета", "Suggestion without deduction")}</label>}
      {!remove && <label className="field">{text("Предлагаемый вариант", "Proposed correction")}{observation && text(" · необязательно", " · optional")}
        <textarea rows={2} className="textarea" maxLength={2000} value={corrected} onChange={e => setCorrected(e.target.value)} />
      </label>}
      {!observation && <label><input type="checkbox" checked={remove} onChange={e => setRemove(e.target.checked)} /> {text("Убрать фрагмент", "Remove fragment")}</label>}
      <label className="field">{text("Другие варианты · по одному на строку", "Alternatives · one per line")}
        <textarea rows={2} className="textarea" value={options} maxLength={2504} onChange={e => alternatives(e.target.value)} />
      </label>
      {invalid && <span role="alert">{text("До 5 вариантов по 500 символов.", "Up to 5 alternatives, 500 characters each.")}</span>}
      <label className="field">{text("Объяснение · необязательно", "Explanation · optional")}
        <textarea rows={3} className="textarea" value={explanation} maxLength={2000} onChange={e => explain(e.target.value)} />
      </label>
      {edit?.decision === "dismissed" && <span>{text("Пометка останется снятой, пока вы её не вернёте.", "This annotation stays dismissed until restored.")}</span>}
      {error && <span role="alert" className="alert">{error}</span>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn primary sm" disabled={!valid} onClick={() => save({ ...anchor, category, checked,
          kind: suggest ? "suggestion" : "error", corrected: remove ? "" : corrected, explanation, remove, alternatives: lines })}>
          {text("Сохранить пометку", "Save annotation")}
        </button>
        <button type="button" className="btn secondary sm" onClick={close}>{text("Отмена", "Cancel")}</button>
      </div>
    </fieldset>
  </Dialog>;
}

export function CheckpointAnnotations({ source, speech, draft, disabled, saving, error, editor, open, onDecision }: {
  source: string; speech: boolean; draft: CheckpointEdit[]; disabled: boolean; saving: boolean; error: string;
  editor?: Anchor; open: (anchor?: Anchor) => void; onDecision: (decision: NoteDecision) => void;
}) {
  const { lang } = useT();
  const text = (ru: string, en: string) => lang === "ru" ? ru : en;
  const passage = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [selection, select] = useState<(Anchor & { top: number; above: boolean })>();
  useEffect(() => {
    if (disabled) return;
    function update() {
      const current = window.getSelection(), content = passage.current;
      if (!content || !container.current || !current?.rangeCount || current.isCollapsed) return select(undefined);
      const range = current.getRangeAt(0);
      if (!content.contains(range.startContainer) || !content.contains(range.endContainer)) return select(undefined);
      const before = document.createRange();
      before.selectNodeContents(content);
      before.setEnd(range.startContainer, range.startOffset);
      const raw = range.toString(), original = raw.trim();
      const start = before.toString().length + raw.length - raw.trimStart().length;
      const end = start + original.length;
      const backwards = current.focusNode === range.startContainer && current.focusOffset === range.startOffset;
      const rect = [...range.getClientRects()].filter(r => r.width).at(backwards ? 0 : -1);
      if (!rect || !original || source.slice(start, end) !== original) return select(undefined);
      const index = draft.findIndex(e => e.decision !== "dismissed" && e.start === start && e.end === end);
      const above = rect.bottom > window.innerHeight - 80;
      select({ start, end, original, index: index < 0 ? undefined : index, above,
        top: (above ? rect.top : rect.bottom) - container.current.getBoundingClientRect().top });
    }
    document.addEventListener("selectionchange", update);
    window.addEventListener("resize", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("resize", update);
    };
  }, [source, draft, disabled]);

  function begin({ start, end, original, index }: Anchor) {
    select(undefined);
    window.getSelection()?.removeAllRanges();
    open({ start, end, original, index });
  }
  return <div className="checkpoint-language-columns">
    <div>
      <h4 className="mt-0 mb-2">{speech ? text("Текст расшифровки", "Transcript text") : text("Текст ученика", "Student response")}</h4>
      <p className="small muted">{text("Выделите фразу, чтобы добавить пометку. С клавиатуры — Shift + ←/→, затем Ctrl + Enter.", "Select a phrase to annotate it. Keyboard: Shift + ←/→, then Ctrl + Enter.")}</p>
      <div ref={container} className="speech-selection-anchor" onKeyDown={event => {
        if (disabled || event.target !== passage.current) return;
        if (event.key === "Escape") { window.getSelection()?.removeAllRanges(); select(undefined); return; }
        if (selection && (event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); begin(selection); return; }
        const current = window.getSelection(), content = passage.current;
        if (!content || !current?.modify || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        const forward = event.key === "ArrowRight";
        if (!content.contains(current.anchorNode) || !content.contains(current.focusNode)) {
          current.collapse(content, forward ? 0 : content.childNodes.length);
        }
        current.modify(event.shiftKey ? "extend" : "move", forward ? "forward" : "backward", "word");
        if (!content.contains(current.focusNode)) current.removeAllRanges();
      }}>
        <AnnotatedResponse passageRef={passage} text={source} kind={speech ? "speaking" : "writing"}
          edits={draft.filter(e => e.decision !== "dismissed").map(e => ({ ...e, explanation: noteExplanation(e) }))} />
        {selection && !disabled && <button type="button" className={"speech-selection-action btn primary sm" + (selection.above ? " above" : "")}
          style={{ left: "50%", top: selection.top }} disabled={selection.original.length > 2000}
          onMouseDown={e => e.preventDefault()} onClick={() => begin(selection)}>
          {selection.original.length > 2000 ? text("До 2000 знаков", "Select up to 2000 characters") :
            selection.index === undefined ? text("Добавить пометку", "Add annotation") : text("Править выделенное", "Edit selected annotation")}
        </button>}
      </div>
    </div>
    <div>
      <h4 className="mt-0 mb-2">{text("Пометки ИИ и преподавателя", "AI and teacher annotations")}</h4>
      {!draft.length ? <p className="muted small m-0">{text("Пока нет пометок. Можно добавить свою или проверить язык с ИИ.", "No annotations yet. Add one or run AI review.")}</p> :
        <ul className="checkpoint-language-notes">
          {draft.map((e, index) => {
            const dismissed = e.decision === "dismissed";
            const category = languageLabels[e.category as NoteCategory];
            return <li key={index} data-dismissed={dismissed}>
              <span className="small muted">{category?.[lang === "ru" ? 0 : 1]} · {e.teacher === "added" ? text("Преподаватель", "Teacher")
                : e.teacher ? text("Исправлено преподавателем", "Edited by teacher") : text("ИИ", "AI")}
                {dismissed ? text(" · Пометка снята", " · Dismissed") : e.kind !== "error" && text(" · Без вычета", " · No deduction")}</span>
              <p className="m-0">{e.original}{e.corrected ? <> → <strong>{e.corrected}</strong></> :
                e.kind !== "uncertain" && e.kind !== "context" && text(" → убрать", " → remove")}</p>
              {!!e.alternatives?.length && <span className="small">{text("Другие варианты", "Alternatives")} · {e.alternatives.join(" / ")}</span>}
              {e.explanation && <p className="small m-0 whitespace-pre-line">{e.explanation}</p>}
              <div className="flex flex-wrap gap-1">
                <button type="button" className="btn tinted sm" disabled={disabled}
                  onClick={() => begin({ ...e, index })}>{text("Изменить пометку", "Edit annotation")}</button>
                <button type="button" className="btn plain sm" disabled={disabled} onClick={() => onDecision({ index, dismissed: !dismissed })}>
                  {dismissed ? text("Вернуть пометку", "Restore annotation") : text("Снять пометку", "Dismiss annotation")}
                </button>
              </div>
            </li>;
          })}
        </ul>}
    </div>
    {editor && <NoteForm anchor={editor} edit={editor.index === undefined ? undefined : draft[editor.index]}
      close={() => open()} error={error} speech={speech} saving={saving} save={note => onDecision({ note })} />}
  </div>;
}
