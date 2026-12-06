"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ChatNotice, useChatNotice } from "@/components/chat/ChatNotice";
import type { TeacherChatNotice } from "@/lib/chat/teacher-notices";

export function TeacherChatNotifications({ timeZone }: { timeZone: string }) {
  const router = useRouter();
  const { notice, setNotice } = useChatNotice<TeacherChatNotice>();
  useEffect(() => {
    const events = new EventSource("/api/teacher/chat/events");
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), 150);
    };
    events.addEventListener("message", (event) => {
      const incoming = JSON.parse(event.data) as TeacherChatNotice;
      const active = document.querySelector<HTMLElement>("[data-chat-student]")?.dataset.chatStudent;
      if (document.visibilityState === "visible" && active !== incoming.studentId) setNotice(incoming);
      refresh();
    });
    events.addEventListener("change", refresh);
    events.onopen = refresh;
    return () => { clearTimeout(timer); events.close(); };
  }, [router, setNotice]);
  return <ChatNotice notice={notice} href={notice ? `/teacher/chat?s=${encodeURIComponent(notice.studentId)}` : undefined}
    onOpen={() => setNotice(null)} timeZone={timeZone} />;
}
