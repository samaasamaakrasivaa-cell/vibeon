"use client";

import type { Report } from "./roomReport";
import type { LiveState } from "@/lib/live/access";
import { pinnedLessonDecision } from "@/lib/class/pinned-lesson";
import { useCallback, useEffect, useRef } from "react";

const CHECK_INTERVAL_MS = 5_000;
const MISMATCH_RETRY_MS = 1_000;
const MAX_MISMATCH_RETRIES = 5;

export type RoomState = {
  teacher: string;
  notes: { sid: string; text: string }[];
  navigation?: Pick<LiveState, "spotlight" | "classNavigation">;
};

/** Recheck the pinned lesson even if a one-off stream event was lost. */
export function usePinnedLesson(
  lessonId: string, templateId: string | null, pinnedAt: number, materialRevision: string, preview: boolean, enabled: boolean,
  refresh: (reason: "pin" | "material") => void, onCurrent: () => void,
  room: { status: (presence: string[], delivery?: import("@/lib/class/delivery").Receipt, invite?: string) => void; report: Report; revision: number; tag?: string; apply: (now: number, channel: string, state?: RoomState) => void },
) {
  const current = useRef({ lessonId, templateId, pinnedAt, materialRevision, refresh, onCurrent, room });
  current.current = { lessonId, templateId, pinnedAt, materialRevision, refresh, onCurrent, room };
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
      const requestedView = current.current;
      const revision = room.revision;
      const started = Date.now();
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 8_000);
      try {
        const packet = room.report.packet();
        const headers = new Headers();
        if (!preview) {
          const trace = room.report.trace();
          if (trace) headers.set("X-Room-Trace", trace);
          headers.set("X-Class-State", room.tag ?? "initial");
          if (packet.header) headers.set("X-Class-Diagnostics", packet.header);
        }
        const response = await fetch(`/api/class/${lessonId}/template${preview ? "?preview=student" : ""}`, {
          cache: "no-store",
          headers,
          signal: request.signal,
        });
        if (!response.ok) {
          room.report.mark("read-error", Date.now() - started, response.status);
          return;
        }
        packet.ack();
        const result = await response.json();
        if (active && !preview && current.current.lessonId === lessonId) {
          room.status(result.presence, result.delivery, result.invite);
        }
        const view = current.current;
        if (!active || view.lessonId !== lessonId) return;
        // A material/pin snapshot that arrived during this request could be
        // newer than the response. Recheck instead of refreshing from it.
        if (view.templateId !== requestedView.templateId || view.pinnedAt !== requestedView.pinnedAt ||
            view.materialRevision !== requestedView.materialRevision) {
          checkAgain = true;
          return;
        }
        const decision = pinnedLessonDecision(
          { templateId: view.templateId, pinnedAt: view.pinnedAt, materialRevision: view.materialRevision },
          result,
        );
        if (decision === "refresh") {
          const pin = result.templateId !== view.templateId || result.pinnedAt !== view.pinnedAt;
          view.refresh(pin ? "pin" : "material");
          // The page refresh may have started before this pin was saved.
          if (mismatches < MAX_MISMATCH_RETRIES) {
            mismatches += 1;
            clearTimeout(retryTimer);
            retryTimer = setTimeout(() => { void reconcile(); }, MISMATCH_RETRY_MS);
          }
        } else if (decision === "current") {
          mismatches = 0;
          room.report.mark("reconcile", Date.now() - started, response.status);
          view.onCurrent();
          // An event or POST committed while this read was in flight.
          // Never acknowledge its older snapshot, even if the text is equal.
          if (view.room === room && revision === room.revision && result.room && !preview) {
            const { now, channel, tag, state } = result.room;
            room.apply(now, channel, state);
            room.tag = tag;
          }
        }
      } catch {
        if (active) room.report.mark("read-error", Date.now() - started);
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
  }, [enabled, lessonId, preview, room]);

  // A refresh may have started before the teacher pinned another lesson.
  useEffect(check, [check, enabled, lessonId, templateId, pinnedAt, materialRevision]);
  return check;
}
