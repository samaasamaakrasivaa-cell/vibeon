"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { Icon } from "../Icon";
import { WritingAnnotationDialog } from "./WritingAnnotationDialog";
import { HomeworkArrowReview } from "./HomeworkArrowReview";
import { Ege38Published, Ege38Review } from "./Ege38Review";
import { HomeworkCommentToast, HomeworkDiscussionContext, HomeworkThread } from "./HomeworkThread";
import { exerciseDiscussion } from "@/lib/homework-discussion";
import type { WritingView } from "@/lib/homework-writing-server";
import {
  maxWritingText, replaceWriting, writingCategories, writingColors, writingComplete,
  type WritingColor, type WritingFeedback, type WritingField, type WritingKind, type WritingSpan, type WritingValues,
} from "@/lib/homework-writing";
import styles from "./HomeworkWriting.module.css";

type Task = WritingView["tasks"][number];
const labels: Record<string, string> = {
  grammar: "Грамматика", vocabulary: "Лексика", register: "Регистр", punctuation: "Пунктуация",
  spelling: "Орфография", cohesion: "Связность",
  comment: "Комментарий", bold: "Жирный", italic: "Курсив", highlight: "Маркер",
  green: "Зелёный", orange: "Оранжевый", red: "Красный",
};
const status = { accepted: "Всё верно", returned: "На доработку", submitted: "Повторно отправлено" };
const isNote = (span: WritingSpan) => !!(span.note || span.replacement);
const ege38Prompt = /^(?:\s*Задание\s*)?\s*(?:№\s*)?38\.[12](?=\s|[.:)]|$)/iu;
const original = (task: Task): WritingFeedback => ({
  correct: task.state === "accepted",
  fields: Object.fromEntries(Object.entries(task.values).map(([key, text]) => [key, { text, spans: [] }])),
});

function MarkedText({ field, filter, interactive = true }: { field: WritingField; filter?: WritingKind; interactive?: boolean }) {
  const [detail, setDetail] = useState<WritingSpan[]>([]);
  const spans = field.spans.filter((span) => !filter || !isNote(span) || span.kind === filter);
  const borders = [...new Set([0, field.text.length, ...spans.flatMap(({ start, end }) => [start, end])])].sort((a, b) => a - b);
  return <>
    <div className={styles.text}>
      {borders.slice(0, -1).map((start, index) => {
        const end = borders[index + 1];
        const covering = spans.filter((span) => span.start <= start && span.end >= end);
        const notes = covering.filter(isNote);
        const attrs = {
          "data-kind": notes.at(-1)?.kind,
          "data-bold": covering.some(({ kind }) => kind === "bold") || undefined,
          "data-italic": covering.some(({ kind }) => kind === "italic") || undefined,
          "data-highlight": covering.some(({ kind }) => kind === "highlight") || undefined,
          "data-ink": covering.find(({ kind }) => writingColors.some((color) => color === kind))?.kind,
        };
        const value = field.text.slice(start, end);
        return notes.length && interactive
          ? <button type="button" className={styles.mark} key={start} {...attrs}
              onMouseEnter={() => setDetail(notes)} onFocus={() => setDetail(notes)} onClick={() => setDetail(notes)}>
              {value}
            </button>
          : <span key={start} {...attrs}>{value}</span>;
      })}
      {!field.text && interactive && <span className={styles.muted}>Ответ отсутствует</span>}
    </div>
    {interactive && detail.some((note) => spans.includes(note)) && <div className={styles.note} role="status">
      {detail.filter((note) => spans.includes(note)).map((note, index) => <div key={index}>
        <strong>{labels[note.kind]}</strong>
        {note.note && <div>{note.note}</div>}
        {note.replacement && <div>Вариант исправления — {note.replacement}</div>}
      </div>)}
      <button className="btn plain sm" type="button" onClick={() => setDetail([])}>Закрыть</button>
    </div>}
  </>;
}

export function PublishedWritingFeedback({ original, field }: { original: string; field: WritingField }) {
  const different = original !== field.text;
  return <div className={styles.publishedFeedback}>
    {different && <div>
      <h3>Ответ ученика</h3>
      <div className={styles.paper}><div className={styles.text}>{original}</div></div>
    </div>}
    <div>
      <h3>Пометки преподавателя</h3>
      <div className={styles.paper}><MarkedText field={field} /></div>
    </div>
  </div>;
}

