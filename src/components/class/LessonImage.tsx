"use client";

import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { Icon } from "@/components/Icon";
import {
  IMAGE_COORDINATES, IMAGE_STROKES, MAX_IMAGE_NOTE_LENGTH, MAX_IMAGE_STROKE_POINTS,
  type ImageAnnotationEdit, type ImageLayer, type ImageMark, type ImagePoint,
} from "@/lib/class/image-annotations";
import { useT } from "@/lib/i18n/client";
import styles from "./LessonImage.module.css";

const tools = [
  ["pen", "cls.photoPen", "pencil"],
  ["marker", "cls.photoHighlighter", "highlighter"],
  ["rect", "bd.rect", "outlineRect"],
  ["text", "bd.text", null],
  ["eraser", "bd.eraser", "eraser"],
] as const;

type Tool = (typeof tools)[number][0];
type Drawing = Extract<ImageMark, { kind: "pen" | "marker" | "rect" }>;
type TextMark = Extract<ImageMark, { kind: "text" }>;
type NotePointer = (event: PointerEvent<HTMLSpanElement>, mark: TextMark) => void;

function photoPoint(event: MouseEvent<HTMLElement>, photo = event.currentTarget): ImagePoint {
  const box = photo.getBoundingClientRect();
  return [
    Math.round(((event.clientX - box.left) / box.width) * IMAGE_COORDINATES),
    Math.round(((event.clientY - box.top) / box.height) * IMAGE_COORDINATES),
  ];
}

const bounded = (n: number) => Math.max(0, Math.min(IMAGE_COORDINATES, n));
const insidePhoto = ([x, y]: ImagePoint): ImagePoint => [bounded(x), bounded(y)];

function pinStyle([x, y]: ImagePoint) {
  const horizontal = 100 * x / IMAGE_COORDINATES;
  const vertical = 100 * y / IMAGE_COORDINATES;
  // Anchor the same relative point of the label and the photo so a label that fits does not cross an edge.
  return {
    left: `${horizontal}%`, top: `${vertical}%`,
    transform: `translate(${-horizontal}%, ${-vertical}%)`,
  };
}

function Ink({ mark, hit = false }: { mark: Exclude<ImageMark, TextMark>; hit?: boolean }) {
  const shape = mark.kind === "rect" || mark.kind === "ellipse";
  const wide = mark.kind === "marker";
  const style = {
    fill: "none", stroke: hit ? "transparent" : shape ? "#f03e38" : wide ? "#ffd538" : "#1266d0",
    strokeWidth: hit ? 28 : shape ? 3 : mark.width ?? IMAGE_STROKES[mark.kind].defaultWidth,
    opacity: hit || !wide ? 1 : 0.55,
    vectorEffect: "non-scaling-stroke" as const,
    className: hit ? styles.inkTarget : undefined,
  };
  if (mark.kind === "rect" || mark.kind === "ellipse") {
    const [x, y] = mark.start, [endX, endY] = mark.end;
    const w = Math.abs(x - endX), h = Math.abs(y - endY);
    return mark.kind === "rect"
      ? <rect {...style} x={Math.min(x, endX)} y={Math.min(y, endY)} width={w} height={h} />
      : <ellipse {...style} cx={(x + endX) / 2} cy={(y + endY) / 2} rx={w / 2} ry={h / 2} />;
  }
  const points = mark.points.length === 1 ? [mark.points[0], [mark.points[0][0] + 1, mark.points[0][1]]] : mark.points;
  return <polyline {...style} points={points.map(([x, y]) => `${x},${y}`).join(" ")} strokeLinecap="round" strokeLinejoin="round" />;
}

function Marks({ marks, erase, drag }: {
  marks: ImageMark[]; erase?: (id: string) => void;
  drag?: { start: NotePointer; move: (event: PointerEvent<HTMLSpanElement>) => void;
    end: (event: PointerEvent<HTMLSpanElement>) => void; cancel: (event: PointerEvent<HTMLSpanElement>) => void };
}) {
  return <>
    <svg className={styles.ink} viewBox={`0 0 ${IMAGE_COORDINATES} ${IMAGE_COORDINATES}`} preserveAspectRatio="none" aria-hidden="true">
      {marks.map((mark) => mark.kind !== "text" && (
        <g key={mark.id} data-mark={mark.kind} onClick={erase && mark.editable ? () => erase(mark.id) : undefined}>
          <Ink mark={mark} />
          {erase && mark.editable && <Ink mark={mark} hit />}
        </g>
      ))}
    </svg>
    {marks.map((mark) => {
      if (mark.kind !== "text") return null;
      const movable = drag && mark.editable;
      const erasable = erase && mark.editable;
      return <span key={mark.id} data-mark="text" className={`${styles.note} ${movable ? styles.movable : erasable ? styles.erasable : ""}`}
        style={pinStyle(mark.at)} onClick={erasable ? () => erase(mark.id) : undefined}
        onPointerDown={movable ? (event) => drag.start(event, mark) : undefined}
        onPointerMove={movable ? drag.move : undefined} onPointerUp={movable ? drag.end : undefined}
        onLostPointerCapture={movable ? drag.cancel : undefined}>{mark.text}</span>;
    })}
  </>;
}

