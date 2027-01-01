"use client";

import { supportsMaterialAnswer } from "@/lib/tasks/image-answer";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AiCheckView } from "../ai/AiCheckView";
import { StudentCheck } from "../ai/AiReviewPanel";
import { Speaking4Condition } from "../ai/Speaking4Condition";
import { Icon } from "../Icon";
import { WritingAnnotationDialog } from "./WritingAnnotationDialog";
import { HomeworkArrowReview } from "./HomeworkArrowReview";
import { Ege37Review } from "./Ege37Review";
import { Ege38Published, Ege38Review } from "./Ege38Review";
import { Speaking4Published } from "./Speaking4Published";
import { HomeworkReminder } from "./HomeworkReminder";
import { useHomeworkReward } from "./HomeworkReward";
import { HomeworkCommentToast, HomeworkDiscussionContext, HomeworkThread } from "./HomeworkThread";
import { arrowRowDecision } from "@/lib/homework-arrow";
import { exerciseDiscussion } from "@/lib/homework-discussion";
import { applyEdits } from "@/lib/ai/check-core";
import type { WritingView } from "@/lib/homework-writing-server";
import {
  maxWritingText, replaceWriting, writingCategories, writingColors, writingComplete, writingHasCountedGrammar, writingReviewDraft,
  type WritingColor, type WritingFeedback, type WritingField, type WritingKind, type WritingSpan, type WritingValues,
} from "@/lib/homework-writing";
import styles from "./HomeworkWriting.module.css";

type Task = WritingView["tasks"][number];
type PrivateEditor = { field: WritingField; decisions: boolean[] };
type Criteria = "choose" | "writing" | "speaking";
const reviewKey = (task: Task) => task.ege38?.attemptKey ?? task.id;
const labels: Record<string, string> = {
  grammar: "Грамматика", vocabulary: "Лексика", register: "Регистр и стиль", punctuation: "Пунктуация",
  spelling: "Орфография", typo: "Опечатки", collocation: "Сочетаемость", cohesion: "Связность",
  comment: "Комментарий", bold: "Жирный", italic: "Курсив", highlight: "Маркер",
  green: "Зелёный", orange: "Оранжевый", red: "Красный",
};
const status = { accepted: "Всё верно", returned: "На доработку", submitted: "Повторно отправлено" };
const filterKinds: WritingKind[] = ["grammar", "vocabulary", "punctuation", "spelling", "typo", "collocation", "register", "cohesion", "comment"];
const isNote = (span: WritingSpan) => !!span.note || span.replacement !== undefined;
const noteKey = (key: string, span: WritingSpan) => JSON.stringify([
  key, span.start, span.end, span.kind, span.note, span.replacement, span.countsAsError === false,
]);
const aiFailureReasons: Record<string, string> = {
  limit: "Лимит проверок с ИИ исчерпан.",
  tariff: "Проверка с ИИ недоступна на вашем тарифе.",
  response: "ИИ вернул непригодный ответ. Повторите попытку или добавьте пометки вручную.",
};
const aiFailureStatuses: Record<number, string> = {
  409: "Работа обновилась. Скопируйте несохранённый текст и перезагрузите страницу.",
  413: "Текст слишком длинный для автоматической проверки. Вы можете добавить пометки вручную.",
  429: "Слишком много запросов. Повторите проверку позже.",
  504: "ИИ не успел завершить проверку. Повторите попытку или добавьте пометки вручную.",
};

function ege38AssessmentMessage(status?: number, reason?: string, criterion?: unknown) {
  switch (reason) {
    case "refresh": return "Оценка готова. Обновите страницу, чтобы увидеть черновик.";
    case "busy": return "Оценка уже выполняется. Дождитесь результата и обновите страницу.";
    case "truncated": return "Ответ ИИ оборвался. Повторите оценку или выставьте баллы вручную.";
    case "format": return "ИИ вернул неполный или нечитаемый разбор. Повторите оценку или выставьте баллы вручную.";
    case "evidence": {
      const label = typeof criterion === "string" && /^k[1-5]$/u.test(criterion) ? ` для К${criterion.slice(1)}` : "";
      return `ИИ не смог подтвердить обоснование${label} фрагментом сочинения. Повторите оценку или выставьте баллы вручную.`;
    }
    case "tariff": return "Оценка с ИИ недоступна на вашем тарифе. Можно выставить баллы вручную.";
    case "limit": return "Лимит оценок с ИИ исчерпан. Можно выставить баллы вручную.";
    case "off": return "Модель для оценки недоступна. Можно выставить баллы вручную.";
    case "provider": return "Сервис ИИ не смог выполнить оценку. Попробуйте позже или выставьте баллы вручную.";
  }
  switch (reason === "timeout" ? 504 : status) {
    case 401: return "Сеанс завершён. Войдите снова и откройте работу.";
    case 403: return "Оценка этой работы недоступна для вашей учётной записи.";
    case 404: return "Работа недоступна. Откройте её заново из списка заданий.";
    case 409: return "Работа или условие изменились. Скопируйте несохранённый текст, обновите страницу и сверьте источник.";
    case 413: return "Текст слишком длинный для оценки с ИИ. Можно выставить баллы вручную.";
    case 422: return "Проверьте условие задания и данные таблицы или диаграммы.";
    case 429: return "Слишком много запросов. Попробуйте позже или выставьте баллы вручную.";
    case 504: return "ИИ не успел завершить оценку. Повторите попытку или выставьте баллы вручную.";
    case undefined: return "Не удалось получить результат оценки. Обновите страницу и проверьте, появился ли черновик.";
    default: return "Не удалось подготовить оценку. Повторите попытку или выставьте баллы вручную.";
  }
}
function AnnotationCard({ note, text, controls }: { note: WritingSpan; text: string; controls?: ReactNode }) {
  return <div className={`pl-correction ${styles.annotationCard}`} data-category={note.kind}>
    <strong>{labels[note.kind]}</strong>
    {controls && note.local && <small className="muted">Локальная подсказка</small>}
    {note.countsAsError === false && <small className="muted">{controls ? "Исправление без зачёта ошибки" : "Рекомендация"}</small>}
    <span className="small muted">Исходный вариант</span>
    <mark className={styles.sourceQuote}>{text.slice(note.start, note.end)}</mark>
    {note.replacement !== undefined && <>
      <span className="small muted">Предлагаемый вариант</span>
      <b>{note.replacement === "" ? "Удалить фрагмент" : note.replacement}</b>
    </>}
    {note.note && <span>{note.note}</span>}
    {controls}
  </div>;
}

function MarkedText({ field, filter, interactive = true }: { field: WritingField; filter?: WritingKind; interactive?: boolean }) {
  const [selection, select] = useState<{ notes: WritingSpan[]; index: number }>();
  const detailsId = useId();
  const spans = field.spans.filter((span) => !filter || !isNote(span) || span.kind === filter);
  const borders = [...new Set([0, field.text.length, ...spans.flatMap(({ start, end }) => [start, end])])].sort((a, b) => a - b);
  const notes = selection?.notes.filter((note) => spans.includes(note)) ?? [];
  const active = notes[selection?.index ?? 0];
  const passage = <div className={styles.text}>
      {borders.slice(0, -1).map((start, index) => {
        const end = borders[index + 1];
        const covering = spans.filter((span) => span.start <= start && span.end >= end);
        const segmentNotes = covering.filter(isNote).sort((a, b) => (a.end - a.start) - (b.end - b.start));
        const attrs = {
          "data-category": segmentNotes[0]?.kind,
          "data-bold": covering.some(({ kind }) => kind === "bold") || undefined,
          "data-italic": covering.some(({ kind }) => kind === "italic") || undefined,
          "data-highlight": covering.some(({ kind }) => kind === "highlight") || undefined,
          "data-ink": covering.find(({ kind }) => writingColors.some((color) => color === kind))?.kind,
        };
        const value = field.text.slice(start, end);
        const open = () => select({ notes: segmentNotes, index: 0 });
        return segmentNotes.length && interactive
          ? <button type="button" className={`pl-error-mark ${styles.mark}`} key={start} {...attrs}
              aria-controls={detailsId} aria-pressed={!!active && segmentNotes.includes(active)}
              aria-label={`${value} · ${[...new Set(segmentNotes.map((span) => labels[span.kind]))].join(", ")}`}
              onPointerEnter={open} onFocus={open} onClick={open}>
              {value}
            </button>
          : <span key={start} {...attrs}>{value}</span>;
      })}
      {!field.text && interactive && <span className={styles.muted}>Ответ отсутствует</span>}
    </div>;
  if (!interactive) return passage;

  return <div className="pl-annotated" onKeyDown={(event) => { if (event.key === "Escape") select(undefined); }}>
    {passage}
    <div id={detailsId} className={active ? "pl-review-selection" : styles.emptyDetails}>
      {active && <>
        {notes.length > 1 && <select className="input" aria-label="Пометка к фрагменту" value={selection?.index}
          onChange={(event) => select({ notes, index: Number(event.target.value) })}>
          {notes.map((note, index) => <option key={index} value={index}>{index + 1}. {labels[note.kind]}</option>)}
        </select>}
        <div aria-live="polite"><AnnotationCard note={active} text={field.text} /></div>
      </>}
    </div>
  </div>;
}

