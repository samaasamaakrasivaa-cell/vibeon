"use client";

import { useLayoutEffect, useRef } from "react";

type Position = { top: number; task?: string; paragraph?: number; fraction?: number };
type SavedReading = { rubric: string; position: Position };
const taskSelector = "main.cls-main [id^='task-']";
const paragraphSelector = ".tk-rich .tk-line, .tk-rich p, .tk-marktext p";

export function readSavedReading(key: string | null): SavedReading | undefined {
  if (!key) return;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (typeof saved?.rubric === "string" && Number.isFinite(saved.position?.top)) return saved;
  } catch { /* session storage may be unavailable */ }
}

function readingTop() {
  const first = document.querySelector(taskSelector);
  return first ? parseFloat(getComputedStyle(first).scrollMarginTop) || 12 : 12;
}

function readPosition(): Position {
  const position: Position = { top: window.scrollY };
  const top = readingTop();
  const task = Array.from(document.querySelectorAll<HTMLElement>(taskSelector)).find((element) => {
    const box = element.getBoundingClientRect();
    return box.bottom > top && box.top < window.innerHeight;
  });
  if (!task || !position.top) return position;

  const box = task.getBoundingClientRect();
  if (box.top > top + 60) return position;
  const paragraphs = Array.from(task.querySelectorAll<HTMLElement>(paragraphSelector));
  const index = paragraphs.findIndex((element) => element.getBoundingClientRect().bottom > top);
  const paragraph = paragraphs[index]?.getBoundingClientRect();
  if (paragraph && paragraph.top <= top && paragraph.height) {
    return { ...position, task: task.id, paragraph: index, fraction: (top - paragraph.top) / paragraph.height };
  }
  return { ...position, task: task.id, fraction: box.height ? (top - box.top) / box.height : 0 };
}

function restorePosition(position?: Position) {
  let top = position?.top ?? 0;
  if (position?.task) {
    const task = document.getElementById(position.task);
    const anchor = (position.paragraph === undefined ? task : task?.querySelectorAll(paragraphSelector)[position.paragraph])
      ?.getBoundingClientRect();
    if (anchor) top = window.scrollY + anchor.top + (position.fraction ?? 0) * anchor.height - readingTop();
  }
  window.scrollTo({ top, behavior: "instant" });
}

function viewport() {
  return `${window.innerWidth}:${window.innerHeight}`;
}

export function useReadingPosition({
  location, storageKey, rubric, reading, waiting, target, clearTarget,
}: {
  location: string;
  storageKey: string | null;
  rubric: string | null;
  reading: boolean;
  waiting: boolean;
  target: { taskId?: string } | null;
  clearTarget: () => void;
}) {
  const memory = useRef(new Map<string, Position>());
  const current = useRef("");
  const size = useRef("");
  const restored = useRef<string | null>(null);
  const frame = useRef(0);

  // The committed navigation wins over the previous section's saved position.
  useLayoutEffect(() => {
    if (waiting) return;
    if (target || current.current !== location) {
      cancelAnimationFrame(frame.current);
      size.current = viewport();
    }
    const previous = current.current;
    current.current = location;
    if (target) {
      if (target.taskId) document.getElementById(`task-${target.taskId}`)?.scrollIntoView({ behavior: "instant", block: "start" });
      else restorePosition();
      clearTarget();
    } else if (previous !== location) {
      const session = reading && restored.current !== storageKey ? readSavedReading(storageKey) : undefined;
      if (reading) restored.current = storageKey;
      const position = memory.current.get(location) ?? (session?.rubric === rubric ? session?.position : undefined);
      if (position || previous) restorePosition(position);
    }
    if (previous !== location || target) memory.current.set(location, readPosition());
  }, [clearTarget, location, reading, rubric, storageKey, target, waiting]);

  useLayoutEffect(() => {
    if (waiting) return;
    const remember = () => {
      if (current.current === location && size.current === viewport()) memory.current.set(location, readPosition());
    };
    const persist = () => {
      if (!storageKey || !reading || !rubric) return;
      const position = memory.current.get(location);
      if (!position) return;
      try { sessionStorage.setItem(storageKey, JSON.stringify({ rubric, position })); } catch { /* keep in-memory position */ }
    };
    const onScroll = () => {
      if (size.current !== viewport()) return;
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(remember);
    };
    const resize = () => {
      if (!reading || size.current === viewport()) {
        size.current = viewport();
        return;
      }
      cancelAnimationFrame(frame.current);
      const position = memory.current.get(location);
      frame.current = requestAnimationFrame(() => {
        size.current = viewport();
        if (position?.task && !document.activeElement?.matches("textarea, input, [contenteditable=true]")) restorePosition(position);
        remember();
      });
    };
    const pageHide = () => { remember(); persist(); };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", resize);
    window.addEventListener("pagehide", pageHide);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pagehide", pageHide);
      cancelAnimationFrame(frame.current);
      persist();
    };
  }, [location, reading, rubric, storageKey, waiting]);
}