export function LessonImage({ src, alt, className, layer, onEdit }: {
  src: string; alt: string; className: string; layer?: ImageLayer;
  onEdit?: (edit: ImageAnnotationEdit) => Promise<ImageLayer | null>;
}) {
  const { t } = useT();
  const [tool, setTool] = useState<Tool | null>(null);
  const [touchDraw, setTouchDraw] = useState(false);
  const [widths, setWidths] = useState<Record<keyof typeof IMAGE_STROKES, number>>({
    pen: IMAGE_STROKES.pen.defaultWidth, marker: IMAGE_STROKES.marker.defaultWidth,
  });
  const [zoom, setZoom] = useState(false);
  const [draft, setDraft] = useState<Drawing | null>(null);
  const [label, setLabel] = useState<{ id: string; at: ImagePoint; text: string } | null>(null);
  const [saved, setSaved] = useState<ImageLayer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const picture = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ pointer: number; mark: Drawing } | null>(null);
  const noteGesture = useRef<{ pointer: number; mark: TextMark; start: ImagePoint } | null>(null);
  const [moving, setMoving] = useState<TextMark | null>(null);
  const canEdit = !!onEdit;
  useEffect(() => {
    if (canEdit) return;
    gesture.current = null;
    noteGesture.current = null;
    setTool(null);
    setTouchDraw(false);
    setDraft(null);
    setMoving(null);
    setLabel(null);
  }, [canEdit]);
  const marks = ((saved?.revision ?? 0) > (layer?.revision ?? 0) ? saved : layer)?.marks ?? [];
  const visibleMarks = draft && !marks.some(({ id }) => id === draft.id) ? [...marks, draft]
    : moving ? marks.map((mark) => mark.id === moving.id ? moving : mark) : marks;
  const active = onEdit ? tool : null;
  const strokeTool = active === "pen" || active === "marker" ? active : null;
  const lastEditable = marks.findLast((mark) => mark.editable);

  const save = async (edit: ImageAnnotationEdit) => {
    if (!onEdit || busy) return false;
    setBusy(true);
    setError(false);
    try {
      const updated = await onEdit(edit);
      if (updated) setSaved(updated);
      else setError(true);
      return !!updated;
    } catch {
      setError(true);
      return false;
    } finally { setBusy(false); }
  };

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (!active || active === "eraser" || active === "text" || busy || label || gesture.current || noteGesture.current ||
      event.button !== 0 || !event.isPrimary || (event.pointerType === "touch" && !touchDraw)) return;
    const at = insidePhoto(photoPoint(event));
    const id = crypto.randomUUID();
    const mark: Drawing = active === "rect"
      ? { kind: active, id, start: at, end: at }
      : { kind: active, id, points: [at], width: widths[active] };
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, mark };
    setDraft(mark);
  };

  const update = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return null;
    const at = insidePhoto(photoPoint(event)), { mark } = current;
    if (mark.kind === "rect") current.mark = { ...mark, end: at };
    else {
      const points = mark.points.length >= MAX_IMAGE_STROKE_POINTS
        ? mark.points.filter((_, i) => i % 2 === 0) : mark.points;
      const previous = points.at(-1)!;
      if (previous[0] !== at[0] || previous[1] !== at[1]) current.mark = { ...mark, points: [...points, at] };
    }
    setDraft(current.mark);
    return current.mark;
  };

  const complete = async (event: PointerEvent<HTMLDivElement>) => {
    const mark = update(event);
    if (!mark) return;
    gesture.current = null;
    if (mark.kind !== "rect" || (mark.start[0] !== mark.end[0] && mark.start[1] !== mark.end[1]))
      await save({ op: "add", mark });
    setDraft(null);
  };

  const moveNote = (event: PointerEvent<HTMLSpanElement>) => {
    const current = noteGesture.current;
    if (!current || current.pointer !== event.pointerId || !picture.current) return null;
    const [x, y] = photoPoint(event, picture.current);
    const at = insidePhoto([current.mark.at[0] + x - current.start[0], current.mark.at[1] + y - current.start[1]]);
    const note = { ...current.mark, at };
    setMoving(note);
    return note;
  };

  const drag = onEdit && active !== "eraser" && !label ? {
    start: (event: PointerEvent<HTMLSpanElement>, mark: TextMark) => {
      if (!picture.current || busy || gesture.current || noteGesture.current || event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      noteGesture.current = { mark, pointer: event.pointerId, start: photoPoint(event, picture.current) };
    },
    move: moveNote,
    end: async (event: PointerEvent<HTMLSpanElement>) => {
      const note = moveNote(event);
      if (!note) return;
      const original = noteGesture.current!.mark.at;
      noteGesture.current = null;
      if (note.at[0] !== original[0] || note.at[1] !== original[1])
        await save({ op: "moveText", id: note.id, at: note.at });
      setMoving(null);
    },
    cancel: (event: PointerEvent<HTMLSpanElement>) => {
      if (noteGesture.current?.pointer !== event.pointerId) return;
      noteGesture.current = null;
      setMoving(null);
    },
  } : undefined;
  const erase = active === "eraser" ? (id: string) => { void save({ op: "remove", id }); } : undefined;

  return <div className={className || undefined}>
    <div className={styles.picture} ref={picture}>
      <img src={src} alt={alt} draggable={false} />
      <Marks marks={visibleMarks} drag={drag} erase={erase} />
      {active && active !== "eraser" && <div className={`${styles.draw} ${touchDraw ? styles.touchDraw : ""}`} aria-hidden="true" onPointerDown={start}
        onClick={(event) => {
          if (active === "text" && !busy && !label) {
            setLabel({ id: crypto.randomUUID(), at: insidePhoto(photoPoint(event)), text: "" });
          }
        }} onPointerMove={update} onPointerUp={complete}
        onLostPointerCapture={(event) => {
          if (gesture.current?.pointer !== event.pointerId) return;
          gesture.current = null;
          setDraft(null);
        }} />}
      {!active && <button type="button" className={styles.zoomTarget} aria-label={t("cls.photoZoom")} onClick={() => setZoom(true)} />}
      {onEdit && label && <form className={styles.label} style={pinStyle(label.at)} onSubmit={async (event) => {
        event.preventDefault();
        const text = label.text.trim();
        if (text && await save({ op: "add", mark: { id: label.id, kind: "text", at: label.at, text } })) setLabel(null);
      }} onKeyDown={(event) => { if (!busy && event.key === "Escape") setLabel(null); }}>
        <input autoFocus aria-label={t("bd.text")} placeholder={t("bd.text")} className="input" value={label.text}
          readOnly={busy} maxLength={MAX_IMAGE_NOTE_LENGTH} onChange={(event) => setLabel({ ...label, text: event.target.value })} />
        <button type="submit" className="iconbtn" aria-label={t("common.save")} disabled={busy || !label.text.trim()}><Icon name="check" size="sm" /></button>
        <button type="button" className="iconbtn" aria-label={t("common.cancel")} disabled={busy} onClick={() => setLabel(null)}><Icon name="close" size="sm" /></button>
      </form>}
    </div>
    {onEdit && <div role="group" aria-label={t("cls.photoTools")} className={styles.tools}>
      {tools.map(([kind, key, icon]) => (
        <button key={kind} type="button" className="iconbtn" title={t(key)} aria-label={t(key)} aria-pressed={kind === tool}
          disabled={busy || !!label} onClick={() => {
            setTool(tool === kind ? null : kind);
            setTouchDraw(false);
          }}>
          {icon ? <Icon name={icon} size="sm" /> : <span aria-hidden="true">T</span>}
        </button>
      ))}
      <button type="button" className="iconbtn" title={t("bd.undo")} aria-label={t("bd.undo")} disabled={busy || !lastEditable || !!label}
        onClick={() => { if (lastEditable) void save({ op: "remove", id: lastEditable.id }); }}><Icon name="undo" size="sm" /></button>
      {active && active !== "text" && active !== "eraser" &&
        <button type="button" className={`btn secondary sm ${styles.touchMode}`} aria-pressed={touchDraw}
          disabled={busy} onClick={() => setTouchDraw(!touchDraw)}>
          {t(touchDraw ? "cls.photoTouchScroll" : "cls.photoTouchDraw")}
        </button>}
      {strokeTool && <label className={styles.thickness}>
        {t("cls.photoThickness")}
        <input type="range" min={IMAGE_STROKES[strokeTool].min} max={IMAGE_STROKES[strokeTool].max} value={widths[strokeTool]}
          onChange={(event) => setWidths({ ...widths, [strokeTool]: Number(event.target.value) })} />
      </label>}
    </div>}
    {error && <p className="small text-bad" role="alert">{t("cls.photoSaveFailed")}</p>}
    {zoom && <div className="tk-zoom" role="dialog" aria-modal aria-label={t("cls.photoZoom")} onClick={() => setZoom(false)}
      onKeyDown={(event) => { if (event.key === "Escape") setZoom(false); }}>
      <div className={styles.zoomPicture}><img src={src} alt={alt} /><Marks marks={marks} /></div>
      <button autoFocus type="button" className="tk-zoom-x" aria-label={t("common.close")}><Icon name="close" /></button>
    </div>}
  </div>;
}
