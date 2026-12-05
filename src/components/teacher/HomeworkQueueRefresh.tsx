"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function HomeworkQueueRefresh() {
  const router = useRouter();
  useEffect(() => {
    const events = new EventSource("/api/homework/queue");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let connected = false;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), 250);
    };
    events.addEventListener("change", refresh);
    events.onopen = () => {
      if (connected) refresh();
      connected = true;
    };
    return () => { clearTimeout(timer); events.close(); };
  }, [router]);
  return null;
}
