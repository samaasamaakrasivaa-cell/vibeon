"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { useT } from "@/lib/i18n/client";
import type { MessagePosition } from "@/lib/chat/messages";

type Notice = MessagePosition & { name: string };

export function useChatNotice<T extends Notice>() {
  const [notice, setNotice] = useState<T | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  return { notice, setNotice };
}

export function ChatNotice({ notice, href, onOpen, timeZone }: {
  notice: Notice | null; href?: string; onOpen?: () => void; timeZone: string;
}) {
  const { t, lang } = useT();
  const content = notice && <>
    <Icon name="msg" size="sm" />
    <span>{t("msg.newNotice", { name: notice.name })}</span>
    <time dateTime={notice.at}>{new Date(notice.at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", timeZone })}</time>
  </>;
  return <div className="chat-notice" role="status" aria-atomic="true">
    {notice && (href
      ? <Link href={href} onClick={onOpen} className="chat-notice-card">{content}</Link>
      : <button type="button" onClick={onOpen} className="chat-notice-card">{content}</button>)}
  </div>;
}