function sameWritingField(left?: WritingField, right?: WritingField) {
  if (!left || !right || left.text !== right.text || left.spans.length !== right.spans.length) return false;
  return left.spans.every((span, i) => {
    const saved = right.spans[i];
    return span.start === saved.start && span.end === saved.end && span.kind === saved.kind &&
      span.note === saved.note && span.replacement === saved.replacement && !!span.ai === !!saved.ai;
  });
}

function FieldEditor({ field, update, label, filter, color, readOnly = false }: {
  field: WritingField; update: (value: WritingField) => void; label: string; filter?: WritingKind; color: WritingColor; readOnly?: boolean;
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
  const [editor, setEditor] = useState<{ kind: WritingKind; note: string; replacement: string; start: number; end: number; index?: number; anchor?: DOMRect }>();
  const [preview, setPreview] = useState(false);

  function format(kind: WritingKind) {
    if (!range) return;
    const existing = field.spans.findIndex((span) => span.kind === kind && span.start === range.start && span.end === range.end);
    if (existing < 0 && field.spans.length >= 400) return;
    update({ ...field, spans: existing >= 0 ? field.spans.filter((_, index) => index !== existing) : [...field.spans, { start: range.start, end: range.end, kind }] });
  }

  function saveNote(event: FormEvent) {
    event.preventDefault();
    if (!editor || (!editor.note.trim() && (editor.kind === "comment" || !editor.replacement.trim())) ||
      (editor.index === undefined && field.spans.length >= 400)) return;
    const { kind, note, replacement, start, end, index } = editor;
    const span = { kind, note: note.trim() || undefined, replacement: replacement.trim() || undefined, start, end };
    update({ ...field, spans: index === undefined ? [...field.spans, span] : field.spans.map((item, position) => position === index ? span : item) });
    setEditor(undefined);
  }

  return <div className={styles.field}>
    {preview ? <div className={styles.paper}><MarkedText field={field} filter={filter} /></div> : <div className={styles.editbox}>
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
          onMouseDown={(event) => event.preventDefault()} onClick={() => setEditor({ ...range, kind: "grammar", note: "", replacement: "" })}><Icon name="flagI" /></button>
        <button className="iconbtn" type="button" title="Комментарий к выделению" aria-label="Комментарий к выделению"
          onMouseDown={(event) => event.preventDefault()} onClick={() => setEditor({ ...range, kind: "comment", note: "", replacement: "" })}><Icon name="msg" /></button>
      </div>}
    </div>}
    <div className={styles.actions}>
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
          <label>Вариант исправления
            <input className="input w-full" maxLength={500} autoFocus value={editor.replacement} onChange={(event) => setEditor({ ...editor, replacement: event.target.value })} />
          </label>
        </>}
        <label>Комментарий
          <textarea className="textarea w-full" rows={3} required={editor.kind === "comment"} autoFocus={editor.kind === "comment"} maxLength={800}
            value={editor.note} onChange={(event) => setEditor({ ...editor, note: event.target.value })} />
        </label>
        <div className={styles.actions}>
          <button type="submit" className="btn primary sm" disabled={!editor.note.trim() && (editor.kind === "comment" || !editor.replacement.trim())}>Сохранить пометку</button>
          <button type="button" className="btn secondary sm" onClick={() => { setEditor(undefined); setRange(undefined); }}>Отмена</button>
        </div>
      </form>
    </WritingAnnotationDialog>}
    {field.spans.some(isNote) && <ul className={styles.marks}>
      {field.spans.map((span, index) => isNote(span) && (!filter || filter === span.kind) ? <li key={index}>
        <div><strong>{labels[span.kind]}{span.ai ? " · ИИ" : ""}</strong> · {field.text.slice(span.start, span.end)}<br />{span.note}{span.replacement && <> → {span.replacement}</>}</div>
        <div className={styles.actions}>
          <button className="btn plain sm" type="button" onClick={(event) => setEditor({ ...span, note: span.note ?? "", replacement: span.replacement ?? "", index, anchor: event.currentTarget.getBoundingClientRect() })}>Изменить</button>
          <button className="btn plain sm" type="button" onClick={() => { setEditor(undefined); update({ ...field, spans: field.spans.filter((_, position) => position !== index) }); }}>
            {span.ai ? "Отклонить" : "Убрать"}
          </button>
        </div>
      </li> : null)}
    </ul>}
  </div>;
}

