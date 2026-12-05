"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { WritingView } from "@/lib/homework-writing-server";
import {
  maxWritingText, replaceWriting, writingCategories, writingColors, writingComplete,
  type WritingColor, type WritingFeedback, type WritingField, type WritingKind, type WritingSpan, type WritingValues,
} from "@/lib/homework-writing";
import styles from "./HomeworkWriting.module.css";

type Task = WritingView["tasks"][number];
const labels: Record<string, string> = {
  grammar: "Грамматика", vocabulary: "Лексика", register: "Регистр", punctuation: "Пунктуация",
  comment: "Комментарий", bold: "Жирный", italic: "Курсив", highlight: "Выделить",
  green: "Зелёный", orange: "Оранжевый", red: "Красный",
};
const status = { accepted: "Всё верно", returned: "На доработку", submitted: "Повторно отправлено" };
const isNote = (span: WritingSpan) => !!(span.note || span.replacement);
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
      <button type="button" onClick={() => setDetail([])}>Закрыть</button>
    </div>}
  </>;
}

function FieldEditor({ field, update, label, filter, color }: {
  field: WritingField; update: (value: WritingField) => void; label: string; filter?: WritingKind; color: WritingColor;
}) {
  const [range, setRange] = useState<{ start: number; end: number; top: number }>();
  const mirror = useRef<HTMLDivElement>(null);

  function select(start: number, end: number) {
    if (start >= end || !mirror.current) { setRange(undefined); return; }
    const root = mirror.current;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let offset = end;
    let top = 38;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const length = node.textContent?.length ?? 0;
      if (offset > length || !length) { offset -= length; continue; }
      const anchor = document.createRange();
      anchor.setStart(node, Math.max(offset - 1, 0));
      anchor.setEnd(node, offset);
      top = anchor.getBoundingClientRect().bottom - root.getBoundingClientRect().top + 8;
      break;
    }
    setRange({ start, end, top });
  }
  const [editor, setEditor] = useState<{ kind: WritingKind; note: string; replacement: string; start: number; end: number; index?: number }>();
  const [preview, setPreview] = useState(false);

  function format(kind: WritingKind) {
    if (!range) return;
    const existing = field.spans.findIndex((span) => span.kind === kind && span.start === range.start && span.end === range.end);
    if (existing < 0 && field.spans.length >= 400) return;
    update({ ...field, spans: existing >= 0 ? field.spans.filter((_, index) => index !== existing) : [...field.spans, { start: range.start, end: range.end, kind }] });
  }

  function saveNote(event: FormEvent) {
    event.preventDefault();
    if (!editor || !editor.note.trim() || (editor.index === undefined && field.spans.length >= 400)) return;
    const { kind, note, replacement, start, end, index } = editor;
    const span = { kind, note: note.trim(), replacement: replacement.trim() || undefined, start, end };
    update({ ...field, spans: index === undefined ? [...field.spans, span] : field.spans.map((item, position) => position === index ? span : item) });
    setEditor(undefined);
  }

  return <div className={styles.field}>
    {preview ? <div className={styles.paper}><MarkedText field={field} filter={filter} /></div> : <div className={styles.editbox}>
      <div ref={mirror} className={styles.mirror} aria-hidden="true"><MarkedText field={field} filter={filter} interactive={false} />{"\u200b"}</div>
      <textarea aria-label={label} value={field.text} maxLength={maxWritingText}
        onSelect={(event) => {
          const { selectionStart: start, selectionEnd: end } = event.currentTarget;
          select(start, end);
        }}
        onChange={(event) => { setRange(undefined); setEditor(undefined); update(replaceWriting(field, event.target.value, color)); }} />
      {range && <div className={styles.toolbar} style={{ top: range.top }} role="group" aria-label="Действия с выделенным текстом">
      {(["bold", "italic", "highlight"] as const).map((kind) =>
        <button type="button" key={kind} onMouseDown={(event) => event.preventDefault()} onClick={() => format(kind)}>{labels[kind]}</button>)}
      <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setEditor({ ...range, kind: "grammar", note: "", replacement: "" })}>Отметить как ошибку</button>
      <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setEditor({ ...range, kind: "comment", note: "", replacement: "" })}>Комментарий</button>
      </div>}
    </div>}
    <div className={styles.actions}>
      <button type="button" onClick={() => { setPreview(!preview); setRange(undefined); }}>
        {preview ? "Продолжить редактирование" : "Посмотреть разметку"}
      </button>
    </div>
    {editor && <form className={styles.noteForm} onSubmit={saveNote}>
      <strong>«{field.text.slice(editor.start, editor.end)}»</strong>
      {editor.kind !== "comment" && <label>Категория
        <select value={editor.kind} onChange={(event) => setEditor({ ...editor, kind: event.target.value as WritingKind })}>
          {writingCategories.map((kind) => <option value={kind} key={kind}>{labels[kind]}</option>)}
        </select>
      </label>}
      <label>{editor.kind === "comment" ? "Комментарий" : "Что исправить"}
        <textarea required maxLength={800} value={editor.note} onChange={(event) => setEditor({ ...editor, note: event.target.value })} />
      </label>
      {editor.kind !== "comment" && <label>Вариант исправления
        <input maxLength={500} value={editor.replacement} onChange={(event) => setEditor({ ...editor, replacement: event.target.value })} />
      </label>}
      <div className={styles.actions}>
        <button type="submit" className={styles.primary}>Сохранить пометку</button>
        <button type="button" onClick={() => setEditor(undefined)}>Отмена</button>
      </div>
    </form>}
    {field.spans.some(isNote) && <ul className={styles.marks}>
      {field.spans.map((span, index) => isNote(span) && (!filter || filter === span.kind) ? <li key={index}>
        <div><strong>{labels[span.kind]}{span.ai ? " · ИИ" : ""}</strong> · {field.text.slice(span.start, span.end)}<br />{span.note}{span.replacement && <> → {span.replacement}</>}</div>
        <div className={styles.actions}>
          <button type="button" onClick={() => setEditor({ ...span, note: span.note ?? "", replacement: span.replacement ?? "", index })}>Изменить</button>
          <button type="button" onClick={() => { setEditor(undefined); update({ ...field, spans: field.spans.filter((_, position) => position !== index) }); }}>
            {span.ai ? "Отклонить" : "Убрать"}
          </button>
        </div>
      </li> : null)}
    </ul>}
  </div>;
}

