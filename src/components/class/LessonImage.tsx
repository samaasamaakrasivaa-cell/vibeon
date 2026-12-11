"use client";

import { useRef, useState, type PointerEvent } from "react";
import { Icon } from "@/components/Icon";
import {
  IMAGE_COORDINATES, MAX_IMAGE_NOTE_LENGTH, MAX_IMAGE_STROKE_POINTS,
  type ImageAnnotationEdit, type ImageLayer, type ImageMark, type ImagePoint,
} from "@/lib/class/image-annotations";
import { useT } from "@/lib/i18n/client";
import styles from "./LessonImage.module.css";

const tools = [
  ["pen", "bd.pen", "pencil"],
  ["marker", "bd.marker", "pencilI"],
  ["ellipse", "bd.ellipse", null],
  ["text", "bd.text", null],
] as const;

type Tool = ImageMark["kind"];
type Drawing = Exclude<ImageMark, { kind: "text" }>;

function markPoint(event: PointerEvent<HTMLElement>): ImagePoint {
  const box = event.currentTarget.getBoundingClientRect();
  const normalized = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * IMAGE_COORDINATES);
  return [normalized((event.clientX - box.left) / box.width), normalized((event.clientY - box.top) / box.height)];
}

function pinStyle([x, y]: ImagePoint) {
  const horizontal = 100 * x / IMAGE_COORDINATES;
  const vertical = 100 * y / IMAGE_COORDINATES;
  // Anchor the same relative point of the label and the photo so a label that fits does not cross an edge.
  return {
    left: `${horizontal}%`, top: `${vertical}%`,
    transform: `translate(${-horizontal}%, ${-vertical}%)`,
  };
}

function Marks({ marks }: { marks: ImageMark[] }) {
  return <>
    <svg className={styles.ink} viewBox={`0 0 ${IMAGE_COORDINATES} ${IMAGE_COORDINATES}`} preserveAspectRatio="none" aria-hidden="true">
      {marks.map((mark) => {
        if (mark.kind === "text") return null;
        if (mark.kind === "ellipse") {
          const [x, y] = mark.start, [endX, endY] = mark.end;
          return <ellipse key={mark.id} data-mark={mark.kind} cx={(x + endX) / 2} cy={(y + endY) / 2}
            rx={Math.abs(x - endX) / 2} ry={Math.abs(y - endY) / 2} fill="none" stroke="#f03e38" strokeWidth="3"
            vectorEffect="non-scaling-stroke" />;
        }
        const points = mark.points.length === 1 ? [mark.points[0], [mark.points[0][0] + 1, mark.points[0][1]]] : mark.points;
        return <polyline key={mark.id} data-mark={mark.kind} points={points.map(([x, y]) => `${x},${y}`).join(" ")}
          fill="none" stroke={mark.kind === "marker" ? "#ffd538" : "#1266d0"} strokeWidth={mark.kind === "marker" ? 14 : 3}
          opacity={mark.kind === "marker" ? 0.55 : 1} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
    {marks.map((mark) => mark.kind === "text" && (
      <span key={mark.id} data-mark={mark.kind} className={styles.note} style={pinStyle(mark.at)}>{mark.text}</span>
    ))}
  </>;
}

export function LessonImage({ src, alt, className, layer, onEdit }: {
  src: string; alt: string; className: string; layer?: ImageLayer;
  onEdit?: (edit: ImageAnnotationEdit) => Promise<ImageLayer | null>;
}) {
  const { t } = useT();
  const [tool, setTool] = useState<Tool | null>(null);
  const [zoom, setZoom] = useState(false);
  const [draft, setDraft] = useState<Drawing | null>(null);
  const [label, setLabel] = useState<{ id: string; at: ImagePoint; text: string } | null>(null);
  const [saved, setSaved] = useState<ImageLayer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const gesture = useRef<{ pointer: number; mark: Drawing } | null>(null);
  const marks = ((saved?.revision ?? 0) > (layer?.revision ?? 0) ? saved : layer)?.marks ?? [];
  const visibleMarks = draft && !marks.some(({ id }) => id === draft.id) ? [...marks, draft] : marks;
  const active = onEdit && tool;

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
    if (!active || busy || gesture.current || event.button !== 0 || !event.isPrimary) return;
    const at = markPoint(event);
    const id = crypto.randomUUID();
    if (active === "text") { setLabel({ id, at, text: "" }); return; }
    const mark: Drawing = active === "ellipse"
      ? { kind: active, id, start: at, end: at }
      : { kind: active, id, points: [at] };
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, mark };
    setDraft(mark);
  };

  const update = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return null;
    const at = markPoint(event), { mark } = current;
    if (mark.kind === "ellipse") current.mark = { ...mark, end: at };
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
    if (mark.kind !== "ellipse" || (mark.start[0] !== mark.end[0] && mark.start[1] !== mark.end[1]))
      await save({ op: "add", mark });
    setDraft(null);
  };

  return <div className={className || undefined}>
    <div className={styles.picture}>
      <img src={src} alt={alt} draggable={false} />
      <Marks marks={visibleMarks} />
      {active ? <div className={styles.draw} aria-hidden="true" onPointerDown={start} onPointerMove={update} onPointerUp={complete}
        onLostPointerCapture={(event) => {
          if (gesture.current?.pointer !== event.pointerId) return;
          gesture.current = null;
          setDraft(null);
        }} /> : <button type="button" className={styles.zoomTarget} aria-label={t("cls.photoZoom")} onClick={() => setZoom(true)} />}
      {label && <form className={styles.label} style={pinStyle(label.at)} onSubmit={async (event) => {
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
          disabled={busy || !!label} onClick={() => setTool(tool === kind ? null : kind)}>
          {icon ? <Icon name={icon} size="sm" /> : <span aria-hidden="true">{kind === "ellipse" ? "◯" : "T"}</span>}
        </button>
      ))}
      <button type="button" className="iconbtn" title={t("bd.undo")} aria-label={t("bd.undo")} disabled={busy || !marks.length || !!label}
        onClick={() => void save({ op: "remove", id: marks.at(-1)!.id })}><Icon name="undo" size="sm" /></button>
    </div>}
    {error && <p className="small text-bad" role="alert">{t("cls.photoSaveFailed")}</p>}
    {zoom && <div className="tk-zoom" role="dialog" aria-modal aria-label={t("cls.photoZoom")} onClick={() => setZoom(false)}
      onKeyDown={(event) => { if (event.key === "Escape") setZoom(false); }}>
      <div className={styles.zoomPicture}><img src={src} alt={alt} /><Marks marks={marks} /></div>
      <button autoFocus type="button" className="tk-zoom-x" aria-label={t("common.close")}><Icon name="close" /></button>
    </div>}
  </div>;
}
