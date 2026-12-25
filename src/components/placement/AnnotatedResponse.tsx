"use client";

import { useState, type ReactNode, type Ref } from "react";
import { applyEdits } from "@/lib/ai/check-core";
import { EDIT_CATEGORIES, inferEditCategory, repeatedAnnotationTopics, surfaceEditCategory, type AnnotationDecision, type EditCategory, type ResponseEdit } from "@/lib/placement/ai-feedback";
import { useT } from "@/lib/i18n/client";
import type { Rubric } from "@/lib/placement/rubric";

type DisplayCategory = EditCategory | "word_order";
const labels: Record<DisplayCategory, [string, string]> = {
  grammar: ["Грамматика", "Grammar"], vocabulary: ["Лексика", "Vocabulary"], collocation: ["Сочетаемость", "Collocation"],
  phrasing: ["Формулировка", "Phrasing"], punctuation: ["Пунктуация", "Punctuation"], spelling: ["Орфография", "Spelling"],
  register: ["Регистр и стиль", "Register & style"], cohesion: ["Связность", "Cohesion"], range: ["Языковой диапазон", "Language range"],
  transcription: ["Распознавание речи", "Transcription"], pronunciation: ["Произношение", "Pronunciation"],
  word_order: ["Порядок слов", "Word order"],
};
const legacyCategories: Partial<Record<string, EditCategory>> = {
  achievement: "register", organisation: "cohesion", discourse: "cohesion", vocabulary: "vocabulary", language: "grammar", grammar: "grammar",
};
const category = (edit: ResponseEdit, kind: "writing" | "speaking" = "writing") => {
  if (kind === "speaking" && edit.criterion === "word_order") return "word_order";
  const surface = kind === "writing" ? surfaceEditCategory(edit.original, edit.corrected) : undefined;
  if (surface && (!edit.category || edit.category === "grammar")) return surface;
  if (edit.category && labels[edit.category]) return edit.category;
  return inferEditCategory(kind, edit.criterion, edit.explanation, edit.original, edit.corrected)
    ?? legacyCategories[edit.criterion] ?? "grammar";
};

type ReviewControls = {
  kind: "writing" | "speaking";
  part: number;
  criteria: Rubric[];
  pending: boolean;
  canReview: (edit: ResponseEdit) => boolean;
  onDecision: (edit: ResponseEdit | null, change: Omit<AnnotationDecision, "index">) => void;
};

function reviewCategories(kind: ReviewControls["kind"]) {
  return EDIT_CATEGORIES.filter((category) =>
    category !== "transcription" && category !== "pronunciation" &&
    (kind === "writing" || (category !== "spelling" && category !== "punctuation")));
}

function AddAnnotation({ review }: { review: ReviewControls }) {
  const { t, lang } = useT();
  return <details>
    <summary className="small">{t("pl.annotationAdd")}</summary>
    <form className="grid gap-2 mt-2" onSubmit={(event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      review.onDecision(null, {
        decision: "accepted",
        corrected: String(values.get("corrected") ?? ""),
        explanation: String(values.get("explanation") ?? ""),
        category: values.get("category") as EditCategory,
        kind: values.get("kind") as AnnotationDecision["kind"],
        add: { part: review.part, occurrence: Number(values.get("occurrence")), original: String(values.get("original")),
          criterion: String(values.get("criterion")) },
      });
    }}>
      <label className="field">{t("pl.annotationOriginal")}<input className="input" name="original" maxLength={500} required /></label>
      <label className="field">{t("pl.annotationOccurrence")}<input className="input" type="number" name="occurrence" min={1} defaultValue={1} required /></label>
      <label className="field">{t("pl.annotationProposed")}<input className="input" name="corrected" maxLength={700} /></label>
      <label className="field">{t("pl.annotationExplanation")}<textarea className="textarea" name="explanation" maxLength={700} required /></label>
      <label className="field">{t("pl.annotationFilter")}
        <select className="pl-edit-filter" name="category">{reviewCategories(review.kind).map((value) =>
          <option key={value} value={value}>{labels[value][lang === "en" ? 1 : 0]}</option>)}</select>
      </label>
      <label className="field">{t("pl.annotationType")}<select className="pl-edit-filter" name="kind">
        {(["error", "context", "suggestion"] as const).map((kind) =>
          <option key={kind} value={kind}>{t(`pl.annotationKind.${kind}`)}</option>)}</select>
      </label>
      <label className="field">{t("pl.annotationCriterion")}
        <select className="pl-edit-filter" name="criterion">{review.criteria.map((criterion) =>
          <option key={criterion.id} value={criterion.id}>{lang === "en" ? criterion.en ?? criterion.name_ru : criterion.name_ru}</option>)}</select>
      </label>
      <button type="submit" className="btn secondary sm justify-self-start" disabled={review.pending}>{t("pl.annotationAdd")}</button>
    </form>
  </details>;
}

