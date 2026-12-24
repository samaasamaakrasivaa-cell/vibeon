"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { TgAskInMsg } from "./TgAskInMsg";
import { Icon } from "./Icon";
import { useT } from "@/lib/i18n/client";
import { ChatMessageMeta } from "./chat/ChatMessageMeta";
import { editThreadMessage, loadThreadHistory, markThreadRead, sendMessage } from "@/lib/student/actions";
import { compareMessages, MESSAGE_LIMIT, mergeMessages, mergePersonal, type ChatPage, type PersonalMessage } from "@/lib/chat/messages";
import { ChatHistoryControls } from "./chat/ChatHistoryControls";
import { useChatHistory, useVisibleReads } from "./chat/useChatHistory";

export function Thread({ studentId, initial, me, tz, tgLinked }: {
  studentId: string; initial: ChatPage<PersonalMessage>; me: string; tz: string; tgLinked?: boolean | null;
}) {
  const { t, lang } = useT();
  const router = useRouter();
  const history = useChatHistory(initial, (before) => loadThreadHistory(studentId, before), mergePersonal);
  const { messages, setMessages } = history;
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<PersonalMessage | null>(null);
  const [editText, setEditText] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const menuBubble = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!menu) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuBubble.current?.contains(event.target)) setMenu(null);
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (menuBubble.current?.contains(document.activeElement)) menuBubble.current.focus({ preventScroll: true });
      setMenu(null);
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [menu]);
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set());
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const draft = useRef<{ text: string; id: string } | null>(null);
  const sending = useRef(false);
  const value = editing ? editText : text;
  const long = value.trim().length > MESSAGE_LIMIT;
  const cancelEdit = () => {
    setEditing(null); setEditText(""); setErr(false);
  };
  useVisibleReads(history.list, messages, (ids) => markThreadRead(studentId, ids), () => router.refresh());

  useEffect(() => {
    const events = new EventSource(`/api/chat/${encodeURIComponent(studentId)}/events`);
    events.onopen = () => router.refresh();
    events.addEventListener("chat", (event) => {
      const message = JSON.parse((event as MessageEvent).data) as PersonalMessage;
      setMessages((items) => {
        if (items.length && compareMessages(message, items[0]) < 0 && !items.some(({ id }) => id === message.id)) return items;
        return mergeMessages(items, [message], mergePersonal);
      });
      // Re-render the conversation preview and global unread counters.
      router.refresh();
    });
    events.addEventListener("chatRead", (event) => {
      const { ids, sender } = JSON.parse((event as MessageEvent).data) as { ids: string[]; sender?: string };
      const read = new Set(ids);
      if (sender === me) setReadIds((previous) => new Set([...previous, ...read]));
      else setMessages((items) => items.map((item) => read.has(item.id) ? { ...item, read: true } : item));
    });
    return () => events.close();
  }, [studentId, me, setMessages, router]);

  const submit = async () => {
    if (!value.trim() || long || sending.current) return;
    sending.current = true;
    setBusy(true);
    setErr(false);
    try {
      if (editing) {
        const result = await editThreadMessage(studentId, editing.id, editText);
        if (!result.ok) { setErr(true); return; }
        setMessages((items) => mergeMessages(items, [result.message], mergePersonal));
        cancelEdit();
        return;
      }
      if (draft.current?.text !== text) draft.current = { text, id: crypto.randomUUID() };
      const result = await sendMessage(studentId, text, draft.current.id);
      if (!result.ok) { setErr(true); return; }
      setMessages((items) => mergeMessages(items, [result.message], mergePersonal));
      draft.current = null;
      setText("");
    } catch {
      setErr(true);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const loc = lang === "ru" ? "ru-RU" : "en-GB";
  let lastDay = "";
  return (
    <div className="thread">
      <ChatHistoryControls before={history.before} loading={history.loading} loadError={history.loadError} loadOlder={history.loadOlder} />
      <div className="thread-list" ref={history.list} onScroll={history.onScroll}>
        {messages.length === 0 && <p className="hint text-center">{t("cls.chatEmpty")}</p>}
        {messages.map((m) => {
          const d = new Date(m.at);
          const day = d.toLocaleDateString(loc, { day: "numeric", month: "long", timeZone: tz });
          const sep = day !== lastDay ? <div className="thread-day">{(lastDay = day)}</div> : null;
          return (
            <div key={m.id} className="contents">
              {sep}
              <div className={`bubble ${m.by === me ? "me" : ""} ${m.deleted ? "del" : ""}`}
                ref={menu === m.id ? menuBubble : undefined}
                data-unread-id={!m.deleted && m.by !== me ? m.id : undefined}
                tabIndex={m.by === me && !m.deleted ? 0 : undefined}
                onClick={(event) => {
                  if (event.target instanceof Element && event.target.closest("button, a")) return;
                  if (!busy && !m.deleted && m.by === me) setMenu(menu === m.id ? null : m.id);
                }}
                onKeyDown={(event) => {
                  if (busy || m.deleted || m.by !== me || event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                  event.preventDefault();
                  setMenu(menu === m.id ? null : m.id);
                }}>
                {m.deleted ? <i>{t("cls.msgDeleted")}</i> : m.text}
                {!m.deleted && <TgAskInMsg text={m.text} mine={m.by === me} linked={tgLinked} />}
                <ChatMessageMeta message={m} mine={m.by === me} timeZone={tz} read={readIds.has(m.id)} />
                {menu === m.id && m.by === me && !m.deleted && (
                  <span className="bmenu" onClick={(event) => event.stopPropagation()}>
                    <button type="button" disabled={busy} title={t("cls.msgEdit")} aria-label={t("cls.msgEdit")}
                      onClick={() => { setEditing(m); setEditText(m.text); setErr(false); setMenu(null); input.current?.focus({ preventScroll: true }); }}>
                      <Icon name="pencil" size="sm" />
                    </button>
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {editing && (
        <div className="chat-ctx">
          <span className="grow truncate"><b>{t("cls.msgEditing")}</b> {editing.text}</span>
          <button type="button" className="iconbtn" disabled={busy} aria-label={t("common.cancel")} onClick={cancelEdit}><Icon name="close" size="sm" /></button>
        </div>
      )}
      <form className="thread-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <textarea ref={input} className="textarea" rows={2} value={value} readOnly={busy} onChange={(event) => editing ? setEditText(event.target.value) : setText(event.target.value)}
          placeholder={t("cls.message")} aria-label={t("cls.message")} aria-invalid={long || undefined}
          onKeyDown={(event) => {
            if (event.key === "Escape" && editing && !busy) {
              event.preventDefault(); cancelEdit(); return;
            }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} />
        <button className="btn primary" disabled={busy || !value.trim() || long}><Icon name={editing ? "check" : "send"} size="sm" />{t(editing ? "common.save" : "cls.send")}</button>
      </form>
      {long && <p className="small text-bad" role="alert">{t("msg.limit", { n: MESSAGE_LIMIT })}</p>}
      {err && <p className="small text-bad" role="alert">{t("msg.err")}</p>}
    </div>
  );
}
