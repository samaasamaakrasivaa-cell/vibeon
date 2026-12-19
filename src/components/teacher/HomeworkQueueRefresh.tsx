"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function HomeworkQueueRefresh() {
  const router = useRouter();
  useEffect(() => {
    const events = new EventSource("/api/homework/queue");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), 250);
    };
    events.addEventListener("change", refresh);
    events.onopen = refresh;
    const onVisible = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); clearTimeout(timer); events.close(); };
  }, [router]);
  return null;
}