function AnnotationControls({ edit, review }: { edit: ResponseEdit; review: ReviewControls }) {
  const { t, lang } = useT();
  const [editing, setEditing] = useState(false);
  const uncertain = edit.kind === "uncertain" || edit.category === "transcription";
  const removedSpeech = review.kind === "speaking" && edit.decision === "dismissed";
  const options = reviewCategories(review.kind);
  return <>
    {edit.decision && <small className="muted">{t(`pl.annotationStatus.${edit.decision}`)}</small>}
    {review.canReview(edit) && <div className="flex flex-wrap gap-2">
      {removedSpeech && <button type="button" className="btn secondary sm" disabled={review.pending}
        onClick={() => review.onDecision(edit, { decision: "restored" })}>{t("pl.annotationRestore")}</button>}
      {!uncertain && edit.decision !== "accepted" && !removedSpeech && <button type="button" className="btn secondary sm" disabled={review.pending}
        onClick={() => review.onDecision(edit, { decision: "accepted" })}>{t("pl.annotationAccept")}</button>}
      {!uncertain && !removedSpeech && <button type="button" className="btn plain sm" disabled={review.pending}
        onClick={() => setEditing(!editing)}>{t("pl.annotationEdit")}</button>}
      {edit.decision !== "dismissed" && <button type="button" className="btn plain sm" disabled={review.pending}
        onClick={() => review.onDecision(edit, { decision: "dismissed" })}>{t("pl.annotationDismiss")}</button>}
    </div>}
    {editing && !removedSpeech && review.canReview(edit) && <form className="grid gap-2" onSubmit={(event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      review.onDecision(edit, { decision: "accepted", corrected: String(values.get("corrected") ?? ""),
        explanation: String(values.get("explanation") ?? ""), category: values.get("category") as EditCategory });
      setEditing(false);
    }}>
      <label className="field">{t("pl.annotationFilter")}
        <select className="pl-edit-filter" name="category" defaultValue={category(edit, review.kind)}>{options.map((value) =>
          <option key={value} value={value}>{labels[value][lang === "en" ? 1 : 0]}</option>)}</select>
      </label>
      <label className="field">{t("pl.annotationProposed")}
        <input className="input" name="corrected" defaultValue={edit.corrected} maxLength={700} />
      </label>
      <label className="field">{t("pl.annotationExplanation")}
        <textarea className="textarea" name="explanation" defaultValue={edit.explanation} required maxLength={1600} />
      </label>
      <button type="submit" className="btn primary sm justify-self-start" disabled={review.pending}>{t("pl.annotationAccept")}</button>
    </form>}
  </>;
}

export type ReviewPresentation = {
  passageDescription?: string;
  editingIndex?: number;
  onChoose?: () => void;
  renderControls?: (index: number) => ReactNode;
};

