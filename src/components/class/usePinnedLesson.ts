"use client";

import { useCallback, useEffect, useRef } from "react";

const CHECK_INTERVAL_MS = 15_000;

/** Recheck the pinned lesson even if a one-off stream event was lost. */
export function usePinnedLesson(lessonId: string, templateId: string | null, enabled: boolean, refresh: () => void) {
  const current = useRef({ templateId, refresh });
  current.current = { templateId, refresh };
  const checkRef = useRef<() => void>(() => {});
  const check = useCallback(() => checkRef.current(), []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let request: AbortController | undefined;
    let running = false;
    let checkAgain = false;
    const reconcile = async () => {
      if (running) { checkAgain = true; return; }
      if (!active || document.hidden) return;
      running = true;
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 8_000);
      try {
        const response = await fetch(`/api/class/${lessonId}/template`, {
          cache: "no-store",
          signal: request.signal,
        });
        if (!response.ok) return;
        const { templateId: pinned } = await response.json();
        if (active && (pinned === null || typeof pinned === "string") &&
            pinned !== current.current.templateId) current.current.refresh();
      } catch {
        // The next connection, foreground event or interval will try again.
      } finally {
        clearTimeout(timeout);
        request = undefined;
        running = false;
        if (checkAgain) { checkAgain = false; void reconcile(); }
      }
    };
    const run = () => { void reconcile(); };
    checkRef.current = run;
    document.addEventListener("visibilitychange", run);
    window.addEventListener("focus", run);
    window.addEventListener("pageshow", run);
    window.addEventListener("online", run);
    const interval = setInterval(run, CHECK_INTERVAL_MS);
    return () => {
      active = false;
      request?.abort();
      checkRef.current = () => {};
      document.removeEventListener("visibilitychange", run);
      window.removeEventListener("focus", run);
      window.removeEventListener("pageshow", run);
      window.removeEventListener("online", run);
      clearInterval(interval);
    };
  }, [enabled, lessonId]);

  // A refresh may have started before the teacher pinned a third lesson.
  useEffect(check, [check, enabled, lessonId, templateId]);
  return check;
}