function History({ task }: { task: Task }) {
  if (!task.attempts.length) return null;
  return <div className={styles.history}>{task.attempts.map(({ values, feedback, returnedAt, legacyComment }, index) =>
    <details key={`${returnedAt}-${index}`}>
      <summary>Попытка {index + 1} · ответ и комментарии</summary>
      {legacyComment && <p className={styles.note}>{legacyComment}</p>}
      {feedback.note && <p className={styles.note}>{feedback.note}</p>}
      {task.prompts.map(({ key, prompt }) => <div key={key} className={styles.columns}>
        <div><p>{prompt}</p><div className={styles.paper}><div className={styles.text}>{values[key] || "Ответ отсутствует"}</div></div></div>
        <div><p>Пометки преподавателя</p><div className={styles.paper}>{feedback.fields[key] && <MarkedText field={feedback.fields[key]} />}</div></div>
      </div>)}
    </details>)}</div>;
}

export function HomeworkWriting({ initial, teacher, editId }: { initial: WritingView; teacher: boolean; editId?: string }) {
  const [work, setWork] = useState(initial);
  const [drafts, setDrafts] = useState<Record<string, WritingFeedback>>({});
  const [opened, setOpened] = useState<string[]>(editId ? [editId] : []);
  const [revisions, setRevisions] = useState<Record<string, WritingValues>>({});
  const [filter, setFilter] = useState<Record<string, WritingKind | undefined>>({});
  const [colors, setColors] = useState<Record<string, WritingColor>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<"accept" | "return">();
  const [missing, setMissing] = useState<string[]>([]);
  const [commentTarget, setCommentTarget] = useState<string>();
  const endpoint = `/api/homework/${work.id}`;
  const guidance = "Если упражнение выполнено верно, отметьте его кнопкой «Всё верно». Остальные упражнения вернутся ученику на доработку.";

  useEffect(() => {
    if (!commentTarget) return;
    document.getElementById(`comment-${commentTarget}`)?.focus();
    setCommentTarget(undefined);
  }, [commentTarget]);

  function draft(task: Task) {
    return drafts[task.id] ?? task.draft ?? (task.published && Object.keys(task.published.fields).every((key) => Object.hasOwn(task.values, key))
      ? task.published : original(task));
  }
  function change(task: Task, feedback: WritingFeedback) { setDrafts((before) => ({ ...before, [task.id]: feedback })); }
  function open(task: Task) {
    change(task, { ...draft(task), correct: false });
    setOpened((before) => before.includes(task.id) ? before : [...before, task.id]);
  }

  async function send(command: Record<string, unknown>, apply?: (result: { values: WritingValues; suggestions: Record<string, WritingSpan[]> }) => void) {
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...command, version: work.version, answerKey: work.answerKey }) });
      const result = await response.json();
      if (response.status === 422 && Array.isArray(result.missing)) {
        setMissing(result.missing);
        return false;
      }
      if (!response.ok) {
        setNotice(response.status === 409 ? "Работа обновилась в другой вкладке. Скопируйте несохранённый текст и перезагрузите страницу."
          : response.status === 422 ? "Заполните все строки ответа." : "Не удалось выполнить действие. Повторите попытку.");
        return false;
      }
      if (apply) apply(result);
      else {
        const latest = await fetch(endpoint, { cache: "no-store" });
        if (!latest.ok) throw new Error("refresh");
        setWork(await latest.json());
      }
      return true;
    } catch {
      setNotice("Не удалось обновить работу. Проверьте соединение и повторите попытку.");
      return false;
    } finally { setBusy(false); }
  }

  async function finish(action: "accept" | "return", allowMissing = false) {
    if (await send({ type: action, feedback: drafts, allowMissing })) {
      setDrafts({});
      setOpened([]);
      setMissing([]);
      setConfirm(undefined);
      setNotice(action === "accept" ? "Работа принята." : "Доработка отправлена ученику.");
    }
  }

  const actionable = work.tasks.some((task) => task.state !== "accepted") || Object.keys(drafts).length > 0;
  return <main className={styles.workspace}>
    <header>
      <nav className={styles.actions}>
        <Link href={`/class/${work.id}?tab=homework`}>{teacher && work.hasOtherReview ? "← Остальные упражнения урока" : "← К домашнему заданию"}</Link>
        {teacher && <Link href="/teacher/homework">На проверку</Link>}
      </nav>
      <h1>{teacher ? "Проверка письменной работы" : "Письменная работа"}</h1>
      <p className={styles.muted}>{[work.title, work.learner].filter(Boolean).join(" · ")}</p>
    </header>
    {work.tasks.map((task, index) => {
      const feedback = draft(task);
      const editing = teacher && opened.includes(task.id) && !feedback.correct;
      const color = colors[task.id] ?? "green";
      const fieldFilter = filter[task.id];
      const revision = revisions[task.id] ?? task.revision;
      const draftStatus = teacher && (drafts[task.id] || task.draft) ? (feedback.correct ? "Всё верно · черновик" : "Черновик проверки") : null;
      const currentStatus = draftStatus ?? (task.state && status[task.state]);
      return <section className={styles.card} key={task.id} id={`exercise-${task.id}`}>
        <div className={styles.heading}>
          <h2>{index + 1}. {task.title || "Письменное упражнение"}</h2>
          {currentStatus && <span className={styles.status}>{currentStatus}</span>}
        </div>
        <History task={task} />
        <fieldset disabled={busy} className={styles.controls}>
        {teacher && <div className={styles.actions}>
          <button type="button" disabled={busy} aria-pressed={feedback.correct} onClick={() => change(task, { ...feedback, correct: true })}>Всё верно</button>
          <button type="button" disabled={busy} aria-pressed={editing} onClick={() => open(task)}>Исправить</button>
        </div>}
        {task.state === "returned" && !teacher && <p className={styles.note}>
          Преподаватель просит переделать это упражнение. Можно изменить предыдущий ответ или написать новый.
        </p>}
        {task.legacyComment && <p className={styles.note}>{task.legacyComment}</p>}
        {!editing && task.published?.note && <p className={styles.note}>{task.published.note}</p>}
        {editing && <div className={styles.reviewBar}>
          <button className={styles.primary} type="button" disabled={busy || !Object.values(task.values).some((text) => text.trim())} onClick={() =>
            void send({ type: "ai", taskId: task.id }, ({ values, suggestions }) => {
              const fields = Object.fromEntries(Object.entries(feedback.fields).map(([key, field]) => {
                const marked = replaceWriting({ text: values[key], spans: suggestions[key] ?? [] }, field.text, color).spans.filter((span) => span.ai);
                return [key, { ...field, spans: [...field.spans.filter((span) => !span.ai), ...marked].slice(0, 400) }];
              }));
              change(task, { ...feedback, fields });
              setNotice(Object.values(suggestions).some((spans) => spans.length) ? "Пометки ИИ добавлены в черновик." : "ИИ не предложил языковых исправлений.");
            })}>Проверить с помощью ИИ</button>
          <label>Цвет вставок <select value={color} onChange={(event) => setColors({ ...colors, [task.id]: event.target.value as WritingColor })}>
            {writingColors.map((value) => <option key={value} value={value}>{labels[value]}</option>)}
          </select></label>
        </div>}
        {(editing || task.published) && <div className={styles.actions} role="group" aria-label="Фильтр пометок">
          <button type="button" aria-pressed={!fieldFilter} onClick={() => setFilter({ ...filter, [task.id]: undefined })}>Все пометки</button>
          {[...writingCategories, "comment" as const].filter((kind) => Object.values((editing ? feedback : task.published)?.fields ?? {}).some((field) => field.spans.some((span) => span.kind === kind))).map((kind) =>
            <button type="button" data-kind={kind} key={kind} aria-pressed={fieldFilter === kind} onClick={() => setFilter({ ...filter, [task.id]: kind })}>{labels[kind]}</button>)}
        </div>}
        {task.prompts.map(({ key, prompt }, fieldIndex) => {
          const published = task.published?.fields[key];
          const showPublished = published && (published.spans.length || published.text !== task.values[key]);
          return <div className={styles.row} key={key}>
            {prompt && <p className={styles.prompt}>{prompt}</p>}
            <div className={editing || showPublished ? styles.columns : undefined}>
              <div>
                <h3>{task.state === "submitted" ? `Попытка ${task.attempts.length + 1}` : "Ответ ученика"}</h3>
                <div className={styles.paper}><div className={styles.text}>{task.values[key] || "Ответ отсутствует"}</div></div>
              </div>
              {editing ? <div>
                <h3>Правки преподавателя</h3>
                <FieldEditor field={feedback.fields[key] ?? { text: task.values[key], spans: [] }} label={`Правки · строка ${fieldIndex + 1}`} color={color} filter={fieldFilter}
                  update={(field) => change(task, { ...feedback, fields: { ...feedback.fields, [key]: field } })} />
              </div> : showPublished ? <div>
                <h3>Пометки преподавателя</h3>
                <div className={styles.paper}><MarkedText field={published} filter={fieldFilter} /></div>
              </div> : null}
            </div>
          </div>;
        })}
        {editing && <div className={styles.noteForm}>
          <label htmlFor={`comment-${task.id}`}>Комментарий к упражнению
            <textarea id={`comment-${task.id}`} maxLength={1200} value={feedback.note ?? ""}
              onChange={(event) => change(task, { ...feedback, note: event.target.value })} />
          </label>
          <div className={styles.actions}><button type="button" disabled={busy} onClick={async () => {
            if (await send({ type: "save", taskId: task.id, feedback })) setNotice("Черновик проверки сохранён.");
          }}>Сохранить черновик проверки</button></div>
        </div>}
        {!teacher && task.state === "returned" && <>
          <div className={styles.actions}>
            <button type="button" onClick={() => setRevisions({ ...revisions, [task.id]: { ...task.values } })}>Редактировать ответ</button>
            <button type="button" onClick={() => setRevisions({ ...revisions, [task.id]: Object.fromEntries(task.prompts.map(({ key }) => [key, ""])) })}>Переписать ответ</button>
          </div>
          {revision && <div className={styles.revision}>
            <h3>Новая попытка</h3>
            {task.prompts.map(({ key, prompt }, position) => <label key={key}>{prompt || `Ответ ${position + 1}`}
              <textarea aria-label={`Новая попытка · строка ${position + 1}`} maxLength={maxWritingText} value={revision[key] ?? ""}
                onChange={(event) => setRevisions({ ...revisions, [task.id]: { ...revision, [key]: event.target.value } })} />
            </label>)}
            <div className={styles.actions}>
              <button type="button" disabled={busy} onClick={async () => {
                if (await send({ type: "revision", taskId: task.id, values: revision, submit: false })) setNotice("Черновик ответа сохранён.");
              }}>Сохранить черновик ответа</button>
              <button type="button" className={styles.primary} disabled={busy || !writingComplete(revision)} onClick={async () => {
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
          {missing.length > 0 && <button type="button" onClick={() => {
            const task = work.tasks.find(({ id }) => id === missing[0]);
            if (task) { open(task); setCommentTarget(task.id); }
            setConfirm(undefined);
            setMissing([]);
          }}>Добавить комментарий</button>}
          <button type="button" className={styles.primary} disabled={busy} onClick={() => void finish(confirm, missing.length > 0)}>
            {confirm === "accept" ? "Подтвердить принятие" : missing.length > 0 ? "Всё равно отправить" : "Подтвердить доработку"}
          </button>
          <button type="button" onClick={() => { setConfirm(undefined); setMissing([]); }}>Отмена</button>
        </div>
      </> : <div className={styles.actions}>
        <button type="button" className={styles.primary} onClick={() => setConfirm("accept")}>Принять работу</button>
        <button type="button" onClick={() => setConfirm("return")}>Отправить на доработку</button>
      </div>}
    </footer>}
    {notice && <div className={styles.toast} role="status"><span>{notice}</span><button type="button" onClick={() => setNotice("")}>Закрыть</button></div>}
  </main>;
}