export function AnnotatedResponse({ text, edits, review, audioFragment, kind: displayKind, reviewPresentation, passageRef }: {
  text: string; edits: ResponseEdit[]; review?: ReviewControls; audioFragment?: (edit: ResponseEdit) => string | undefined;
  kind?: ReviewControls["kind"]; reviewPresentation?: ReviewPresentation; passageRef?: Ref<HTMLDivElement>;
}) {
  const { t, lang } = useT();
  const [filter, setFilter] = useState("");
  const [selected, select] = useState<number[]>([]);
  const kind = displayKind ?? review?.kind ?? "writing";
  const indexed = edits.map((edit, index) => ({ edit, index })).filter(({ edit }) =>
    edit.start >= 0 && edit.end > edit.start && text.slice(edit.start, edit.end) === edit.original);
  const categories = [...new Set(indexed.map(({ edit }) => category(edit, kind)))];
  const visible = indexed.filter(({ edit }) => !filter || category(edit, kind) === filter);
  const activeSelection = reviewPresentation?.editingIndex === undefined ? selected : [reviewPresentation.editingIndex];
  // Speaking has a stable, visible list of decisions as in checkpoints (also keyboard/touch accessible).
  const active = visible.filter(({ index }) => review?.kind === "speaking" || activeSelection.includes(index))
    .sort((a, b) => review?.kind === "speaking" ? a.edit.start - b.edit.start || a.index - b.index : (a.edit.end - a.edit.start) - (b.edit.end - b.edit.start) || a.index - b.index);
  const repetitions = reviewPresentation ? [] : repeatedAnnotationTopics(visible.map(({ edit }) => edit));
  const bounds = [...new Set([0, text.length, ...visible.flatMap(({ edit }) => [edit.start, edit.end])])].sort((a, b) => a - b);
  const corrections = reviewPresentation ? [] : indexed.map(({ edit }) => edit).filter((edit) =>
    edit.decision !== "dismissed" && (edit.kind === "error" || (!edit.kind && category(edit, kind) !== "register" && category(edit, kind) !== "cohesion")));
  const overlapping = corrections.some((edit, index) => corrections.slice(0, index).some((previous) =>
    previous.start < edit.end && edit.start < previous.end));
  const label = (key: DisplayCategory) => labels[key][lang === "en" ? 1 : 0];

  return <div className="pl-annotated">
    {!reviewPresentation && categories.length > 1 && <select className="pl-edit-filter" aria-label={t("pl.annotationFilter")} value={filter}
      onChange={(event) => { setFilter(event.target.value); select([]); }}>
      <option value="">{t("pl.annotationAll")}</option>
      {categories.map((key) => <option key={key} value={key}>{label(key)}</option>)}
    </select>}
    <div ref={passageRef} tabIndex={passageRef ? 0 : undefined} aria-describedby={reviewPresentation?.passageDescription}
      className="tpassage plpassage" onKeyDown={(event) => {
      if (event.key === "Escape") { select([]); reviewPresentation?.onChoose?.(); }
    }}>
      {bounds.slice(0, -1).map((start, i) => {
        const end = bounds[i + 1];
        const fragment = text.slice(start, end);
        const covering = visible.filter(({ edit }) => edit.start < end && edit.end > start)
          .sort((a, b) => (a.edit.end - a.edit.start) - (b.edit.end - b.edit.start) || a.index - b.index);
        if (!covering.length) return <span key={start}>{fragment}</span>;
        const ids = covering.map(({ index }) => index);
        const open = () => select(ids);
        return <button key={start} type="button" className="pl-error-mark" data-dismissed={review?.kind === "speaking" && covering.every(({ edit }) => edit.decision === "dismissed") || undefined} data-category={category(covering.find(({ edit }) => edit.decision !== "dismissed")?.edit ?? covering[0].edit, kind)}
          aria-pressed={ids.length === activeSelection.length && ids.every((id) => activeSelection.includes(id))}
          onPointerEnter={open} onFocus={open} onClick={() => { reviewPresentation?.onChoose?.(); open(); }}
          aria-label={`${fragment} · ${[...new Set(covering.map(({ edit }) => label(category(edit, kind))))].join(", ")}`}>
          {fragment}
        </button>;
      })}
    </div>
    {!!categories.length && <div className="pl-edit-legend">{categories.map((key) => <span key={key} data-category={key}>{label(key)}</span>)}</div>}
    <div aria-live="polite" className={reviewPresentation && active.length ? "pl-review-selection" : undefined}>{active.map(({ edit, index }) => {
      const key = category(edit, kind);
      const noteKind = edit.kind ?? (key === "register" || key === "cohesion" ? "context" : "error");
      const audio = audioFragment?.(edit);
      return <div key={index} className="pl-correction" data-dismissed={review?.kind === "speaking" && edit.decision === "dismissed" || undefined} data-category={key}>
        <strong>{label(key)}</strong>
        <span className="small muted">{t(`pl.annotationKind.${noteKind}`)}</span>
        <span className="small muted">{t("pl.annotationOriginal")}</span>
        <span>{edit.original}</span>
        {(edit.corrected || displayKind !== "speaking" || (noteKind !== "uncertain" && noteKind !== "context")) && <>
          <span className="small muted">{t(noteKind === "uncertain" && displayKind === "speaking" ? "air.speechPossibleWord" : "pl.annotationProposed")}</span>
          <b>{edit.corrected || t("pl.removeFragment")}</b>
        </>}
        <span>{edit.explanation}</span>
        {edit.topic && <small>{edit.topic}</small>}
        {audio && <audio controls preload="none" src={audio} className="w-full" aria-label={t("pl.annotationAudio")} />}
        {review && <AnnotationControls edit={edit} review={review} />}
        {reviewPresentation?.renderControls?.(index)}
      </div>;
    })}</div>
    {!!repetitions.length && <details><summary className="small">{t("pl.annotationPatterns")}</summary>
      <ul className="small">{repetitions.map(({ topic, occurrences }) => <li key={topic}>{topic} · {occurrences}</li>)}</ul>
    </details>}
    {!!review?.criteria.length && <AddAnnotation review={review} />}
    {!!corrections.length && !overlapping && <details><summary className="small">{t("pl.correctedText")}</summary>
      <div className="tpassage plpassage">{applyEdits(text, corrections)}</div>
    </details>}
  </div>;
}
