"use client";

import { Icon } from "@/components/Icon";
import { useT } from "@/lib/i18n/client";
import { type PersonalMessage } from "@/lib/chat/messages";

export function ChatMessageMeta({ message, mine, timeZone, read }: { message: PersonalMessage; mine: boolean; timeZone: string; read?: boolean }) {
  const { t, lang } = useT();
  const isRead = message.seen || read;
  const label = t(isRead ? "msg.read" : "msg.sent");
  return (
    <>
      {message.edited && !message.deleted && <span className="class-chat-edited">{t("cls.msgEdited")}</span>}
      <span className="chat-message-meta">
        <time dateTime={message.at}>{new Date(message.at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", timeZone })}</time>
        {mine && !message.deleted && (
          <span className="chat-delivery" role="img" aria-label={label} title={label}>
            <Icon name="check" size="sm" />
            {isRead && <Icon name="check" size="sm" />}
          </span>
        )}
      </span>
    </>
  );
}
