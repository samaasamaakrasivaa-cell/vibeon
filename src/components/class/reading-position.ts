"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

type Position = { top: number; task?: string; index?: number; paragraph?: number; fraction?: number };
type SavedReading = { rubric: string | null; position: Position };
const taskSelector = "main.cls-main [id^='task-']";
const paragraphSelector = ".tk-rich .tk-line, .tk-rich p, .tk-marktext p";

export function readSavedReading(key: string | null): SavedReading | undefined {
  if (!key) return;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (saved && (typeof saved.rubric === "string" || saved.rubric === null) && Number.isFinite(saved.position?.top)) return saved;
  } catch { /* session storage may be unavailable */ }
}

function readingTop() {
  const header = document.querySelector<HTMLElement>(".cls-top")?.parentElement;
  const headerHeight = header && getComputedStyle(header).position === "sticky" ? header.offsetHeight : 0;
  const notes = document.querySelector<HTMLElement>("[data-classroom-sticky-notes]");
  const notesHeight = notes && matchMedia("(max-width: 820px)").matches &&
    getComputedStyle(notes).position === "sticky" ? notes.offsetHeight + 4 : 0;
  return headerHeight + notesHeight + 12;
}

function scrollRegion(ref?: RefObject<HTMLElement | null>) {
  const region = ref?.current;
  return region && getComputedStyle(region).overflowY === "auto" ? region : undefined;
}

function viewportTop(region?: HTMLElement) {
  return region ? region.getBoundingClientRect().top + 12 : readingTop();
}

function readPosition(region?: HTMLElement): Position {
  const position: Position = { top: region?.scrollTop ?? window.scrollY };
  const top = viewportTop(region) + 16;
  const bottom = region?.getBoundingClientRect().bottom ?? window.innerHeight;
  const tasks = Array.from(document.querySelectorAll<HTMLElement>(taskSelector));
  const task = tasks.find((element) => {
    const box = element.getBoundingClientRect();
    return box.bottom > top && box.top < bottom;
  });
  if (!task || !position.top) return position;

  const box = task.getBoundingClientRect();
  if (box.top > top + 60) return position;
  position.index = tasks.indexOf(task);
  const paragraphs = Array.from(task.querySelectorAll<HTMLElement>(paragraphSelector));
  const index = paragraphs.findIndex((element) => element.getBoundingClientRect().bottom > top);
  const paragraph = paragraphs[index]?.getBoundingClientRect();
  if (paragraph && paragraph.top <= top && paragraph.height) {
    return { ...position, task: task.id, paragraph: index, fraction: (top - paragraph.top) / paragraph.height };
  }
  return { ...position, task: task.id, fraction: box.height ? (top - box.top) / box.height : 0 };
}

function restorePosition(region: HTMLElement | undefined, position?: Position) {
  if (region && window.scrollY) window.scrollTo({ top: 0, behavior: "instant" });
  let top = position?.top ?? 0;
  if (position?.task) {
    let task = document.getElementById(position.task);
    if (!task && position.index !== undefined) {
      const tasks = document.querySelectorAll<HTMLElement>(taskSelector);
      task = tasks[Math.min(position.index, tasks.length - 1)] ?? null;
    }
    const anchor = (position.paragraph === undefined ? task : task?.querySelectorAll(paragraphSelector)[position.paragraph] ?? task)
      ?.getBoundingClientRect();
    if (anchor) top = (region?.scrollTop ?? window.scrollY) + anchor.top +
      (position.fraction ?? 0) * anchor.height - viewportTop(region) - 16;
  }
  (region ?? window).scrollTo({ top, behavior: "instant" });
}

function restoreAfterImages(taskId: string, move: () => void, complete: () => void) {
  const task = document.getElementById(taskId);
  if (!task) return;
  const images = Array.from(document.querySelectorAll<HTMLImageElement>("main.cls-main img")).filter((image) =>
    !image.complete && (task.contains(image) || !!(image.compareDocumentPosition(task) & Node.DOCUMENT_POSITION_FOLLOWING)),
  );
  if (!images.length) return;

  const inputEvents = ["wheel", "pointerdown", "touchstart", "keydown"];
  let frame = 0;
  let timeout: ReturnType<typeof setTimeout>;
  const cancel = () => {
    clearTimeout(timeout);
    cancelAnimationFrame(frame);
    for (const image of images) {
      image.removeEventListener("load", loaded);
      image.removeEventListener("error", loaded);
    }
    for (const event of inputEvents) window.removeEventListener(event, onInput, true);
  };
  const finish = (restore: boolean) => {
    cancel();
    if (restore) move();
    complete();
  };
  const onInput = () => finish(false);
  const loaded = () => {
    if (images.every((image) => image.complete)) frame = requestAnimationFrame(() => finish(true));
  };
  for (const image of images) {
    image.addEventListener("load", loaded);
    image.addEventListener("error", loaded);
  }
  for (const event of inputEvents) window.addEventListener(event, onInput, { capture: true, passive: true });
  timeout = setTimeout(onInput, 5000);
  return cancel;
}

function viewport() {
  return `${window.innerWidth}:${window.innerHeight}`;
}