function correctedWriting(field: WritingField) {
  const replacements = field.spans.flatMap(({ start, end, replacement }) =>
    replacement !== undefined && replacement !== field.text.slice(start, end) ? [{ start, end, corrected: replacement }] : [])
    .sort((a, b) => a.start - b.start || a.end - b.end || a.corrected.localeCompare(b.corrected));
  const unique = replacements.filter((edit, i) => {
    const previous = replacements[i - 1];
    return !previous || previous.start !== edit.start || previous.end !== edit.end || previous.corrected !== edit.corrected;
  });
  if (!unique.length || unique.some((edit, i) => i > 0 && unique[i - 1].end > edit.start)) return undefined;
  return applyEdits(field.text, unique);
}

export function PublishedWritingFeedback({ original, field, highlighted = false }: { original: string; field: WritingField; highlighted?: boolean }) {
  const different = original !== field.text;
  const corrected = different ? undefined : correctedWriting(field);
  return <div className={styles.publishedFeedback}>
    <div>
      <h3>Работа с исправлениями</h3>
      <div className={highlighted ? `${styles.paper} ${styles.correct}` : styles.paper}><MarkedText field={field} /></div>
    </div>
    {corrected !== undefined && !different && <details className={styles.correctedWriting}>
      <summary>Исправленная версия</summary>
      <div className={styles.paper}><div className={styles.text}>{corrected}</div></div>
    </details>}
  </div>;
}

function sameWritingField(left?: WritingField, right?: WritingField) {
  if (!left || !right || left.text !== right.text || left.spans.length !== right.spans.length) return false;
  return left.spans.every((span, i) => {
    const saved = right.spans[i];
    return span.start === saved.start && span.end === saved.end && span.kind === saved.kind &&
      span.note === saved.note && span.replacement === saved.replacement && !!span.ai === !!saved.ai && span.local === saved.local &&
      (span.countsAsError === false) === (saved.countsAsError === false);
  });
}

export function FieldEditor({ field, update, label, filter, color, readOnly = false, accept, isAccepted }: {
  field: WritingField; update: (value: WritingField) => void; label: string; filter?: WritingKind; color: WritingColor; readOnly?: boolean;
  accept?: (span: WritingSpan) => void; isAccepted?: (span: WritingSpan) => boolean;
}) {
  const [range, setRange] = useState<{ start: number; end: number; top: number; anchor?: DOMRect }>();
  const mirror = useRef<HTMLDivElement>(null);

  function select(start: number, end: number) {
    if (start >= end || !mirror.current) { setRange(undefined); return; }
    const root = mirror.current;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let offset = end;
    let top = 38;
    let position: DOMRect | undefined;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const length = node.textContent?.length ?? 0;
      if (offset > length || !length) { offset -= length; continue; }
      const anchor = document.createRange();
      anchor.setStart(node, Math.max(offset - 1, 0));
      anchor.setEnd(node, offset);
      position = anchor.getBoundingClientRect();
      top = position.bottom - root.getBoundingClientRect().top + 8;
      break;
    }
    setRange({ start, end, top, anchor: position });
  }
  const [editor, setEditor] = useState<{ kind: WritingKind; note: string; replacement?: string; start: number; end: number; index?: number; anchor?: DOMRect; countsAsError?: boolean }>();
  const [preview, setPreview] = useState(false);
  const validNote = !!editor && (!!editor.note.trim() || (editor.kind !== "comment" && editor.replacement !== undefined));

  function format(kind: WritingKind) {
    if (!range) return;
    const existing = field.spans.findIndex((span) => span.kind === kind && span.start === range.start && span.end === range.end);
    if (existing < 0 && field.spans.length >= 400) return;
    update({ ...field, spans: existing >= 0 ? field.spans.filter((_, index) => index !== existing) : [...field.spans, { start: range.start, end: range.end, kind }] });
  }

  function saveNote(event: FormEvent) {
    event.preventDefault();
    if (!editor || !validNote ||
      (editor.index === undefined && field.spans.length >= 400)) return;
    const { kind, note, replacement, start, end, index, countsAsError } = editor;
    const span = { kind, note: note.trim() || undefined, replacement, start, end, countsAsError };
    update({ ...field, spans: index === undefined ? [...field.spans, span] : field.spans.map((item, position) => position === index ? span : item) });
    setEditor(undefined);
  }

  return <div className={styles.field}>
    {preview ? <div className={styles.paper}><MarkedText field={field} filter={filter} /></div> : <div className={`pl-annotated ${styles.editbox}`}>
      <div ref={mirror} className={styles.mirror} aria-hidden="true"><MarkedText field={field} filter={filter} interactive={false} />{"\u200b"}</div>
      <textarea aria-label={label} value={field.text} maxLength={maxWritingText} readOnly={readOnly}
        onSelect={(event) => {
          const { selectionStart: start, selectionEnd: end } = event.currentTarget;
          select(start, end);
        }}
        onChange={(event) => { setRange(undefined); setEditor(undefined); update(replaceWriting(field, event.target.value, color)); }} />
      {range && !editor && <div className={styles.toolbar} style={{ top: range.top }} role="group" aria-label="Действия с выделенным текстом">
        {(["bold", "italic", "highlight"] as const).map((kind) =>
          <button className="iconbtn" type="button" key={kind} aria-label={labels[kind]} title={labels[kind]}
            aria-pressed={field.spans.some((span) => span.kind === kind && span.start === range.start && span.end === range.end)}
            onMouseDown={(event) => event.preventDefault()} onClick={() => format(kind)}><Icon name={kind} /></button>)}
        <span className={styles.toolbarDivider} aria-hidden="true" />
        <button className="iconbtn" type="button" title="Отметить как ошибку" aria-label="Отметить как ошибку"
          onMouseDown={(event) => event.preventDefault()} onClick={() => setEditor({ ...range, kind: "grammar", note: "" })}><Icon name="flagI" /></button>
        <button className="iconbtn" type="button" title="Комментарий к выделению" aria-label="Комментарий к выделению"
          onMouseDown={(event) => event.preventDefault()} onClick={() => setEditor({ ...range, kind: "comment", note: "" })}><Icon name="msg" /></button>
      </div>}
    </div>}
    <div className={styles.actions}>
      {readOnly && <button className="btn secondary sm" type="button" disabled={!range || !!editor}
        onMouseDown={(event) => event.preventDefault()} onClick={() => {
          if (range) setEditor({ ...range, kind: "grammar", note: "" });
        }}>Добавить пометку</button>}
      <button className="btn plain sm" type="button" onClick={() => { setPreview(!preview); setRange(undefined); }}>
        <Icon name={preview ? "pencil" : "eye"} size="sm" />{preview ? "Продолжить редактирование" : "Посмотреть разметку"}
      </button>
    </div>
    {editor && <WritingAnnotationDialog anchor={editor.anchor} title={editor.kind === "comment" ? "Комментарий к выделению" : "Отметить ошибку"}
      onClose={() => { setEditor(undefined); setRange(undefined); }}>
      <form className={styles.noteForm} onSubmit={(event) => { saveNote(event); setRange(undefined); }}>
        <blockquote className={styles.quote}>{field.text.slice(editor.start, editor.end)}</blockquote>
        {editor.kind !== "comment" && <>
          <label>Категория ошибки
            <select className="input w-full" value={editor.kind} onChange={(event) => setEditor({ ...editor, kind: event.target.value as WritingKind })}>
              {writingCategories.map((kind) => <option value={kind} key={kind}>{labels[kind]}</option>)}
            </select>
          </label>
          <label>Предлагаемый вариант
            <input className="input w-full" maxLength={500} autoFocus value={editor.replacement ?? ""} onChange={(event) => setEditor({ ...editor, replacement: event.target.value })} />
          </label>
        </>}
        <label>Комментарий
          <textarea className="textarea w-full" rows={3} required={editor.kind === "comment"} autoFocus={editor.kind === "comment"} maxLength={800}
            value={editor.note} onChange={(event) => setEditor({ ...editor, note: event.target.value })} />
        </label>
        <div className={styles.actions}>
          <button type="submit" className="btn primary sm" disabled={!validNote}>Сохранить пометку</button>
          <button type="button" className="btn secondary sm" onClick={() => { setEditor(undefined); setRange(undefined); }}>Отмена</button>
        </div>
      </form>
    </WritingAnnotationDialog>}
    {readOnly && !field.spans.some(isNote) && <p className={styles.muted}>Пометок пока нет. Чтобы добавить свою, выделите фрагмент ответа.</p>}
    <ul className={`pl-annotated ${styles.marks}`} aria-label="Пометки к ответу">
      {field.spans.map((span, index) => ({ span, index })).filter(({ span }) => isNote(span) && (!filter || filter === span.kind))
        .sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end).map(({ span, index }) => <li key={index}>
          <AnnotationCard note={span} text={field.text} controls={<div className={styles.actions}>
            {span.ai && accept && (isAccepted?.(span) ? <span className={styles.muted}>Принято</span> :
              <button className="btn secondary sm" type="button" onClick={() => accept(span)}>Принять</button>)}
            {span.kind !== "comment" && <button className="btn secondary sm" type="button"
              onClick={() => update({ ...field, spans: field.spans.map((item, position) => position === index
                ? { ...item, countsAsError: item.countsAsError === false ? undefined : false } : item) })}>
              {span.countsAsError === false ? "Считать ошибкой" : "Исправить без зачёта ошибки"}
            </button>}
            <button className="btn plain sm" type="button" onClick={(event) => setEditor({ ...span, note: span.note ?? "", index, anchor: event.currentTarget.getBoundingClientRect() })}>Изменить</button>
            <button className="btn plain sm" type="button" onClick={() => { setEditor(undefined); update({ ...field, spans: field.spans.filter((_, position) => position !== index) }); }}>
              {span.ai ? "Отклонить" : "Убрать"}
            </button>
          </div>} />
        </li>)}
    </ul>
  </div>;
}

