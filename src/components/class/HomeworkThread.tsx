"use client";

import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ArrowAcceptances } from "@/lib/homework-arrow";
import type { DiscussionMessage, DiscussionRole, DiscussionSummary } from "@/lib/homework-discussion";
import { useT } from "@/lib/i18n/client";
import { Icon } from "../Icon";

export const HomeworkDiscussionContext = createContext<{
  lessonId: string;
  role: DiscussionRole;
  summaries: DiscussionSummary;
  acceptedRows?: Record<string, ArrowAcceptances>;
  approved?: string[];
} | null>(null);

type View = { messages: DiscussionMessage[]; unread: number };

type ThreadProps = {
  taskId: string; row: string; answered?: boolean; legacy?: string; label?: string; openRequest?: number; hideTrigger?: boolean;
  flag?: { control: React.ReactNode; marked: boolean; failed: boolean } | null;
  index?: number;
  attempts?: { dots: boolean[]; history: React.ReactNode };
};

export function HomeworkThread(props: ThreadProps) {
  const discussion = useContext(HomeworkDiscussionContext);
  return discussion ? <Thread key={`${discussion.lessonId}:${props.taskId}:${props.row}:${discussion.role}`} {...props} discussion={discussion} /> : null;
}

function Thread({ discussion, taskId, row, answered, legacy, label, openRequest = 0, attempts, hideTrigger, flag, index }: ThreadProps & {
  discussion: NonNullable<React.ContextType<typeof HomeworkDiscussionContext>>;
}) {
  const { t, lang } = useT();
  const pane = useId();
  const summary = discussion.summaries[taskId]?.[row];
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const [seen, setSeen] = useState(0);
  const requestId = useRef<{ text: string; id: string } | undefined>(undefined);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const popover = useRef<HTMLDivElement>(null);
  const teacher = discussion.role === "teacher";
  const count = Math.max(view?.messages.length ?? 0, summary?.count ?? 0, legacy ? 1 : 0);
  const unread = (summary?.count ?? 0) <= seen ? 0 : summary?.unread ?? 0;
  const endpoint = `/api/homework/${discussion.lessonId}/discussion`;
  const target = new URLSearchParams({ taskId, row }).toString();
  const canComment = teacher ? !!flag || answered || !!count || openRequest > 0 : count > 0;
  const visible = canComment || (attempts && (teacher || answered || attempts.dots.length > 0));
  const compact = !!attempts;

  useEffect(() => {
    if (openRequest > 0) setOpen(true);
    else if (hideTrigger) setOpen(false);
  }, [openRequest, hideTrigger]);

  useEffect(() => {
    if (!open || !canComment) return;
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
  }, [open, canComment, endpoint, target, taskId, row, summary?.count]);

  const loaded = !!view;
  useEffect(() => { if (open && loaded) inputRef.current?.focus(); }, [open, loaded, openRequest]);

  useEffect(() => {
    if (!compact || !open || !trigger || !popover.current) return;
    const panel = popover.current;
    const place = () => placeGapThread(panel, trigger);
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [compact, open, trigger]);

  async function send() {
    const text = draft.trim();
    if (!text || sending) return;
    if (!requestId.current || requestId.current.text !== text) requestId.current = { text, id: crypto.randomUUID() };
    setSending(true);
    setError(false);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "send", taskId, row, ...requestId.current }) });
      if (!response.ok) throw new Error();
      const latest: View = await response.json();
      setView(latest);
      setDraft("");
      requestId.current = undefined;
    } catch { setError(true); }
    finally { setSending(false); }
  }

  if (!visible || (hideTrigger && !open)) return null;
  const title = canComment ? label ?? "Комментарий" : t("tk.tries");
  const short = compact || hideTrigger;
  const conversation = open && <>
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
      {view && (teacher || view.messages.length > 0) && <form className={short ? "flex items-end gap-2" : "grid gap-2"} onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <label className="sr-only" htmlFor={`${pane}-draft`}>Сообщение к ответу</label>
        <textarea className={`textarea${short ? " hw-short-comment" : ""}`} id={`${pane}-draft`} ref={inputRef} value={draft} rows={short ? 1 : 3}
          placeholder={teacher ? "Написать комментарий…" : "Написать ответ…"}
          readOnly={sending} onChange={(event) => setDraft(event.target.value)} />
        <button className={short ? "iconbtn hw-gap-comment has-messages" : "btn primary sm w-fit"} aria-label="Отправить" title="Отправить" type="submit" disabled={!draft.trim() || sending}>
          <Icon name="send" size="sm" />{!short && "Отправить"}
        </button>
      </form>}
      {!view && !error && <span className="small muted" role="status">Открываем переписку…</span>}
  </>;

  if (attempts) return <span className={flag ? "tk-tries tk-gap-menu" : "tk-tries"}>
    <button ref={setTrigger} className={`tk-tries-dots${count ? " noted" : ""}${unread ? " unread-note" : ""}`}
      data-difficulty={flag ? index : undefined} data-marked={flag?.marked} aria-invalid={flag?.failed}
      type="button" title={title} aria-label={flag?.marked ? title + (lang === "en" ? " · Difficulty marked" : " · Отмечено затруднение") : title} aria-expanded={open} aria-controls={pane} popoverTarget={pane}>
      {[0, 1, 2].map((index) => <i key={index} aria-hidden="true"
        className={index >= attempts.dots.length ? undefined : attempts.dots[index] ? "ok" : "bad"} />)}
      {flag?.marked && <span aria-hidden="true" className="tk-flag-badge">⚑</span>}
    </button>
    {trigger && createPortal(<div ref={popover} id={pane} className="hw-discussion-panel hw-gap-popover" popover="auto"
      role="dialog" aria-label={title} onBeforeToggle={(event) => {
        if (event.newState === "open") placeGapThread(event.currentTarget, trigger);
      }} onToggle={(event) => setOpen(event.newState === "open")}>
      <header className="hw-gap-popover-header">
        <b>{title}</b>
        <button type="button" className="iconbtn" aria-label={t("common.close")} popoverTarget={pane} popoverTargetAction="hide">
          <Icon name="close" size="sm" />
        </button>
      </header>
      {open && attempts.history}
      {open && flag?.control}
      {flag && canComment && <button className="tk-comment-toggle" type="button" onClick={() => inputRef.current?.focus()}>
        {lang === "en" ? "Add comment" : "Добавить комментарий"}
      </button>}
      {canComment && conversation}
    </div>, trigger.ownerDocument.body)}
  </span>;

  const inline = view?.messages.findLast(({ author }) => author === "teacher") ?? summary?.feedback;
  const inlineCorrection = view?.messages.findLast((message) => message.author === "teacher" && !!message.correction)?.correction ?? summary?.correction;
  return <div className="hw-thread mt-2 min-w-0">
    {!open && (inline || legacy) && <div className="hw-inline-feedback">
      <b className="small">{inlineCorrection ? "Исправление преподавателя" : "Комментарий преподавателя"}</b>
      {inlineCorrection && <p className="whitespace-pre-wrap">{inlineCorrection}</p>}
      <p className="whitespace-pre-wrap">{inline?.text ?? legacy}</p>
    </div>}
    {!hideTrigger && <button className={`btn sm ${teacher ? "tinted" : unread ? "hw-discussion-new" : "secondary"}`} type="button"
      aria-expanded={open} aria-controls={open ? pane : undefined} onClick={() => setOpen(!open)}>
      <Icon name="msg" size="sm" />{title}
      {count > 0 && <span className="hw-discussion-count" aria-label={`Сообщений ${count}`}>{count}</span>}
      {unread > 0 && <span className="dot" aria-label="Есть новые сообщения" />}
    </button>}
    {open && <div id={pane} className="hw-discussion-panel">
      {hideTrigger && <header className="hw-gap-popover-header"><b>{title}</b><button type="button" className="iconbtn" aria-label={t("common.close")} onClick={() => setOpen(false)}><Icon name="close" size="sm" /></button></header>}
      {conversation}
    </div>}
  </div>;
}

function placeGapThread(panel: HTMLElement, trigger: HTMLButtonElement) {
  const edge = 8;
  const rect = trigger.getBoundingClientRect();
  const width = Math.min(360, window.innerWidth - 2 * edge);
  const above = Math.max(0, Math.min(rect.top, window.innerHeight) - edge);
  const below = Math.max(0, window.innerHeight - Math.max(0, rect.bottom) - edge);
  const useAbove = below < 250 && above > below;
  panel.style.width = `${width}px`;
  panel.style.left = `${Math.max(edge, Math.min(rect.left, window.innerWidth - width - edge))}px`;
  panel.style.top = useAbove ? "auto" : `${Math.max(edge, rect.bottom + edge)}px`;
  panel.style.bottom = useAbove ? `${Math.max(edge, window.innerHeight - rect.top + edge)}px` : "auto";
  panel.style.maxHeight = `${Math.max(0, (useAbove ? above : below) - edge)}px`;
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
    <Icon name="msg" />Преподаватель оставил комментарий. Посмотри переписку к ответу.
    <button type="button" className="iconbtn" aria-label="Закрыть" onClick={() => setVisible(false)}><Icon name="close" /></button>
  </div> : null;
}
