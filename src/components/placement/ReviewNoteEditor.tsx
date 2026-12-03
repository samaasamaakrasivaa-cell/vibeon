"use client";

import { useId, useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { formattedNoteRun, NOTE_COLORS, noteRuns, type NoteRun } from "@/lib/placement/review-format";
import { RichNote, isReviewNoteHeading } from "./RichNote";

function fillEditor(root: HTMLElement, value: string) {
  root.replaceChildren();
  if (!value) return;
  for (const line of value.split("\n")) {
    const row = document.createElement("div");
    if (isReviewNoteHeading(line)) row.className = "rich-note-h";
    for (const run of noteRuns(line)) {
      let node: Node = document.createTextNode(run.text);
      for (const tag of [run.bold && "strong", run.italic && "em", run.color && "span"]) {
        if (!tag) continue;
        const el = document.createElement(tag);
        if (tag === "span" && run.color) el.style.color = NOTE_COLORS[run.color];
        el.append(node);
        node = el;
      }
      row.append(node);
    }
    if (!line) row.append(document.createElement("br"));
    root.append(row);
  }
}

function readEditor(root: HTMLElement) {
  const lines: NoteRun[][] = [[]];
  const add = (text: string, style: Omit<NoteRun, "text">) => {
    const parts = text.split("\n");
    for (const [index, part] of parts.entries()) {
      if (index) lines.push([]);
      if (!part) continue;
      const line = lines[lines.length - 1];
      const last = line.at(-1);
      if (last && last.bold === style.bold && last.italic === style.italic && last.color === style.color) last.text += part;
      else line.push({ ...style, text: part });
    }
  };
  function walk(node: Node, style: Omit<NoteRun, "text">) {
    if (node.nodeType === Node.TEXT_NODE) {
      add((node.textContent ?? "").replace(/\u00a0/g, " "), style);
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.tagName === "BR") {
      if (node.parentNode?.childNodes.length !== 1) lines.push([]);
      return;
    }
    const block = /^(DIV|P)$/.test(node.tagName);
    if (block && lines.at(-1)?.length) lines.push([]);
    const cssColor = node.style.color || node.getAttribute("color") || "";
    const color = (Object.keys(NOTE_COLORS) as (keyof typeof NOTE_COLORS)[]).find((key) => {
      const hex = NOTE_COLORS[key];
      const rgb = hex.slice(1).match(/../g)!.map((pair) => parseInt(pair, 16)).join(", ");
      return cssColor.toLowerCase() === hex || cssColor === `rgb(${rgb})`;
    });
    const nested = {
      bold: /^(B|STRONG)$/.test(node.tagName) || node.style.fontWeight === "bold" || Number(node.style.fontWeight) >= 600 || style.bold,
      italic: /^(I|EM)$/.test(node.tagName) || node.style.fontStyle === "italic" || style.italic,
      color: cssColor ? color : style.color,
    };
    node.childNodes.forEach((child) => walk(child, nested));
    if (block && node.nextSibling) lines.push([]);
  }
  root.childNodes.forEach((child) => walk(child, {}));
  return lines.map((line) => line.map(formattedNoteRun).join("")).join("\n").replace(/^\n+|\n+$/g, "");
}

export function ReviewNoteEditor({ value, onChange, label, placeholder, id, locked = false, maxLength }: {
  value: string; onChange: (value: string) => void; label: string; placeholder?: string;
  id?: string; locked?: boolean; maxLength: number;
}) {
  const { t } = useT();
  const generatedId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const selected = useRef<Range | null>(null);
  const lastValue = useRef<string | null>(null);
  const [limited, setLimited] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || locked || lastValue.current === value) return;
    fillEditor(el, value);
    lastValue.current = value;
    selected.current = null;
  }, [value, locked]);
  useEffect(() => {
    if (locked) lastValue.current = null;
  }, [locked]);
  if (locked) return <div className="critnote critnote-view">{value && <RichNote text={value} />}</div>;

  function remember() {
    const selection = document.getSelection();
    if (selection?.rangeCount && ref.current?.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      selected.current = selection.getRangeAt(0).cloneRange();
    }
  }
  function save() {
    const el = ref.current;
    if (!el) return;
    const text = readEditor(el);
    if (text.length > maxLength) {
      setLimited(true);
      fillEditor(el, value);
      selected.current = null;
      return;
    }
    setLimited(false);
    lastValue.current = text;
    if (text !== value) onChange(text);
    remember();
  }
  function format(command: string, color?: string) {
    const el = ref.current;
    if (!el) return;
    remember();
    const range = selected.current;
    if (!range || !el.contains(range.commonAncestorContainer)) return;
    el.focus();
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.execCommand(command, false, color);
    save();
  }

  return <div className="placement-note-editor">
    <div role="group" aria-label={t("pl.noteFormatting")} className="placement-note-tools">
      <button type="button" className="btn plain sm" title={t("pl.noteBold")} aria-label={t("pl.noteBold")} onMouseDown={(e) => e.preventDefault()} onClick={() => format("bold")}><strong>B</strong></button>
      <button type="button" className="btn plain sm" title={t("pl.noteItalic")} aria-label={t("pl.noteItalic")} onMouseDown={(e) => e.preventDefault()} onClick={() => format("italic")}><em>I</em></button>
      {(["red", "blue", "green"] as const).map((color) => (
        <button key={color} type="button" className="btn plain sm" aria-label={t(`pl.noteColor.${color}`)} title={t(`pl.noteColor.${color}`)}
          style={{ color: NOTE_COLORS[color] }} onMouseDown={(e) => e.preventDefault()} onClick={() => format("foreColor", NOTE_COLORS[color])}>●</button>
      ))}
      <button type="button" className="btn plain sm" title={t("pl.noteClear")} onMouseDown={(e) => e.preventDefault()} onClick={() => format("removeFormat")}>{t("pl.noteClear")}</button>
    </div>
    <div ref={ref} id={id ?? generatedId} className="critnote critnote-edit" contentEditable role="textbox"
      aria-multiline="true" spellCheck data-placeholder={placeholder} aria-label={label} suppressContentEditableWarning
      onInput={save} onBlur={remember} onPointerUp={remember} onKeyUp={remember}
      onPaste={(event) => {
        event.preventDefault();
        document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
      }}
      onDrop={(event) => event.preventDefault()} />
    {limited && <p className="small m-0" role="status">{t("pl.noteLimit")}</p>}
  </div>;
}