export function StudentWritingRewrite({ lessonId, taskId, prompts, batchId }: {
  lessonId: string; taskId: string; prompts: { key: string; prompt: string }[]; batchId?: string;
}) {
  const router = useRouter();
  const reward = useHomeworkReward();
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const [values, setValues] = useState<WritingValues>(() => Object.fromEntries(prompts.map(({ key }) => [key, ""])));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const query = batchId ? `?batch=${encodeURIComponent(batchId)}` : "";

  async function send(submit: boolean, from?: DOMRect) {
    setBusy(true);
    setMessage("");
    try {
      const current = await fetch(`/api/homework/${lessonId}${query}`, { cache: "no-store" });
      if (!current.ok) throw new Error();
      const view: WritingView = await current.json();
      const response = await fetch(`/api/homework/${lessonId}${query}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "revision", taskId, values, submit, version: view.version, answerKey: view.answerKey, batchId }),
      });
      if (!response.ok) throw new Error();
      setMessage(submit ? "Новая попытка отправлена учителю." : "Черновик ответа сохранён.");
      if (submit) {
        setSent(true);
        setOpen(false);
        setValues(Object.fromEntries(prompts.map(({ key }) => [key, ""])));
        if (from) reward?.celebrate({ key: `${taskId}:rewrite:${view.version}`, from, kind: "sent", once: false });
        router.refresh();
      }
    } catch {
      setMessage("Изменение не сохранено. Повторите попытку.");
    } finally { setBusy(false); }
  }

  return <div className={styles.revision}>
    {!sent && !open && <button className="btn secondary sm" type="button" onClick={() => setOpen(true)}>Переписать работу</button>}
    {open && <>
      <h3>Новая попытка</h3>
      {prompts.map(({ key, prompt }, position) => <label key={key}>{prompt || `Ответ ${position + 1}`}
        <textarea className="textarea" aria-label={`Новая попытка · строка ${position + 1}`} disabled={busy} maxLength={maxWritingText}
          value={values[key] ?? ""} onChange={(event) => setValues((before) => ({ ...before, [key]: event.target.value }))} />
      </label>)}
      <div className={styles.actions}>
        <button className="btn secondary sm" type="button" disabled={busy} onClick={() => void send(false)}>Сохранить черновик ответа</button>
        <button className="btn primary" type="button" disabled={busy || !writingComplete(values)} onClick={(event) => void send(true, event.currentTarget.getBoundingClientRect())}>Отправить учителю</button>
        <p className={styles.muted}>Когда текст готов, нажми «Отправить учителю». Пока кнопка не нажата, учитель видит, что ты ещё пишешь.</p>
      </div>
      {!writingComplete(values) && <p className={styles.muted}>Для отправки заполните все строки упражнения.</p>}
    </>}
    {message && <p className={styles.muted} role="status">{message}</p>}
  </div>;
}

export function History({ task }: { task: Pick<Task, "attempts" | "prompts"> }) {
  if (!task.attempts.length) return null;
  return <div className={styles.history}>{task.attempts.map(({ values, feedback, returnedAt, legacyComment, comment, ege38, ege38Slots, speaking4, speaking4Slots, partial, ai, ai2 }, index) =>
    <details key={`${returnedAt}-${index}`}>
      <summary>{partial ? "До продолжения работы" : "Попытка " + (index + 1)} · ответ и комментарии</summary>
      {legacyComment && <p className={styles.note}>{legacyComment}</p>}
      {ai2 ? <StudentCheck check={ai2} /> : ai && <AiCheckView check={ai} />}
      {feedback.note && <p className={styles.note}>{feedback.note}</p>}
      {comment && <p className={styles.note}>{comment}</p>}
      {ege38 && <Ege38Published report={ege38} />}
      {ege38Slots && Object.entries(ege38Slots).map(([slot, report]) => <Ege38Published key={slot} report={report} />)}
      {speaking4 && <Speaking4Published report={speaking4} hideText />}
      {speaking4Slots && Object.entries(speaking4Slots).map(([slot, report]) => <Speaking4Published key={slot} report={report} hideText />)}
      {task.prompts.map(({ key, prompt }) => <div key={key} className={styles.field}>
        <p>{prompt}</p>
        {feedback.fields[key] ? <PublishedWritingFeedback original={values[key] ?? ""} field={feedback.fields[key]} /> :
          <div className={styles.paper}><div className={styles.text}>{values[key] || "Ответ отсутствует"}</div></div>}
      </div>)}
    </details>)}</div>;
}

export function HomeworkWriting({ initial, teacher, editId, classHref }: { initial: WritingView; teacher: boolean; editId?: string; classHref: string }) {
  const [work, setWork] = useState(initial);
  const [drafts, setDrafts] = useState<Record<string, WritingFeedback>>({});
  const [focused, setFocused] = useState(teacher && initial.tasks.some(({ id }) => id === editId) ? editId : undefined);
  const [revisions, setRevisions] = useState<Record<string, WritingValues>>({});
  const [only, setOnly] = useState<string>();
  const [filter, setFilter] = useState<Record<string, WritingKind | undefined>>({});
  const [colors, setColors] = useState<Record<string, WritingColor>>({});
  const [criteria, setCriteria] = useState<Record<string, Criteria | undefined>>({});
  // Never include restored exam notes in ordinary feedback, returns or W38 publication.
  const [privateEditors, setPrivateEditors] = useState<Record<string, PrivateEditor>>({});
  const touched = useRef(new Set<string>());
  const [acceptedNotes, setAcceptedNotes] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"accept" | "return">();
  const [missing, setMissing] = useState<string[]>([]);
  const [commentTarget, setCommentTarget] = useState<{ id: string; request: number }>();
  const [aiMessages, setAiMessages] = useState<Record<string, string>>({});
  const [aiPending, setAiPending] = useState<string>();
  const storageKey = (task: Task) => `vo:revision:${work.id}:${task.id}:${task.revisionKey}`;
  useEffect(() => {
    if (teacher) return;
    for (const task of work.tasks) if (task.revisionKey) {
      try {
        const raw = sessionStorage.getItem(storageKey(task));
        if (raw) setRevisions((before) => ({ [task.revisionKey!]: JSON.parse(raw), ...before }));
      } catch { /* Server drafts still work with storage disabled. */ }
    }
  }, [teacher, work]);
  function updateRevision(task: Task, next: WritingValues) {
    setRevisions((before) => ({ ...before, [task.revisionKey!]: next }));
    try { sessionStorage.setItem(storageKey(task), JSON.stringify(next)); }
    catch { setNotice("Не удалось сохранить в браузере. Сохраните черновик на сервере."); }
  }
  function forgetRevision(task: Task) {
    try { sessionStorage.removeItem(storageKey(task)); } catch {}
  }
  const endpoint = `/api/homework/${work.id}`;
  const batchId = work.batchId;
  useEffect(() => {
    if (teacher || !work.ege37Enabled) return;
    // Standalone homework has no classroom connection or presence.
    const events = new EventSource(endpoint + "/ege37/events");
    const wake = () => window.dispatchEvent(new CustomEvent("ege37-refresh", {detail: work.id}));
    events.onopen = wake;
    events.addEventListener("change", wake);
    return () => events.close();
  }, [teacher, work.ege37Enabled, work.id, endpoint]);
  useEffect(() => {
    let active: AbortController | undefined;
    function refreshPublished(event: Event) {
      const lessonId = (event as CustomEvent<{ lessonId?: string }>).detail?.lessonId;
      if (lessonId && lessonId !== work.id) return;
      active?.abort();
      const request = new AbortController();
      active = request;
      const query = batchId ? `?batch=${encodeURIComponent(batchId)}` : "";
      void fetch(endpoint + query, { cache: "no-store", signal: request.signal })
        .then(async (response) => {
          if (!response.ok) return;
          const latest: WritingView = await response.json();
          if (!request.signal.aborted) setWork((current) => latest.version >= current.version ? latest : current);
        })
        .catch(() => undefined);
    }
    window.addEventListener("speaking4-published", refreshPublished);
    return () => {
      active?.abort();
      window.removeEventListener("speaking4-published", refreshPublished);
    };
  }, [batchId, endpoint, work.id]);
  const guidance = "Если упражнение выполнено верно, отметьте его кнопкой «Всё верно». Остальные заполненные упражнения вернутся ученику на доработку.";

  function draft(task: Task) {
    return writingReviewDraft(task, drafts[reviewKey(task)]);
  }
  function change(task: Task, feedback: WritingFeedback) { setDrafts((before) => ({ ...before, [reviewKey(task)]: feedback })); }
  function chooseCriteria(task: Task, next?: Criteria) { setCriteria((before) => ({ ...before, [reviewKey(task)]: next })); }
  function noteIsAccepted(task: Task, key: string, span: WritingSpan) {
    const identity = noteKey(key, span);
    const languageReady = !!task.ege38?.languageReady || !!task.ege38Slots?.[key]?.languageReady;
    return !!acceptedNotes[reviewKey(task)]?.includes(identity) || (languageReady &&
      !!task.published?.fields[key]?.spans.some((saved) => noteKey(key, saved) === identity));
  }
  function acceptNote(task: Task, key: string, span: WritingSpan) {
    const attempt = reviewKey(task);
    setAcceptedNotes((before) => ({ ...before, [attempt]: [...(before[attempt] ?? []), noteKey(key, span)] }));
  }
  function editorId(task: Task, key: string) {
    return JSON.stringify([work.id, batchId, task.id, key, task.ege38Slots?.[key]?.attemptKey ?? reviewKey(task), task.values[key]]);
  }
  function editorFor(task: Task, key: string, feedback: WritingFeedback) {
    const id = editorId(task, key);
    const ordinary = feedback.fields[key] ?? { text: task.values[key], spans: [] };
    const snapshot = teacher && work.ege37Enabled ? privateEditors[id] : undefined;
    const field = snapshot?.field ?? ordinary;
    const decisions = snapshot?.decisions ?? field.spans.map(span => noteIsAccepted(task, key, span));
    function put(value?: PrivateEditor) {
      setPrivateEditors(before => {
        const next = { ...before };
        if (value) next[id] = value;
        else delete next[id];
        return next;
      });
    }
    function restore(saved: { field: WritingField; decisions?: boolean[] }, explicit = false) {
      if (!teacher || !work.ege37Enabled || saved.field.text !== task.values[key]) return;
      if (!explicit && (snapshot || touched.current.has(id) || task.draft?.fields[key] || ordinary.text !== task.values[key])) return;
      put({ field: saved.field, decisions: saved.field.spans.map((_, i) => saved.decisions?.[i] ?? false) });
    }
    return {
      props: { field, decisions, restore },
      privateMode: !!snapshot,
      ordinaryMode() { touched.current.add(id); put(); },
      accept(span: WritingSpan) {
        touched.current.add(id);
        if (!snapshot) return acceptNote(task, key, span);
        put({ field, decisions: field.spans.map((item, i) => item === span || decisions[i]) });
      },
      update(next: WritingField) {
        touched.current.add(id);
        if (!snapshot) return change(task, { ...feedback, fields: { ...feedback.fields, [key]: next } });
        const accepted = new Set(field.spans.filter((_, i) => decisions[i]).map(span => noteKey(key, span)));
        put({ field: next, decisions: next.spans.map(span => accepted.has(noteKey(key, span))) });
      },
    };
  }
  function open(task: Task) {
    change(task, { ...draft(task), correct: false });
    setFocused(task.id);
    window.scrollTo(0, 0);
  }

  async function send(command: Record<string, unknown>,
    apply?: (result: { values: WritingValues; suggestions: Record<string, WritingSpan[]>; partial?: boolean }) => void,
    aiFailure?: (status?: number, reason?: string, criterion?: unknown) => void,
  ) {
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, version: work.version, answerKey: work.answerKey, batchId }) });
      if (!response.ok && aiFailure) {
        const error = await response.json().catch(() => undefined);
        aiFailure(response.status, error?.reason, error?.criterion);
        return false;
      }
      const result = await response.json();
      if (response.status === 422 && Array.isArray(result.missing)) {
        setMissing(result.missing);
        return false;
      }
      if (!response.ok) {
        if (response.status === 409 && command.type === "publishManualEge38") {
          setNotice("Попытка или версия работы изменились. Перезагрузите страницу перед выставлением новых баллов.");
          return false;
        }
        setNotice(response.status === 409 ? command.conditionBinding || command.type === "publishEge38"
          ? "Условие задания или версия работы изменились. Скопируйте несохранённый текст, перезагрузите страницу и сверьте источник."
          : "Работа обновилась в другой вкладке. Скопируйте несохранённый текст и перезагрузите страницу."
          : response.status === 422 ? command.type === "assessEge38"
            ? "Проверьте условие задания №38 и данные таблицы или диаграммы."
            : "Заполните все строки ответа."
          : "Не удалось выполнить действие. Повторите попытку.");
        return false;
      }
      if (apply) apply(result);
      else {
        try {
          const latest = await fetch(batchId ? `${endpoint}?batch=${encodeURIComponent(batchId)}` : endpoint, { cache: "no-store" });
          if (!latest.ok) throw new Error("refresh");
          setWork(await latest.json());
        } catch (error) {
          if (command.type !== "assessEge38" || !aiFailure) throw error;
          aiFailure(undefined, "refresh");
          return false;
        }
      }
      return true;
    } catch {
      if (aiFailure) aiFailure();
      else setNotice("Не удалось обновить работу. Проверьте соединение и повторите попытку.");
      return false;
    } finally { setBusy(false); }
  }

  async function finish(action: "accept" | "return", allowMissing = false) {
    const feedback = Object.fromEntries(work.tasks.flatMap((task) => {
      if (!ready.includes(task) || (only && only !== task.id)) return [];
      const current = drafts[reviewKey(task)];
      return current ? [[task.id, current]] : [];
    }));
    if (await send({ type: action, feedback, allowMissing, only })) {
      setDrafts((existing) => Object.fromEntries(Object.entries(existing).filter(([key]) =>
        !ready.some((task) => (!only || only === task.id) && reviewKey(task) === key))));
      setOnly(undefined);
      setAcceptedNotes({});
      setCriteria({});
      setFocused(undefined);
      setMissing([]);
      setConfirm(undefined);
      setNotice(action === "accept" ? (pending ? "Заполненные упражнения приняты. Остальные доступны ученику." : "Работа принята.") : "Доработка отправлена ученику.");
    }
  }

  async function saveLanguage(task: Task, feedback: WritingFeedback, slot?: string) {
    const attemptKey = slot ? task.ege38Slots?.[slot]?.attemptKey : task.ege38?.attemptKey;
    if (!attemptKey || !await send({ type: "publishLanguage", taskId: task.id, slot, attemptKey, feedback })) return false;
    if (!slot) setDrafts((before) => {
      const next = { ...before };
      delete next[reviewKey(task)];
      return next;
    });
    setNotice("Исправления сохранены и доступны ученику.");
    return true;
  }

  async function checkWithAi(task: Task, feedback: WritingFeedback, color: WritingColor) {
    const attempt = reviewKey(task);
    setAiPending(attempt);
    const show = (message: string) => setAiMessages((before) => ({ ...before, [attempt]: message }));
    show("");
    await send({ type: "ai", taskId: task.id }, ({ values, suggestions, partial }) => {
      let count = 0;
      const fields = Object.fromEntries(Object.entries(feedback.fields).map(([key, field]) => {
        const preserved = field.spans.filter((span) => !span.ai || span.countsAsError === false || noteIsAccepted(task, key, span));
        const sameMark = (left: WritingSpan, right: WritingSpan) =>
          left.kind === right.kind && left.start === right.start && left.end === right.end;
        const canUse = (span: WritingSpan) => span.ai && !preserved.some((saved) => sameMark(saved, span));
        const marked = replaceWriting({ text: values[key], spans: suggestions[key] ?? [] }, field.text, color).spans
          .filter(canUse)
          .slice(0, 400 - preserved.length);
        const retained = partial ? field.spans.filter((span) => canUse(span) &&
          !marked.some((added) => sameMark(added, span))).slice(0, 400 - preserved.length - marked.length) : [];
        count += marked.length;
        return [key, { ...field, spans: [...preserved, ...marked, ...retained] }];
      }));
      for (const key of Object.keys(fields)) editorFor(task, key, feedback).ordinaryMode();
      change(task, { ...feedback, fields });
      const hasSuggestions = Object.values(suggestions).some((spans) => spans.length);
      if (partial) {
        show(count > 0 ? "ИИ вернул часть замечаний. Проверьте текст перед отправкой."
          : "Разбор получился неполным. Прежние пометки сохранены.");
      } else if (!count) {
        show(hasSuggestions ? "Новые пометки ИИ не добавлены. Проверьте уже внесённые исправления."
          : "ИИ не нашёл языковых замечаний. Вы можете добавить свои пометки.");
      }
    }, (status, reason) => {
      show((reason && Object.hasOwn(aiFailureReasons, reason) && aiFailureReasons[reason]) ||
        (status && aiFailureStatuses[status]) ||
        "Проверка с помощью ИИ недоступна. Повторите попытку или добавьте пометки вручную.");
    });
    setAiPending(undefined);
  }

  const ready = work.tasks.filter((task) => (!task.studentDraft || only === task.id) && !task.awaitingSubmission && task.state !== "returned" && !task.hasRevision && writingComplete(task.values));
  const pending = work.tasks.length - ready.length;
  const actionable = ready.some((task) => task.state !== "accepted" || drafts[reviewKey(task)]);
  const discussion = { lessonId: work.id, role: teacher ? "teacher" as const : "student" as const, summaries: work.discussion.summaries };
  return <HomeworkDiscussionContext.Provider value={discussion}>
  <main className={`${styles.workspace} ${focused ? styles.fullscreen : ""}`}>
    {!teacher && <HomeworkCommentToast lessonId={work.id} latest={work.discussion.latest} />}
    <header className={styles.top}>
      <nav className={styles.actions} aria-label="Навигация по домашнему заданию">
        <Link className="btn plain sm" href={classHref}><Icon name="chevl" size="sm" />{teacher ? "К списку домашних заданий" : "К домашнему заданию"}</Link>
        {teacher && <Link className="btn plain sm" href="/teacher/homework">На проверку</Link>}
      </nav>
      <div>
        <h1>{teacher ? "Проверка письменной работы" : "Письменная работа"}</h1>
        {(work.title || work.learner) && <p className={styles.muted}>{[work.title, work.learner].filter(Boolean).join(" · ")}</p>}
      </div>
      {focused && <div className={styles.actions}>
        <button className="btn secondary sm" type="button" disabled={busy} onClick={() => { setFocused(undefined); window.scrollTo(0, 0); }}>Все упражнения</button>
        {work.tasks.length > 1 && <select className="input" aria-label="Упражнение" value={focused} disabled={busy}
          onChange={(event) => { const task = work.tasks.find(({ id }) => id === event.target.value); if (task) open(task); }}>
          {work.tasks.map((task, index) => <option key={task.id} value={task.id}>{index + 1}. {task.title || "Письменное упражнение"}</option>)}
        </select>}
      </div>}
    </header>
    {work.tasks.map((task, index) => {
      if (focused && focused !== task.id) return null;
      const complete = !task.awaitingSubmission && task.state !== "returned" && !task.hasRevision && writingComplete(task.values);
      const partial = teacher && (work.linkedCriteria || work.ege37Enabled) && !complete && task.type === "image" && task.state !== "returned" &&
        !task.hasRevision && Object.values(task.ege38Slots ?? {}).some(slot => slot?.attemptKey);
      const editing = teacher && (complete || partial) && focused === task.id;
      const feedback = editing ? { ...draft(task), correct: false } : draft(task);
      const essay = supportsMaterialAnswer(task.type) || task.type === "essay" || task.type === "image";
      const ege38 = essay ? task.ege38 : undefined;
      const egePrompt = task.prompts[0]?.prompt ?? "";
      const originalText = task.values.text ?? "";
      const languageField = feedback.fields.text;
      const savedLanguage = task.published?.fields.text;
      const languageMatchesOriginal = languageField?.text === originalText;
      const languageReady = !!ege38?.languageReady && languageMatchesOriginal &&
        sameWritingField(languageField, savedLanguage);
      const noGrammarErrors = languageMatchesOriginal && !writingHasCountedGrammar(languageField);
      const criteriaSlot = !!ege38?.attemptKey && (languageReady || noGrammarErrors);
      const assessment = criteriaSlot ? criteria[reviewKey(task)] : undefined;
      const color = colors[task.id] ?? "green";
      const allSpans = Object.values(feedback.fields).flatMap(({ spans }) => spans);
      const aiCount = allSpans.filter((span) => span.ai && !span.local).length;
      const localCount = allSpans.filter((span) => span.local).length;
      const aiStatus = [aiCount ? `Пометки ИИ: ${aiCount}.` : "", localCount ? `Локальные подсказки: ${localCount}.` : ""].filter(Boolean).join(" ");
      const filterable = filterKinds.filter((kind) =>
        Object.values((editing ? feedback : task.published)?.fields ?? {}).some((field) => field.spans.some((span) => span.kind === kind && isNote(span))));
      const fieldFilter = filterable.find((kind) => kind === filter[task.id]);
      const hasCountedTypo = Object.values(feedback.fields).some(({ spans }) =>
        spans.some((span) => span.kind === "typo" && span.countsAsError !== false && isNote(span)));
      const revision = revisions[task.revisionKey ?? task.id] ?? task.revision;
      const rowDecision = (key: string) => arrowRowDecision(
        task.values[key] ?? "", task.acceptedRows?.[key], task.state === "accepted", discussion.summaries[task.id]?.[key]?.correction,
      );
      const hasErrors = task.keyMatches && task.prompts.some(({ key }) => !task.keyMatches?.[key] && rowDecision(key).rejected);
      const draftStatus = teacher && (drafts[reviewKey(task)] || task.draft) ? (feedback.correct ? "Всё верно · черновик" : "Черновик проверки") : null;
      const currentStatus = task.checkedWithSkips ? "Проверено автоматически" : task.awaitingSubmission ? "Черновик ученика" : task.studentDraft && !task.state ? "Можно проверить" : task.state === "returned" && (task.hasRevision || revision) ? "Доработка начата" : !complete && !task.state ? "Не завершено" : draftStatus ?? (task.state === "accepted" && hasErrors ? "Проверено" : task.state && status[task.state]);
      return <section className={styles.card} key={`${task.id}:${reviewKey(task)}`} id={`exercise-${task.id}`}>
        <div className={styles.heading}>
          <h2>{index + 1}. {task.title || "Письменное упражнение"}</h2>
          {currentStatus && <span className={`${styles.status} ${feedback.correct && !hasErrors ? styles.correct : ""}`}>{currentStatus}</span>}
        </div>
        {!complete && !task.state && !task.checkedWithSkips && <p className={styles.muted}>{teacher
          ? "Ученик ещё не завершил упражнение. Оно останется открытым."
          : <Link href={classHref}>Продолжить в домашнем задании</Link>}</p>}
        {teacher && task.studentDraft && complete && !task.state && <p className={styles.muted}>Ученик ещё не нажал «Отправить учителю». Заполненный ответ уже можно принять, вернуть или исправить. Отметку потом можно изменить.</p>}
        <fieldset disabled={busy} className={styles.controls}>
        {editing && <>
          <div className={styles.assignment}>
            {task.prompts.length === 1 ? <p>{task.prompts[0].prompt}</p> : <ol>
              {task.prompts.map(({ key, prompt }) => <li key={key}>{prompt}</li>)}
            </ol>}
          </div>
          <div className={styles.reviewBar}>
            <button className="btn primary" type="button" disabled={busy || !Object.values(task.values).some((text) => text.trim())}
              onClick={() => void checkWithAi(task, feedback, color)}>
              <Icon name="spark" />{aiPending === reviewKey(task) ? "ИИ проверяет…" : "Проверить ошибки с ИИ"}
            </button>
            {(aiMessages[reviewKey(task)] || aiStatus) && <span className="small muted" role="status">
              {aiMessages[reviewKey(task)] || aiStatus}
            </span>}
          </div>
        </>}
        {task.state === "returned" && !teacher && <p className={styles.note}>
          Преподаватель просит переделать это упражнение. Можно изменить предыдущий ответ или написать новый.
        </p>}
        {editing && filterable.length > 0 && <div className={`pl-annotated ${styles.actions} ${styles.annotationFilters}`} role="group" aria-label="Фильтр пометок">
          <button className={`btn sm ${fieldFilter ? "secondary" : "tinted"}`} type="button" aria-pressed={!fieldFilter} onClick={() => setFilter({ ...filter, [task.id]: undefined })}>Все</button>
          {filterable.map((kind) =>
            <button className="btn sm" type="button" data-category={kind} key={kind} aria-pressed={fieldFilter === kind} onClick={() => setFilter({ ...filter, [task.id]: kind })}>{labels[kind]}</button>)}
        </div>}
        {editing && filterable.includes("typo") && <div className={`${styles.actions} ${styles.egeActions}`}>
          <button className="btn secondary sm" type="button" disabled={!hasCountedTypo} onClick={() => change(task, {
            ...feedback,
            fields: Object.fromEntries(Object.entries(feedback.fields).map(([key, field]) => [key, {
              ...field, spans: field.spans.map((span) => span.kind === "typo" && isNote(span) ? { ...span, countsAsError: false } : span),
            }])),
          })}>Все опечатки — без зачёта</button>
        </div>}
        {task.prompts.map(({ key, prompt }, fieldIndex) => {
          const published = task.published?.fields[key];
          const { manual: manuallyAccepted, approved: accepted, rejected } = rowDecision(key);
          const matched = task.keyMatches?.[key] ?? false;
          const counted = !!task.keyMatches && !matched && accepted && !!task.values[key]?.trim();
          const rowEditing = editing && (!partial || !!task.ege38Slots?.[key]?.attemptKey) && !(task.keyMatches && (matched || accepted));
          const editor = editorFor(task, key, feedback);
          const showPublished = published && (published.spans.length || published.text !== task.values[key]);
          return <div className={styles.row} key={key}>
            {!editing && prompt && <p className={styles.prompt}>{prompt}</p>}
            {!rowEditing && showPublished ? <PublishedWritingFeedback original={task.values[key] ?? ""} field={published} /> :
              <div className={rowEditing ? styles.columns : undefined}>
              <div>
                <h3 className={styles.columnHeading}>{task.state === "submitted" ? `Попытка ${task.attempts.length + 1}` : "Ответ ученика"}
                  {editing && task.prompts.length > 1 ? ` · ${fieldIndex + 1}` : ""}
                </h3>
                <div className={`${styles.paper} ${matched ? styles.correct : counted ? styles.counted : task.keyMatches && rejected ? styles.incorrect : ""}`}>
                  <div className={styles.text}>{task.values[key] || "Ответ отсутствует"}</div>
                </div>
              </div>
              {rowEditing && <div>
                <div className={styles.columnHeading}>
                  {essay ? <h3>Пометки к исходному ответу</h3> : <label className={styles.inkControl}><Icon name="palette" size="sm" /><span>Цвет вставок</span>
                    <select className="input" value={color}
                      onChange={(event) => setColors({ ...colors, [task.id]: event.target.value as WritingColor })}>
                      {writingColors.map((value) => <option key={value} value={value}>{labels[value]}</option>)}
                    </select>
                  </label>}
                </div>
                {editor.privateMode && <p className={styles.muted}>Пометки ЕГЭ 37 · отдельно от обычной проверки.
                  <button type="button" className="btn plain sm" onClick={editor.ordinaryMode}>К обычным пометкам</button>
                </p>}
                <FieldEditor key={editor.privateMode ? "private37" : "ordinary"} field={editor.props.field} label={`Правки · строка ${fieldIndex + 1}`} color={color} filter={editor.privateMode ? undefined : fieldFilter}
                  readOnly={essay}
                  accept={essay ? editor.accept : undefined}
                  isAccepted={essay ? (span) => editor.props.decisions[editor.props.field.spans.indexOf(span)] : undefined}
                  update={editor.update} />
              </div>}
            </div>}
            {task.keyMatches ? <HomeworkArrowReview taskId={task.id} row={key} answer={task.values[key] ?? ""} keyText={task.keyTexts?.[key] ?? ""} matched={matched} approved={accepted}
              manuallyAccepted={manuallyAccepted} reference={counted && task.keyTexts?.[key] ? <div className="hw-key-slot"><b>Ответ по ключу</b><span>{task.keyTexts[key]}</span></div> : undefined} onVerdict={(accepted) => setWork((previous) => ({
                ...previous, tasks: previous.tasks.map((item) => {
                  if (item.id !== task.id || item.values[key] !== task.values[key]) return item;
                  const acceptedRows = { ...item.acceptedRows };
                  if (accepted) acceptedRows[key] = task.values[key];
                  else acceptedRows[key] = null;
                  return { ...item, acceptedRows };
                }),
              }))} /> : (!editing || !essay) && <HomeworkThread taskId={task.id} row={key} answered={!!task.values[key]?.trim()} />}
            {task.type === "image" && (() => {
              const slotReview = task.ege38Slots?.[key];
              const originalSlot = task.values[key] ?? "";
              const languageSlot = feedback.fields[key];
              const savedSlot = task.published?.fields[key];
              const slotMatches = languageSlot?.text === originalSlot;
              const slotReady = !!slotReview?.languageReady && slotMatches && sameWritingField(languageSlot, savedSlot);
              const slotNoGrammar = slotMatches && !writingHasCountedGrammar(languageSlot);
              const slotOpen = !!slotReview?.attemptKey && (slotReady || slotNoGrammar);
              const slotChoice = slotOpen ? criteria[`${task.id}:${key}`] : undefined;
              const chooseSlot = (next?: Criteria) => setCriteria((before) => ({ ...before, [`${task.id}:${key}`]: next }));
              return <>
                {work.ege37Enabled && (editing || !teacher) && originalSlot && <Ege37Review key={slotReview?.attemptKey ?? originalSlot} endpoint={endpoint} taskId={task.id} slot={key} teacher={teacher} {...editor.props} original={originalSlot} batchId={batchId} />}
                {editing && (!partial || work.linkedCriteria) && slotReview?.attemptKey && <div className={styles.reviewStages}>
                  {slotMatches ? <div className={styles.reviewStage}>
                    <div className={styles.actions}>
                      {!slotReady && <button type="button" className={`btn ${slotOpen ? "secondary" : "primary"}`} disabled={!slotReview.attemptKey}
                        onClick={() => void saveLanguage(task, feedback, key)}>Сохранить исправления</button>}
                      {slotReady && <p role="status" className={styles.muted}>Исправления сохранены и доступны ученику.</p>}
                    </div>
                    {!slotReady && <p className={styles.muted}>{slotOpen
                      ? "Грамматических ошибок нет. Проверку по критериям можно открыть сразу — отметка без этих пометок сохранится для ученика."
                      : slotReview.languageReady ?
                      "Пометки изменились. Сохраните исправления ещё раз перед проверкой по критериям." :
                      "Сохранение отправит оставшиеся пометки ученику и откроет проверку по критериям. Если ошибок нет, сохраните без пометок."}</p>}
                  </div> : <div className={styles.reviewStage}>
                    <p className={styles.muted}>В черновике изменён текст ответа. Для проверки по критериям пометки должны относиться к исходному ответу.</p>
                    <button type="button" className="btn secondary sm" onClick={() => {
                      if (window.confirm("Вернуть исходный текст? Пометки исправленной версии в этом черновике будут сброшены.")) {
                        const field = savedSlot?.text === originalSlot ? savedSlot : { text: originalSlot, spans: [] };
                        change(task, { ...feedback, fields: { ...feedback.fields, [key]: field } });
                      }
                    }}>Вернуть исходный текст</button>
                  </div>}
                  {slotOpen && <div className={styles.reviewStage}>
                    <button type="button" className={`btn ${slotChoice ? "tinted" : "primary"} lg`} aria-expanded={!!slotChoice}
                      aria-controls={`criteria-${task.id}-${key}`} onClick={() => void (async () => {
                        if (slotChoice) { chooseSlot(undefined); return; }
                        if (!slotReady && !await saveLanguage(task, feedback, key)) return;
                        chooseSlot("choose");
                      })()}>
                      Проверить работу по критериям
                    </button>
                    <div id={`criteria-${task.id}-${key}`} hidden={!slotChoice}>
                      <div className={styles.actions} role="group" aria-label="Вид проверки по критериям">
                        <button type="button" className={`btn ${slotChoice === "writing" ? "tinted" : "secondary"}`} aria-pressed={slotChoice === "writing"}
                          onClick={() => void (async () => {
                            if (!slotReady && !await saveLanguage(task, feedback, key)) return;
                            chooseSlot("writing");
                          })()}>ЕГЭ · Writing №38</button>
                        <button type="button" className={`btn ${slotChoice === "speaking" ? "tinted" : "secondary"}`} aria-pressed={slotChoice === "speaking"}
                          onClick={() => void (async () => {
                            if (!slotReady && !await saveLanguage(task, feedback, key)) return;
                            chooseSlot("speaking");
                          })()}>ЕГЭ · Speaking №4</button>
                      </div>
                    </div>
                  </div>}
                </div>}
                {editing && slotChoice === "speaking" && <Speaking4Condition key={slotReview?.attemptKey} lessonId={work.id} taskId={task.id} slot={key} batchId={batchId}
                  mode="typed" disabled={busy} language={{ text: originalSlot, revision: slotReview?.languageRevision, marks: [] }} />}
                {editing && slotReview && slotChoice === "writing" && <Ege38Review endpoint={`${endpoint}/ege-condition`} taskId={task.id} batchId={batchId} slot={key} attemptKey={slotReview.attemptKey}
                  originalText={originalSlot} prompt={prompt} draft={slotReview.draft} published={slotReview.published} publishedDraftId={slotReview.publishedDraftId}
                  languageReady={slotReady} busy={busy}
                  assess={async (condition, conditionBinding, repeats) => {
                    let failure: string | undefined;
                    const ok = await send({ type: "assessEge38", taskId: task.id, slot: key, condition, conditionBinding, repeats }, undefined,
                      (status, reason, criterion) => { failure = ege38AssessmentMessage(status, reason, criterion); });
                    if (ok) setNotice("Черновик оценки готов.");
                    return failure;
                  }}
                  publish={async (assessmentId, marks, comments, overview, choices, decision) => {
                    const ok = await send({ type: "publishEge38", taskId: task.id, slot: key, assessmentId, marks, comments, overview, choices, decision });
                    if (ok) setNotice("Оценка опубликована.");
                    return ok;
                  }}
                  publishManual={async (marks, comments) => {
                    if (!slotReview.attemptKey) return false;
                    const ok = await send({ type: "publishManualEge38", taskId: task.id, slot: key, attemptKey: slotReview.attemptKey, marks, comments });
                    if (ok) setNotice("Оценка опубликована.");
                    return ok;
                  }} />}
                {slotReview?.published && <Ege38Published report={slotReview.published} />}
                {task.speaking4Slots?.[key] && <Speaking4Published report={task.speaking4Slots[key]} hideText={!!task.published} />}
              </>;
            })()}
          </div>;
        })}
        {work.ege37Enabled && (editing || !teacher) && task.type === "essay" && originalText && <Ege37Review key={ege38?.attemptKey ?? originalText} endpoint={endpoint} taskId={task.id} slot="text" teacher={teacher} {...editorFor(task, "text", feedback).props} original={originalText} batchId={batchId} />}
        {editing && ege38 && <div className={styles.reviewStages}>
          {languageMatchesOriginal ? <div className={styles.reviewStage}>
            <div className={styles.actions}>
              {!languageReady && <button type="button" className={`btn ${criteriaSlot ? "secondary" : "primary"}`} disabled={!ege38.attemptKey}
                onClick={() => void saveLanguage(task, feedback)}>Сохранить исправления</button>}
              {languageReady && <p role="status" className={styles.muted}>Исправления сохранены и доступны ученику.</p>}
            </div>
            {!languageReady && <p className={styles.muted}>{criteriaSlot
              ? "Грамматических ошибок нет. Проверку по критериям можно открыть сразу — отметка без этих пометок сохранится для ученика."
              : ege38.languageReady ?
              "Пометки изменились. Сохраните исправления ещё раз перед проверкой по критериям." :
              "Сохранение отправит оставшиеся пометки ученику и откроет проверку по критериям. Если ошибок нет, сохраните без пометок."}</p>}
          </div> : <div className={styles.reviewStage}>
            <p className={styles.muted}>В черновике изменён текст ответа. Для проверки по критериям пометки должны относиться к исходному ответу.</p>
            <button type="button" className="btn secondary sm" onClick={() => {
              if (window.confirm("Вернуть исходный текст? Пометки исправленной версии в этом черновике будут сброшены.")) {
                const field = savedLanguage?.text === originalText ? savedLanguage : { text: originalText, spans: [] };
                change(task, { ...feedback, fields: { ...feedback.fields, text: field } });
              }
            }}>Вернуть исходный текст</button>
          </div>}
          {criteriaSlot && <div className={styles.reviewStage}>
            <button type="button" className={`btn ${assessment ? "tinted" : "primary"} lg`} aria-expanded={!!assessment}
              aria-controls={`criteria-${task.id}`} onClick={() => void (async () => {
                if (assessment) { chooseCriteria(task, undefined); return; }
                if (!languageReady && !await saveLanguage(task, feedback)) return;
                chooseCriteria(task, "choose");
              })()}>
              Проверить работу по критериям
            </button>
            <div id={`criteria-${task.id}`} hidden={!assessment}>
              <div className={styles.actions} role="group" aria-label="Вид проверки по критериям">
                <button type="button" className={`btn ${assessment === "writing" ? "tinted" : "secondary"}`} aria-pressed={assessment === "writing"}
                  onClick={() => void (async () => {
                    if (!languageReady && !await saveLanguage(task, feedback)) return;
                    chooseCriteria(task, "writing");
                  })()}>ЕГЭ · Writing №38</button>
                <button type="button" className={`btn ${assessment === "speaking" ? "tinted" : "secondary"}`} aria-pressed={assessment === "speaking"}
                  onClick={() => void (async () => {
                    if (!languageReady && !await saveLanguage(task, feedback)) return;
                    chooseCriteria(task, "speaking");
                  })()}>ЕГЭ · Speaking №4</button>
              </div>
            </div>
          </div>}
        </div>}
        {task.legacyComment && task.legacyComment !== task.comment && <p className={styles.note}>{task.legacyComment}</p>}
        {task.published?.note && task.published.note !== task.comment && <p className={styles.note}>{task.published.note}</p>}
        {editing && assessment === "speaking" && <Speaking4Condition key={ege38?.attemptKey} lessonId={work.id} taskId={task.id} batchId={batchId}
          mode="typed" disabled={busy} language={{ text: originalText, revision: ege38?.languageRevision, marks: [] }} />}
        {editing && ege38 && assessment === "writing" && <Ege38Review endpoint={`${endpoint}/ege-condition`} taskId={task.id} batchId={batchId} attemptKey={ege38.attemptKey}
            originalText={originalText} prompt={egePrompt} draft={ege38.draft} published={ege38.published} publishedDraftId={ege38.publishedDraftId}
            languageReady={languageReady} busy={busy}
            assess={async (condition, conditionBinding, repeats) => {
              let failure: string | undefined;
              const ok = await send({ type: "assessEge38", taskId: task.id, condition, conditionBinding, repeats }, undefined,
                (status, reason, criterion) => { failure = ege38AssessmentMessage(status, reason, criterion); });
              if (ok) setNotice("Черновик оценки готов.");
              return failure;
            }}
            publish={async (assessmentId, marks, comments, overview, choices, decision) => {
              const ok = await send({ type: "publishEge38", taskId: task.id, assessmentId, marks, comments, overview, choices, decision });
              if (ok) setNotice("Оценка опубликована.");
              return ok;
            }}
            publishManual={async (marks, comments) => {
              if (!ege38.attemptKey) return false;
              const ok = await send({ type: "publishManualEge38", taskId: task.id, attemptKey: ege38.attemptKey, marks, comments });
              if (ok) setNotice("Оценка опубликована.");
              return ok;
            }} />}
        {ege38?.published && <Ege38Published report={ege38.published} />}
        {task.speaking4Published && <Speaking4Published report={task.speaking4Published} hideText={!!task.published} />}

        {teacher && <div className={`${styles.actions} ${styles.taskActions}`}>
          {complete && task.state !== "accepted" && <button className="btn tinted sm" disabled={busy} type="button" onClick={() => {
            setOnly(task.id); setConfirm("accept"); setMissing([]);
            requestAnimationFrame(() => document.getElementById("homework-decision")?.scrollIntoView({ block: "nearest" }));
          }}>Принять упражнение</button>}
          {complete && task.state !== "accepted" && <button className="btn secondary sm" disabled={busy} type="button" onClick={() => {
            change(task, { ...feedback, correct: false }); setOnly(task.id); setConfirm("return"); setMissing([]);
            requestAnimationFrame(() => document.getElementById("homework-decision")?.scrollIntoView({ block: "nearest" }));
          }}>Вернуть упражнение</button>}
          {!editing && (complete || partial) && <>
            <button className="btn tinted sm" type="button" onClick={() => open(task)}><Icon name="pencil" size="sm" />Исправить</button>
          </>}
          {editing && complete && <button className="btn secondary sm" type="button" disabled={busy} onClick={async () => {
            if (await send({ type: "save", taskId: task.id, feedback })) setNotice("Черновик проверки сохранён.");
          }}>Сохранить черновик проверки</button>}
          {editing && essay && task.prompts.map(({ key }) => <HomeworkThread key={key} taskId={task.id} row={key} answered={!!task.values[key]?.trim()} />)}
          <HomeworkThread taskId={task.id} row={exerciseDiscussion} answered legacy={task.comment}
            label="Комментарий к упражнению" openRequest={commentTarget?.id === task.id ? commentTarget.request : 0} />
        </div>}
        {!teacher && <HomeworkThread taskId={task.id} row={exerciseDiscussion} legacy={task.comment} label="Комментарий к упражнению" />}
        <History task={task} />
        {!teacher && (task.state === "returned" || task.state === "accepted") && <>
          <div className={styles.actions}>
            {task.state === "returned" && <button className="btn secondary sm" type="button" onClick={() => updateRevision(task, { ...task.values })}>Редактировать ответ</button>}
            <button className="btn secondary sm" type="button" onClick={() => updateRevision(task, Object.fromEntries(task.prompts.map(({ key }) => [key, ""])))}>{task.state === "accepted" ? "Переписать работу" : "Переписать ответ"}</button>
          </div>
          {revision && <div className={styles.revision}>
            <h3>Новая попытка</h3>
            {task.prompts.map(({ key, prompt }, position) => <label key={key}>{prompt || `Ответ ${position + 1}`}
              <textarea className="textarea" aria-label={`Новая попытка · строка ${position + 1}`} disabled={busy} maxLength={maxWritingText} value={revision[key] ?? ""}
                onChange={(event) => updateRevision(task, { ...revision, [key]: event.target.value })} />
            </label>)}
            <div className={styles.actions}>
              <button className="btn secondary sm" type="button" disabled={busy} onClick={async () => {
                if (await send({ type: "revision", taskId: task.id, values: revision, submit: false })) { forgetRevision(task); setNotice("Черновик ответа сохранён."); }
              }}>Сохранить черновик ответа</button>
              <button type="button" className="btn primary" disabled={busy || !writingComplete(revision)} onClick={async () => {
                if (await send({ type: "revision", taskId: task.id, values: revision, submit: true })) { forgetRevision(task); setNotice("Новая попытка отправлена учителю."); }
              }}>Отправить учителю</button>
            </div>
            {!writingComplete(revision) && <p className={styles.muted}>Для отправки заполните все строки упражнения.</p>}
          </div>}
        </>}
        </fieldset>
      </section>;
    })}
    {teacher && !!batchId && work.outstanding.length > 0 && <div className={styles.card}>
      Осталось у ученика · {work.outstanding.length}
      <HomeworkReminder lessonId={work.id} batchId={batchId} />
    </div>}
    {teacher && actionable && <footer className={styles.card}>
      {pending > 0 && <p className={styles.muted}>Заполнено письменных упражнений — {ready.length} из {work.tasks.length}. Незавершённые останутся доступны ученику.</p>}
      {confirm ? <>
        {(() => {
          const selected = ready.filter((task) => (!only || task.id === only) &&
            (task.state !== "accepted" || drafts[reviewKey(task)] || task.draft));
          const revise = confirm === "accept" ? 0 : selected.filter((task) => !draft(task).correct).length;
          return <p className={styles.muted}>Принять · {selected.length - revise}　На доработку · {revise}　Без изменений · {work.tasks.length - selected.length}</p>;
        })()}
        <p id="homework-decision">{only ? `${confirm === "accept" ? "Принять" : "Вернуть на доработку"} только «${work.tasks.find((task) => task.id === only)?.title}»? Остальные упражнения сохранят свой статус.` : confirm === "accept" ? "Сданные письменные упражнения будут отмечены как верные. Черновики останутся у ученика. Проверьте, нужно ли отправить что-то на доработку." : guidance}</p>
        {missing.length > 0 && <p role="alert">Упражнения {missing.map((id) => work.tasks.findIndex((task) => task.id === id) + 1).join(", ")} без комментариев.</p>}
        <div className={styles.actions}>
          {missing.length > 0 && <button className="btn secondary" type="button" onClick={() => {
            const task = work.tasks.find(({ id }) => id === missing[0]);
            if (task) { open(task); setCommentTarget((before) => ({ id: task.id, request: (before?.request ?? 0) + 1 })); }
            setConfirm(undefined);
            setMissing([]);
          }}>Добавить комментарий</button>}
          <button type="button" className="btn primary" disabled={busy} onClick={() => void finish(confirm, missing.length > 0)}>
            {confirm === "accept" ? "Подтвердить принятие" : missing.length > 0 ? "Всё равно отправить" : "Подтвердить доработку"}
          </button>
          <button className="btn plain" type="button" onClick={() => { setConfirm(undefined); setMissing([]); }}>Отмена</button>
        </div>
      </> : <div className={styles.actions}>
        <button type="button" className="btn primary" onClick={() => { setOnly(undefined); setConfirm("accept"); }}>Принять работу</button>
        <button className="btn secondary" type="button" onClick={() => { setOnly(undefined); setConfirm("return"); }}>Отправить на доработку</button>
      </div>}
    </footer>}
    {notice && <div className={styles.toast} role="status"><span>{notice}</span><button className="btn plain sm" type="button" onClick={() => setNotice("")}>Закрыть</button></div>}
  </main>
  </HomeworkDiscussionContext.Provider>;
}
