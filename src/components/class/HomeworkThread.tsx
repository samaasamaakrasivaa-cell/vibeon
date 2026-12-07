"use client";

import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import type { ArrowAcceptances } from "@/lib/homework-arrow";
import type { DiscussionMessage, DiscussionRole, DiscussionSummary } from "@/lib/homework-discussion";
import { Icon } from "../Icon";

export const HomeworkDiscussionContext = createContext<{
  lessonId: string;
  role: DiscussionRole;
  summaries: DiscussionSummary;
  acceptedRows?: Record<string, ArrowAcceptances>;
  approved?: string[];
} | null>(null);

type View = { messages: DiscussionMessage[]; unread: number };

export function HomeworkThread({ taskId, row, answered, legacy, label, correctionLabel, openRequest = 0 }: {
  taskId: string; row: string; answered?: boolean; legacy?: string; label?: string; correctionLabel?: boolean; openRequest?: number;
}) {
  const discussion = useContext(HomeworkDiscussionContext);
  const scope = discussion ? `${discussion.lessonId}:${taskId}:${row}:${discussion.role}` : "outside";
  return discussion ? <Thread key={scope} {...{ taskId, row, answered, legacy, label, correctionLabel, openRequest }} discussion={discussion} /> : null;
}

function Thread({ discussion, taskId, row, answered, legacy, label, correctionLabel, openRequest }: {
  discussion: NonNullable<React.ContextType<typeof HomeworkDiscussionContext>>;
  taskId: string; row: string; answered?: boolean; legacy?: string; label?: string; correctionLabel?: boolean; openRequest: number;
}) {
  const pane = useId();
  const summary = discussion.summaries[taskId]?.[row];
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>();
  const [draft, setDraft] = useState("");
  const [replacement, setReplacement] = useState("");
  const [correcting, setCorrecting] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const [seen, setSeen] = useState(0);
  const requestId = useRef<{ text: string; id: string; correction?: string } | undefined>(undefined);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const teacher = discussion.role === "teacher";
  const count = Math.max(view?.messages.length ?? 0, summary?.count ?? 0, legacy ? 1 : 0);
  const unread = (summary?.count ?? 0) <= seen ? 0 : summary?.unread ?? 0;
  const endpoint = `/api/homework/${discussion.lessonId}/discussion`;
  const target = new URLSearchParams({ taskId, row }).toString();
  const visible = teacher ? answered || !!count || openRequest > 0 : count > 0;

  useEffect(() => {
    if (openRequest > 0) { setOpen(true); setCorrecting(!!correctionLabel); }
  }, [openRequest, correctionLabel]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch(`${endpoint}?${target}`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const latest: View = await response.json();
        if (!active) return;
        setView((previous) => !previous || latest.messages.length >= previous.messages.length ? latest : previous);
        setError(false);
        if (!latest.unread) return;
        const id = latest.messages.at(-1)?.id;
        const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "read", taskId, row, id }), signal: controller.signal });
        if (result.ok && active) setSeen(latest.messages.length);
      } catch {
        if (active) setError(true);
      }
    }
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 6000);
    return () => { active = false; controller.abort(); window.clearInterval(interval); };
  }, [open, endpoint, target, taskId, row, summary?.count]);

  const loaded = !!view;
  useEffect(() => { if (open && loaded) inputRef.current?.focus(); }, [open, loaded, openRequest]);

  async function send() {
    const text = draft.trim();
    const correction = correcting ? replacement.trim() || undefined : undefined;
    if ((!text && !correction) || sending) return;
    if (!requestId.current || requestId.current.text !== text || requestId.current.correction !== correction)
      requestId.current = { text, correction, id: crypto.randomUUID() };
    setSending(true);
    setError(false);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "send", taskId, row, ...requestId.current }) });
      if (!response.ok) throw new Error();
      const latest: View = await response.json();
      setView(latest);
      setDraft("");
      setReplacement("");
      setCorrecting(false);
      requestId.current = undefined;
    } catch { setError(true); }
    finally { setSending(false); }
  }

  if (!visible) return null;
  const inline = view?.messages.findLast(({ author }) => author === "teacher") ?? summary?.feedback;
  const inlineCorrection = view?.messages.findLast((message) => message.author === "teacher" && !!message.correction)?.correction ?? summary?.correction;
  return <div className="hw-thread mt-2 min-w-0">
    {!open && (inline || legacy) && <div className="hw-inline-feedback">
      <b className="small">{inlineCorrection ? "Исправление преподавателя" : "Комментарий преподавателя"}</b>
      {inlineCorrection && <p className="whitespace-pre-wrap">{inlineCorrection}</p>}
      <p className="whitespace-pre-wrap">{inline?.text ?? legacy}</p>
    </div>}
    <button className={`btn sm ${teacher ? "tinted" : unread ? "hw-discussion-new" : "secondary"}`} type="button"
      aria-expanded={open} aria-controls={open ? pane : undefined} onClick={() => setOpen(!open)}>
      <Icon name="msg" size="sm" />{label ?? (count > 0 ? "Переписка" : "Комментарий")}
      {count > 0 && <span className="hw-discussion-count" aria-label={`Сообщений ${count}`}>{count}</span>}
      {unread > 0 && <span className="dot" aria-label="Есть новые сообщения" />}
    </button>
    {open && <div id={pane} className="hw-discussion-panel">
      {!!view?.messages.length && <ol className="hw-discussion-list" aria-label="Переписка по ответу">
        {view.messages.map(({ id, author, text, correction, at }) => <li key={id} data-mine={author === discussion.role}>
          <div className="small font-semibold">
            {author === discussion.role ? "Вы" : author === "teacher" ? "Преподаватель" : "Ученик"}
            {at && <time className="ml-2 muted" dateTime={at}>{new Date(at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</time>}
          </div>
          {correction && <div className="whitespace-pre-wrap font-semibold">{correction}</div>}
          <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</div>
        </li>)}
      </ol>}
      {error && <p className="alert" role="alert">Переписка не обновилась. Черновик можно отправить ещё раз.</p>}
      {view && (teacher || view.messages.length > 0) && <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        {correcting && <label className="small font-semibold">Вариант исправления
          <textarea className="textarea mt-1" rows={2} value={replacement} readOnly={sending}
            onChange={(event) => setReplacement(event.target.value)} />
        </label>}
        <label className={correcting ? "small font-semibold" : "sr-only"} htmlFor={`${pane}-draft`}>{correcting ? "Комментарий" : "Сообщение к ответу"}</label>
        <textarea className="textarea" id={`${pane}-draft`} ref={inputRef} value={draft} rows={3}
          placeholder={teacher ? "Написать комментарий…" : "Написать ответ…"}
          readOnly={sending} onChange={(event) => setDraft(event.target.value)} />
        <button className="btn primary sm w-fit" type="submit" disabled={(!draft.trim() && !(correcting && replacement.trim())) || sending}><Icon name="send" size="sm" />Отправить</button>
      </form>}
      {!view && !error && <span className="small muted" role="status">Открываем переписку…</span>}
    </div>}
  </div>;
}

export function HomeworkCommentToast({ lessonId, latest }: { lessonId: string; latest?: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!latest) return;
    const key = `homework-comment-notice:${lessonId}`;
    try {
      if (sessionStorage.getItem(key) === latest) return;
      sessionStorage.setItem(key, latest);
    } catch { /* уведомление всё равно доступно */ }
    setVisible(true);
    const timer = window.setTimeout(() => setVisible(false), 6_000);
    return () => { window.clearTimeout(timer); setVisible(false); };
  }, [lessonId, latest]);
  return visible ? <div className="hw-comment-toast" role="status">
    <Icon name="msg" />Преподаватель оставил комментарий. Посмотри переписку под ответом.
    <button type="button" className="iconbtn" aria-label="Закрыть" onClick={() => setVisible(false)}><Icon name="close" /></button>
  </div> : null;
}