function History({ task }: { task: Task }) {
  if (!task.attempts.length) return null;
  return <div className={styles.history}>{task.attempts.map(({ values, feedback, returnedAt, legacyComment, comment, ege38 }, index) =>
    <details key={`${returnedAt}-${index}`}>
      <summary>Попытка {index + 1} · ответ и комментарии</summary>
      {legacyComment && <p className={styles.note}>{legacyComment}</p>}
      {feedback.note && <p className={styles.note}>{feedback.note}</p>}
      {comment && <p className={styles.note}>{comment}</p>}
      {ege38 && <Ege38Published report={ege38} />}
      {task.prompts.map(({ key, prompt }) => <div key={key} className={styles.columns}>
        <div><p>{prompt}</p><div className={styles.paper}><div className={styles.text}>{values[key] || "Ответ отсутствует"}</div></div></div>
        <div><p>Пометки преподавателя</p><div className={styles.paper}>{feedback.fields[key] && <MarkedText field={feedback.fields[key]} />}</div></div>
      </div>)}
    </details>)}</div>;
}

export function HomeworkWriting({ initial, teacher, editId, classHref }: { initial: WritingView; teacher: boolean; editId?: string; classHref: string }) {
  const [work, setWork] = useState(initial);
  const [drafts, setDrafts] = useState<Record<string, WritingFeedback>>({});
  const [focused, setFocused] = useState(teacher && initial.tasks.some(({ id }) => id === editId) ? editId : undefined);
  const [revisions, setRevisions] = useState<Record<string, WritingValues>>({});
  const [filter, setFilter] = useState<Record<string, WritingKind | undefined>>({});
  const [colors, setColors] = useState<Record<string, WritingColor>>({});
  const [egeModes, setEgeModes] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"accept" | "return">();
  const [missing, setMissing] = useState<string[]>([]);
  const [commentTarget, setCommentTarget] = useState<{ id: string; request: number }>();
  const [aiMessages, setAiMessages] = useState<Record<string, string>>({});
  const [aiPending, setAiPending] = useState<string>();
  const endpoint = `/api/homework/${work.id}`;
  const batchId = work.batchId;
  const guidance = "Если упражнение выполнено верно, отметьте его кнопкой «Всё верно». Остальные упражнения вернутся ученику на доработку.";

  function draft(task: Task) {
    return drafts[task.id] ?? task.draft ?? (task.published && Object.keys(task.published.fields).every((key) => Object.hasOwn(task.values, key))
      ? task.published : original(task));
  }
  function change(task: Task, feedback: WritingFeedback) { setDrafts((before) => ({ ...before, [task.id]: feedback })); }
  function open(task: Task) {
    change(task, { ...draft(task), correct: false });
    setFocused(task.id);
    window.scrollTo(0, 0);
  }

  async function send(command: Record<string, unknown>, apply?: (result: { values: WritingValues; suggestions: Record<string, WritingSpan[]> }) => void) {
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...command, version: work.version, answerKey: work.answerKey, batchId }) });
      const result = await response.json();
      if (response.status === 422 && Array.isArray(result.missing)) {
        setMissing(result.missing);
        return false;
      }
      if (!response.ok) {
        if (command.type === "ai") return false;
        setNotice(response.status === 409 ? "Работа обновилась в другой вкладке. Скопируйте несохранённый текст и перезагрузите страницу."
          : response.status === 422 ? command.type === "assessEge38"
            ? "Проверьте условие задания №38 и данные таблицы или диаграммы."
            : "Заполните все строки ответа."
          : "Не удалось выполнить действие. Повторите попытку.");
        return false;
      }
      if (apply) apply(result);
      else {
        const latest = await fetch(batchId ? `${endpoint}?batch=${encodeURIComponent(batchId)}` : endpoint, { cache: "no-store" });
        if (!latest.ok) throw new Error("refresh");
        setWork(await latest.json());
      }
      return true;
    } catch {
      if (command.type !== "ai") setNotice("Не удалось обновить работу. Проверьте соединение и повторите попытку.");
      return false;
    } finally { setBusy(false); }
  }

  async function finish(action: "accept" | "return", allowMissing = false) {
    if (await send({ type: action, feedback: drafts, allowMissing })) {
      setDrafts({});
      setFocused(undefined);
      setMissing([]);
      setConfirm(undefined);
      setNotice(action === "accept" ? "Работа принята." : "Доработка отправлена ученику.");
    }
  }

  async function checkWithAi(task: Task, feedback: WritingFeedback, color: WritingColor) {
    setAiPending(task.id);
    setAiMessages((before) => ({ ...before, [task.id]: "" }));
    const done = await send({ type: "ai", taskId: task.id }, ({ values, suggestions }) => {
      let count = 0;
      const fields = Object.fromEntries(Object.entries(feedback.fields).map(([key, field]) => {
        const manual = field.spans.filter((span) => !span.ai);
        const marked = replaceWriting({ text: values[key], spans: suggestions[key] ?? [] }, field.text, color).spans
          .filter((span) => span.ai).slice(0, 400 - manual.length);
        count += marked.length;
        return [key, { ...field, spans: [...manual, ...marked] }];
      }));
      change(task, { ...feedback, fields });
      const hasSuggestions = Object.values(suggestions).some((spans) => spans.length);
      setAiMessages((before) => ({ ...before, [task.id]: count > 0 ? ""
        : hasSuggestions ? "ИИ нашёл замечания к исходнику. После редактирования они не совпали с текстом."
        : "ИИ не нашёл замечаний по лексике и грамматике. Вы можете добавить свои пометки." }));
    });
    if (!done) setAiMessages((before) => ({ ...before, [task.id]: "Проверка с помощью ИИ недоступна. Повторите попытку или добавьте пометки вручную." }));
    setAiPending(undefined);
  }

  const actionable = work.tasks.some((task) => task.state !== "accepted") || Object.keys(drafts).length > 0;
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
      const editing = teacher && focused === task.id;
      const feedback = editing ? { ...draft(task), correct: false } : draft(task);
      const ege38 = task.type === "essay" ? task.ege38 : undefined;
      const egePrompt = task.prompts[0]?.prompt ?? "";
      const egeMode = !!ege38 && (egeModes[task.id] ??
        !!(ege38.languageReady || ege38.draft || ege38.published || ege38Prompt.test(egePrompt)));
      const originalText = task.values.text ?? "";
      const languageField = feedback.fields.text;
      const languageMatchesOriginal = languageField?.text === originalText;
      const languageReady = !!ege38?.languageReady && languageMatchesOriginal &&
        sameWritingField(languageField, task.published?.fields.text);
      const color = colors[task.id] ?? "green";
      const aiCount = Object.values(feedback.fields).reduce((total, field) => total + field.spans.filter((span) => span.ai).length, 0);
      const filterable = [...writingCategories, "comment" as const].filter((kind) =>
        Object.values((editing ? feedback : task.published)?.fields ?? {}).some((field) => field.spans.some((span) => span.kind === kind && isNote(span))));
      const fieldFilter = filterable.find((kind) => kind === filter[task.id]);
      const revision = revisions[task.id] ?? task.revision;
      const draftStatus = teacher && (drafts[task.id] || task.draft) ? (feedback.correct ? "Всё верно · черновик" : "Черновик проверки") : null;
      const currentStatus = draftStatus ?? (task.state && status[task.state]);
      return <section className={styles.card} key={task.id} id={`exercise-${task.id}`}>
        <div className={styles.heading}>
          <h2>{index + 1}. {task.title || "Письменное упражнение"}</h2>
          {currentStatus && <span className={`${styles.status} ${feedback.correct ? styles.correct : ""}`}>{currentStatus}</span>}
        </div>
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
              <Icon name="spark" />{aiPending === task.id ? "ИИ проверяет…" : egeMode ? "Разобрать язык с ИИ" : "Проверить с помощью ИИ"}
            </button>
            {ege38 && <button className={`btn ${egeMode ? "tinted" : "secondary"} sm`} type="button" aria-pressed={egeMode}
              onClick={() => setEgeModes((previous) => ({ ...previous, [task.id]: !egeMode }))}>
              Оценка ЕГЭ №38
            </button>}
            {(aiMessages[task.id] || aiCount > 0) && <span className="small muted" role="status">
              {aiMessages[task.id] || `Пометки ИИ: ${aiCount}. Пояснения доступны в режиме просмотра.`}
            </span>}
          </div>
        </>}
        {task.state === "returned" && !teacher && <p className={styles.note}>
          Преподаватель просит переделать это упражнение. Можно изменить предыдущий ответ или написать новый.
        </p>}
        {filterable.length > 0 && <div className={styles.actions} role="group" aria-label="Фильтр пометок">
          <button className={`btn sm ${fieldFilter ? "secondary" : "tinted"}`} type="button" aria-pressed={!fieldFilter} onClick={() => setFilter({ ...filter, [task.id]: undefined })}>Все пометки</button>
          {filterable.map((kind) =>
            <button className="btn sm" type="button" data-kind={kind} key={kind} aria-pressed={fieldFilter === kind} onClick={() => setFilter({ ...filter, [task.id]: kind })}>{labels[kind]}</button>)}
        </div>}
        {task.prompts.map(({ key, prompt }, fieldIndex) => {
          const published = task.published?.fields[key];
          const manuallyAccepted = !!task.values[key]?.trim() && task.acceptedRows?.[key] === task.values[key];
          const accepted = task.state === "accepted" || manuallyAccepted;
          const matched = task.keyMatches?.[key] ?? false;
          const rowEditing = editing && !(task.keyMatches && (matched || accepted));
          const showPublished = published && (published.spans.length || published.text !== task.values[key]);
          return <div className={styles.row} key={key}>
            {!editing && prompt && <p className={styles.prompt}>{prompt}</p>}
            <div className={rowEditing || showPublished ? styles.columns : undefined}>
              <div>
                <h3 className={styles.columnHeading}>{task.state === "submitted" ? `Попытка ${task.attempts.length + 1}` : "Ответ ученика"}
                  {editing && task.prompts.length > 1 ? ` · ${fieldIndex + 1}` : ""}
                </h3>
                <div className={`${styles.paper} ${task.keyMatches && (matched || accepted) ? styles.correct : ""}`}>
                  <div className={styles.text}>{task.values[key] || "Ответ отсутствует"}</div>
                </div>
              </div>
              {rowEditing ? <div>
                <div className={styles.columnHeading}>
                  {egeMode ? <h3>Пометки к исходному ответу</h3> : <label className={styles.inkControl}><Icon name="palette" size="sm" /><span>Цвет вставок</span>
                    <select className="input" value={color}
                      onChange={(event) => setColors({ ...colors, [task.id]: event.target.value as WritingColor })}>
                      {writingColors.map((value) => <option key={value} value={value}>{labels[value]}</option>)}
                    </select>
                  </label>}
                </div>
                <FieldEditor field={feedback.fields[key] ?? { text: task.values[key], spans: [] }} label={`Правки · строка ${fieldIndex + 1}`} color={color} filter={fieldFilter}
                  readOnly={egeMode}
                  update={(field) => change(task, { ...feedback, fields: { ...feedback.fields, [key]: field } })} />
              </div> : showPublished ? <div>
                <h3>Пометки преподавателя</h3>
                <div className={styles.paper}><MarkedText field={published} filter={fieldFilter} /></div>
              </div> : null}
            </div>
            {task.keyMatches ? <HomeworkArrowReview taskId={task.id} row={key} answer={task.values[key] ?? ""} matched={matched} approved={accepted}
              manuallyAccepted={manuallyAccepted} onVerdict={(accepted) => setWork((previous) => ({
                ...previous, tasks: previous.tasks.map((item) => {
                  if (item.id !== task.id || item.values[key] !== task.values[key]) return item;
                  const acceptedRows = { ...item.acceptedRows };
                  if (accepted) acceptedRows[key] = task.values[key];
                  else delete acceptedRows[key];
                  return { ...item, acceptedRows };
                }),
              }))} /> : <HomeworkThread taskId={task.id} row={key} answered={!!task.values[key]?.trim()} />}
          </div>;
        })}
        {task.legacyComment && task.legacyComment !== task.comment && <p className={styles.note}>{task.legacyComment}</p>}
        {task.published?.note && task.published.note !== task.comment && <p className={styles.note}>{task.published.note}</p>}
        {ege38?.published && <Ege38Published report={ege38.published} />}
        {editing && ege38 && egeMode && <>
          {languageMatchesOriginal ? <div className={`${styles.actions} ${styles.egeActions}`}>
            {languageReady ? <p role="status" className={styles.muted}>Языковые пометки отправлены.</p> :
              <button type="button" className="btn secondary" disabled={busy || !originalText.trim()} onClick={async () => {
                if (await send({ type: "publishLanguage", taskId: task.id, feedback }))
                  setNotice("Языковые пометки отправлены ученику.");
              }}>Подтвердить текст и отправить пометки</button>}
          </div> : <div className={styles.field}>
            <p className={styles.muted}>Пометки для оценки №38 должны относиться к исходному ответу.</p>
            <div className={styles.actions}>
              <button type="button" className="btn secondary sm" disabled={busy} onClick={() => {
                if (window.confirm("Вернуть исходный текст? Пометки исправленной версии в этом черновике будут сброшены.")) {
                  change(task, { ...feedback, fields: { ...feedback.fields, text: { text: originalText, spans: [] } } });
                }
              }}>Вернуть исходный текст</button>
            </div>
          </div>}
          <Ege38Review prompt={egePrompt} draft={ege38.draft} published={ege38.published} publishedDraftId={ege38.publishedDraftId}
            languageReady={languageReady} busy={busy}
            assess={async (condition) => {
              const ok = await send({ type: "assessEge38", taskId: task.id, condition });
              if (ok) setNotice("Черновик оценки готов.");
              return ok;
            }}
            publish={async (assessmentId, marks, comments) => {
              const ok = await send({ type: "publishEge38", taskId: task.id, assessmentId, marks, comments });
              if (ok) setNotice("Оценка опубликована.");
              return ok;
            }} />
        </>}

        {teacher && <div className={`${styles.actions} ${styles.taskActions}`}>
          {!editing && <>
            <button className={`btn sm ${feedback.correct ? "tinted" : "secondary"}`} type="button" aria-pressed={feedback.correct}
              onClick={() => change(task, { ...feedback, correct: true })}><Icon name="check" size="sm" />Всё верно</button>
            <button className="btn tinted sm" type="button" onClick={() => open(task)}><Icon name="pencil" size="sm" />Исправить</button>
          </>}
          {editing && <button className="btn secondary sm" type="button" disabled={busy} onClick={async () => {
            if (await send({ type: "save", taskId: task.id, feedback })) setNotice("Черновик проверки сохранён.");
          }}>Сохранить черновик проверки</button>}
          <HomeworkThread taskId={task.id} row={exerciseDiscussion} answered legacy={task.comment}
            label="Комментарий к упражнению" openRequest={commentTarget?.id === task.id ? commentTarget.request : 0} />
        </div>}
        {!teacher && <HomeworkThread taskId={task.id} row={exerciseDiscussion} legacy={task.comment} label="Комментарий к упражнению" />}
        <History task={task} />
        {!teacher && task.state === "returned" && <>
          <div className={styles.actions}>
            <button className="btn secondary sm" type="button" onClick={() => setRevisions({ ...revisions, [task.id]: { ...task.values } })}>Редактировать ответ</button>
            <button className="btn secondary sm" type="button" onClick={() => setRevisions({ ...revisions, [task.id]: Object.fromEntries(task.prompts.map(({ key }) => [key, ""])) })}>Переписать ответ</button>
          </div>
          {revision && <div className={styles.revision}>
            <h3>Новая попытка</h3>
            {task.prompts.map(({ key, prompt }, position) => <label key={key}>{prompt || `Ответ ${position + 1}`}
              <textarea className="textarea" aria-label={`Новая попытка · строка ${position + 1}`} maxLength={maxWritingText} value={revision[key] ?? ""}
                onChange={(event) => setRevisions({ ...revisions, [task.id]: { ...revision, [key]: event.target.value } })} />
            </label>)}
            <div className={styles.actions}>
              <button className="btn secondary sm" type="button" disabled={busy} onClick={async () => {
                if (await send({ type: "revision", taskId: task.id, values: revision, submit: false })) setNotice("Черновик ответа сохранён.");
              }}>Сохранить черновик ответа</button>
              <button type="button" className="btn primary" disabled={busy || !writingComplete(revision)} onClick={async () => {
                if (await send({ type: "revision", taskId: task.id, values: revision, submit: true })) setNotice("Новая попытка отправлена на проверку.");
              }}>Отправить на проверку</button>
            </div>
            {!writingComplete(revision) && <p className={styles.muted}>Для отправки заполните все строки упражнения.</p>}
          </div>}
        </>}
        </fieldset>
      </section>;
    })}
    {teacher && actionable && <footer className={styles.card}>
      {confirm ? <>
        <p>{confirm === "accept" ? "Все письменные упражнения будут отмечены как верные. Проверьте, нужно ли отправить что-то на доработку." : guidance}</p>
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
        <button type="button" className="btn primary" onClick={() => setConfirm("accept")}>Принять работу</button>
        <button className="btn secondary" type="button" onClick={() => setConfirm("return")}>Отправить на доработку</button>
      </div>}
    </footer>}
    {notice && <div className={styles.toast} role="status"><span>{notice}</span><button className="btn plain sm" type="button" onClick={() => setNotice("")}>Закрыть</button></div>}
  </main>
  </HomeworkDiscussionContext.Provider>;
}