export function useReadingPosition({
  location, storageKey, rubric, resume, revision, waiting, target, clearTarget, regionRef, removedSection,
}: {
  location: string;
  removedSection: boolean;
  storageKey: string | null;
  rubric: string | null;
  resume: boolean;
  revision: string;
  waiting: boolean;
  target: { taskId?: string } | null;
  clearTarget: () => void;
  regionRef?: RefObject<HTMLElement | null>;
}) {
  const memory = useRef(new Map<string, Position>());
  const current = useRef("");
  const size = useRef("");
  const material = useRef(revision);
  const restoreField = useRef<(() => void) | undefined>(undefined);
  const frame = useRef(0);
  const resizeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const imageRestore = useRef<undefined | (() => void)>(undefined);

  // A builder revision may remount a card. Recover the caret only for
  // an unchanged field in the same card, never transfer answer text.
  useLayoutEffect(() => {
    if (waiting) return;
    const fieldSelector = 'input[type="text"], input:not([type]), textarea';
    const track = () => {
      const field = document.activeElement;
      const task = field?.closest(taskSelector);
      if (!task || !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
      const index = Array.from(task.querySelectorAll(fieldSelector)).indexOf(field);
      if (index < 0) return;
      return () => {
        if (field.isConnected || document.activeElement !== document.body) return;
        const next = document.getElementById(task.id)?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(fieldSelector)[index];
        if (!next || field.type !== next.type || field.value !== next.value || next.disabled || next.readOnly) return;
        next.focus({ preventScroll: true });
        next.setSelectionRange(field.selectionStart, field.selectionEnd);
      };
    };
    const focus = () => { restoreField.current = track(); };
    document.addEventListener("focusin", focus);
    focus();
    return () => {
      document.removeEventListener("focusin", focus);
      restoreField.current = undefined;
    };
  }, [location, waiting]);

  // The committed navigation wins over the previous section's saved position.
  useLayoutEffect(() => {
    if (waiting) return;
    const edited = material.current !== revision;
    material.current = revision;
    if (target || edited || current.current !== location) {
      cancelAnimationFrame(frame.current);
      clearTimeout(resizeTimer.current);
      imageRestore.current?.();
      imageRestore.current = undefined;
      size.current = viewport();
    }
    const previous = current.current;
    current.current = location;
    const anchorWhenLoaded = (taskId: string, move: () => void) => {
      imageRestore.current = restoreAfterImages(taskId, move, () => {
        imageRestore.current = undefined;
        memory.current.set(location, readPosition(scrollRegion(regionRef)));
      });
    };
    if (target) {
      if (target.taskId) {
        const taskId = `task-${target.taskId}`;
        const move = () => document.getElementById(taskId)?.scrollIntoView({ behavior: "instant", block: "start" });
        move();
        memory.current.set(location, readPosition(scrollRegion(regionRef)));
        anchorWhenLoaded(taskId, move);
      } else restorePosition(scrollRegion(regionRef));
      clearTarget();
    } else if (previous !== location || edited) {
      const session = resume && !memory.current.has(location) ? readSavedReading(storageKey) : undefined;
      const moved = removedSection && previous !== location ? memory.current.get(previous) : undefined;
      const position = moved?.task && document.getElementById(moved.task) ? moved
        : memory.current.get(location) ?? (session?.rubric === rubric ? session?.position : undefined);
      if (edited && previous === location) restoreField.current?.();
      if (position || (previous && previous !== location)) restorePosition(scrollRegion(regionRef), position);
      if (position?.task) {
        anchorWhenLoaded(position.task, () => restorePosition(scrollRegion(regionRef), position));
        if (imageRestore.current) memory.current.set(location, position);
      }
    }
    if ((previous !== location || edited || target) && !imageRestore.current)
      memory.current.set(location, readPosition(scrollRegion(regionRef)));
  }, [clearTarget, location, removedSection, resume, revision, rubric, storageKey, target, waiting, regionRef]);

  useLayoutEffect(() => {
    if (waiting) return;
    const remember = () => {
      if (!imageRestore.current && current.current === location && size.current === viewport())
        memory.current.set(location, readPosition(scrollRegion(regionRef)));
    };
    const persist = () => {
      if (!storageKey) return;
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
      if (size.current === viewport()) {
        size.current = viewport();
        return;
      }
      cancelAnimationFrame(frame.current);
      const position = memory.current.get(location);
      clearTimeout(resizeTimer.current);
      resizeTimer.current = setTimeout(() => {
        size.current = viewport();
        if (position && (position.task || regionRef) && !document.activeElement?.matches("textarea, input, [contenteditable=true]"))
          restorePosition(scrollRegion(regionRef), position);
        remember();
      }, 100);
    };
    const userInput = () => {
      clearTimeout(resizeTimer.current);
      size.current = viewport();
    };
    const pageHide = () => { remember(); persist(); };
    const region = regionRef?.current;
    window.addEventListener("scroll", onScroll, { passive: true });
    region?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", resize);
    window.addEventListener("wheel", userInput, { passive: true });
    window.addEventListener("pointerdown", userInput, { passive: true });
    window.addEventListener("touchstart", userInput, { passive: true });
    window.addEventListener("keydown", userInput);
    window.addEventListener("pagehide", pageHide);
    return () => {
      window.removeEventListener("scroll", onScroll);
      region?.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", resize);
      window.removeEventListener("wheel", userInput);
      window.removeEventListener("pointerdown", userInput);
      window.removeEventListener("touchstart", userInput);
      window.removeEventListener("keydown", userInput);
      window.removeEventListener("pagehide", pageHide);
      cancelAnimationFrame(frame.current);
      clearTimeout(resizeTimer.current);
      imageRestore.current?.();
      imageRestore.current = undefined;
      persist();
    };
  }, [location, rubric, storageKey, waiting, regionRef]);
}
