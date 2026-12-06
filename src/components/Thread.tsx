"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { TgAskInMsg } from "./TgAskInMsg";
import { Icon } from "./Icon";
import { useT } from "@/lib/i18n/client";
import { ChatMessageMeta } from "./chat/ChatMessageMeta";
import { useChatDelivery } from "./chat/useChatDelivery";
import { confirmThreadDelivery, loadThreadHistory, markThreadRead, sendMessage } from "@/lib/student/actions";
import { compareMessages, latestMessagePosition, MESSAGE_LIMIT, mergeMessages, mergePersonal, type ChatPage, type MessagePosition, type PersonalMessage } from "@/lib/chat/messages";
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
  const [deliveredThrough, setDeliveredThrough] = useState<MessagePosition | null>(null);
  useChatDelivery(messages, me, (ids) => confirmThreadDelivery(studentId, ids));
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState(false);
  const draft = useRef<{ text: string; id: string } | null>(null);
  const sending = useRef(false);
  const long = text.trim().length > MESSAGE_LIMIT;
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
      const { ids } = JSON.parse((event as MessageEvent).data) as { ids: string[] };
      const read = new Set(ids);
      setMessages((items) => items.map((item) => read.has(item.id) ? { ...item, read: true } : item));
    });
    events.addEventListener("chatDelivered", (event) => {
      const { through } = JSON.parse((event as MessageEvent).data) as { through: MessagePosition };
      setDeliveredThrough((previous) => latestMessagePosition(previous, through));
    });
    return () => events.close();
  }, [studentId, setMessages, router]);

  const submit = async () => {
    if (!text.trim() || long || sending.current) return;
    sending.current = true;
    setBusy(true);
    setErr(false);
    try {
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
              <div className={`bubble ${m.by === me ? "me" : ""}`} data-unread-id={!m.deleted && !m.read && m.by !== me ? m.id : undefined}>
                {m.deleted ? <i>{t("cls.msgDeleted")}</i> : m.text}
                {!m.deleted && <TgAskInMsg text={m.text} mine={m.by === me} linked={tgLinked} />}
                {m.edited && !m.deleted && <span className="edited">{t("cls.msgEdited")}</span>}
                <ChatMessageMeta message={m} mine={m.by === me} timeZone={tz} through={deliveredThrough} />
              </div>
            </div>
          );
        })}
      </div>
      <form className="thread-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <textarea className="textarea" rows={2} value={text} readOnly={busy} onChange={(event) => setText(event.target.value)}
          placeholder={t("cls.message")} aria-label={t("cls.message")} aria-invalid={long || undefined}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} />
        <button className="btn primary" disabled={busy || !text.trim() || long}><Icon name="send" size="sm" />{t("cls.send")}</button>
      </form>
      {long && <p className="small text-bad" role="alert">{t("msg.limit", { n: MESSAGE_LIMIT })}</p>}
      {err && <p className="small text-bad" role="alert">{t("msg.err")}</p>}
    </div>
  );
}
