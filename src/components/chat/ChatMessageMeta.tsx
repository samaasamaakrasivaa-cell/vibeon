"use client";

import { Icon } from "@/components/Icon";
import { useT } from "@/lib/i18n/client";
import { compareMessages, type MessagePosition, type PersonalMessage } from "@/lib/chat/messages";

export function ChatMessageMeta({ message, mine, timeZone, through }: { message: PersonalMessage; mine: boolean; timeZone: string; through?: MessagePosition | null }) {
  const { t, lang } = useT();
  const delivered = message.delivered || message.read || (through && compareMessages(message, through) <= 0);
  const label = t(delivered ? "msg.delivered" : "msg.sent");
  return (
    <span className="chat-message-meta">
      <time dateTime={message.at}>{new Date(message.at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", timeZone })}</time>
      {mine && !message.deleted && (
        <span className="chat-delivery" role="img" aria-label={label} title={label}>
          <Icon name="check" size="sm" />
          {delivered && <Icon name="check" size="sm" />}
        </span>
      )}
    </span>
  );
}
