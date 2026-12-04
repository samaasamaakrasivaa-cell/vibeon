"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import { loadSupportHistory, markSupportRead, replySupport, sendSupport } from "@/lib/admin/actions";
import { MESSAGE_LIMIT, type ChatPage, type SupportMessage } from "@/lib/chat/messages";
import { ChatHistoryControls } from "../chat/ChatHistoryControls";
import { useChatHistory, useVisibleReads } from "../chat/useChatHistory";
import { Icon } from "../Icon";

export function SupportChat({ initial, to, empty, timezone, correspondent }: {
  initial: ChatPage<SupportMessage>; to: string | null; empty: string; timezone: string; correspondent: string;
}) {
  const { t, lang } = useT();
  const router = useRouter();
  const history = useChatHistory(initial, (before) => loadSupportHistory(to, before));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const draft = useRef<{ id: string; text: string } | null>(null);
  const sending = useRef(false);
  const long = text.trim().length > MESSAGE_LIMIT;
  const mine = (message: SupportMessage) => message.fromAdmin === !!to;
  const date = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ru-RU", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: timezone,
  });
  useVisibleReads(history.list, history.messages, (ids) => markSupportRead(to, ids), () => router.refresh());
  useEffect(() => {
    const interval = setInterval(() => router.refresh(), 20_000);
    return () => clearInterval(interval);
  }, [router]);

  const send = async () => {
    if (!text.trim() || long || sending.current) return;
    sending.current = true;
    setBusy(true);
    setErr(false);
    try {
      if (draft.current?.text !== text) draft.current = { text, id: crypto.randomUUID() };
      const result = to ? await replySupport(to, text, draft.current.id) : await sendSupport(text, draft.current.id);
      if (!result.ok) { setErr(true); return; }
      draft.current = null;
      setText("");
      router.refresh();
    } catch {
      setErr(true);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="spchat">
      <ChatHistoryControls before={history.before} loading={history.loading} loadError={history.loadError} loadOlder={history.loadOlder} />
      <div className="spmsgs" ref={history.list} onScroll={history.onScroll}>
        {history.messages.length === 0 && <p className="hint m-0 text-center">{empty}</p>}
        {history.messages.map((message) => (
          <div key={message.id} className={`spmsg ${mine(message) ? "mine" : ""}`} data-unread-id={!mine(message) && !message.read ? message.id : undefined}>
            {!mine(message) && <span className="small font-semibold">{correspondent}</span>}
            <div className="spbubble">{message.text}</div>
            <span className="small muted">{date.format(new Date(message.at))}</span>
          </div>
        ))}
      </div>
      <form className="spinput" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea className="textarea" rows={3} value={text} readOnly={busy} placeholder={t("sp.ph")} aria-label={t("sp.ph")}
          aria-invalid={long || undefined} onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} />
        <button className="btn primary" disabled={busy || !text.trim() || long}><Icon name="send" size="sm" />{t("sp.send")}</button>
      </form>
      {long && <p className="small text-bad" role="alert">{t("msg.limit", { n: MESSAGE_LIMIT })}</p>}
      {err && <p className="alert mt-2" role="alert">{t("msg.err")}</p>}
    </div>
  );
}
