"use client";

import { pinnedLessonDecision } from "@/lib/class/pinned-lesson";
import { useCallback, useEffect, useRef } from "react";

const CHECK_INTERVAL_MS = 15_000;
const MISMATCH_RETRY_MS = 1_000;
const MAX_MISMATCH_RETRIES = 5;

/** Recheck the pinned lesson even if a one-off stream event was lost. */
export function usePinnedLesson(
  lessonId: string, templateId: string | null, pinnedAt: number, enabled: boolean,
  refresh: () => void, onCurrent: () => void,
) {
  const current = useRef({ lessonId, templateId, pinnedAt, refresh, onCurrent });
  current.current = { lessonId, templateId, pinnedAt, refresh, onCurrent };
  const checkRef = useRef<() => void>(() => {});
  const check = useCallback(() => checkRef.current(), []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let request: AbortController | undefined;
    let running = false;
    let checkAgain = false;
    let mismatches = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const reconcile = async () => {
      if (!active) return;
      if (document.hidden) return;
      if (running) { checkAgain = true; return; }
      running = true;
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 8_000);
      try {
        const response = await fetch(`/api/class/${lessonId}/template`, {
          cache: "no-store",
          signal: request.signal,
        });
        if (!response.ok) return;
        const result = await response.json();
        const view = current.current;
        if (!active || view.lessonId !== lessonId) return;
        const decision = pinnedLessonDecision(
          { templateId: view.templateId, pinnedAt: view.pinnedAt },
          result,
        );
        if (decision === "refresh") {
          view.refresh();
          // The page refresh may have started before this pin was saved.
          if (mismatches < MAX_MISMATCH_RETRIES) {
            mismatches += 1;
            clearTimeout(retryTimer);
            retryTimer = setTimeout(() => { void reconcile(); }, MISMATCH_RETRY_MS);
          }
        } else if (decision === "current") {
          mismatches = 0;
          view.onCurrent();
        }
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
      clearTimeout(retryTimer);
      checkRef.current = () => {};
      document.removeEventListener("visibilitychange", run);
      window.removeEventListener("focus", run);
      window.removeEventListener("pageshow", run);
      window.removeEventListener("online", run);
      clearInterval(interval);
    };
  }, [enabled, lessonId]);

  // A refresh may have started before the teacher pinned another lesson.
  useEffect(check, [check, enabled, lessonId, templateId, pinnedAt]);
  return check;
}
