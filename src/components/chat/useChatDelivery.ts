"use client";

import { useEffect, useRef } from "react";
import type { PersonalMessage } from "@/lib/chat/messages";

export function useChatDelivery(
  messages: PersonalMessage[], viewer: string, acknowledge: (ids: string[]) => Promise<{ ok: boolean }>,
) {
  const callback = useRef(acknowledge);
  callback.current = acknowledge;
  const handled = useRef(new Set<string>());
  useEffect(() => {
    const ids = messages.filter((row) => row.by !== viewer && !row.deleted && !handled.current.has(row.id)).map((row) => row.id);
    for (let offset = 0; offset < ids.length; offset += 60) {
      const batch = ids.slice(offset, offset + 60);
      batch.forEach((id) => handled.current.add(id));
      const retryLater = () => batch.forEach((id) => handled.current.delete(id));
      void callback.current(batch).then((result) => { if (!result.ok) retryLater(); }, retryLater);
    }
  }, [messages, viewer]);
}
