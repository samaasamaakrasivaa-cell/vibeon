"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { CLASS_TABS, type ClassTab } from "@/lib/class/navigation";
import type { ClassData } from "./ClassRoom";
import { readSavedReading } from "./reading-position";

type Place = {
  tab: ClassTab;
  rubric: string | null;
  index: number;
  viewer: string;
  taskView?: Record<string, string>;
  note: string;
  learner?: string;
  target?: string;
};

function entry() {
  const query = new URLSearchParams(location.search);
  // Only navigation hints. Never persist the URL or arbitrary query parameters.
  return JSON.stringify(["tab", "learner", "historyFrom", "generation", "compare", "err", "back", "practice", "pick", "addhw"]
    .map(k => query.get(k)).concat(location.hash.startsWith("#task-") ? location.hash : ""));
}

export function linkedLessonTask(d: ClassData) {
  if (d.initialTab !== "lesson" || !location.hash.startsWith("#task-")) return;
  return d.tasks.find(t => t.id === location.hash.slice(6) && t.section === "lesson" && !t.hidden &&
    (d.role === "teacher" || (!t.options.teacherOnly && !d.live.hidden?.includes(t.id))));
}

function readPlace(key: string, d: ClassData): Place | undefined {
  try {
    // A task link opens the requested visible card even when a previous
    // visit to this lesson ended on another tab.
    const task = linkedLessonTask(d);
    if (task) return { tab: "lesson", rubric: task.rubricId, index: 0, viewer: "", note: "", target: task.id };
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const reload = navigation?.type === "reload" && new URL(navigation.name).pathname === location.pathname;
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (saved && CLASS_TABS.includes(saved.tab) && Number.isSafeInteger(saved.index) &&
        ((reload && saved.entry === entry()) || (d.role === "student" && !location.search && !location.hash && saved.tab === "lesson")))
      return { ...saved, target: undefined };
    if (d.role === "student" && !saved && !location.search && !location.hash) {
      const old = readSavedReading(`vibeon.reading:${d.me.id}:${d.id}:${d.templateId}`);
      if (old) {
        sessionStorage.setItem(JSON.stringify([key, "lesson", old.rubric]), JSON.stringify(old));
        return { tab: "lesson", rubric: old.rubric, index: 0, viewer: "", note: "" };
      }
    }
  } catch { /* A blocked or malformed storage entry never prevents joining a class. */ }
}

// Restore only on entering this lesson. An RSC refresh or a new pin in an
// already open room must not replay the last visit to the material.
export function useClassResume(d: ClassData, place: Omit<Place, "index">, restore: (place: Place) => void) {
  const key = d.preview ? null : JSON.stringify(["class-place", d.me.id, d.role, d.id, d.templateId]);
  const scope = JSON.stringify([d.me.id, d.role, d.id]);
  const previous = useRef({ scope: "", index: 0 });
  const written = useRef("");
  const [ready, setReady] = useState<{ key: string | null; resume: boolean }>();
  const waiting = ready?.key !== key;
  const index = d.rubrics.findIndex(r => r.id === place.rubric);
  const nearest = (i: number) => d.rubrics[Math.max(0, Math.min(i, d.rubrics.length - 1))]?.id ?? null;
  const rubric = index >= 0 ? place.rubric : nearest(waiting ? 0 : previous.current.index);
  useLayoutEffect(() => {
    if (waiting) {
      const saved = key && previous.current.scope !== scope ? readPlace(key, d) : undefined;
      previous.current = { scope, index: 0 };
      if (saved) {
        const member = (sid?: string) => d.group?.members.some(m => m.sid === sid);
        restore({
          ...saved,
          rubric: d.rubrics.some(r => r.id === saved.rubric) ? saved.rubric : nearest(saved.index),
          taskView: d.role === "teacher" && d.group && saved.taskView
            ? Object.fromEntries(Object.entries(saved.taskView).filter(([task, sid]) =>
              (sid === "" || member(sid)) && d.tasks.some(t => t.id === task && t.section === "lesson")))
            : undefined,
          viewer: member(saved.viewer) ? saved.viewer : place.viewer,
          note: member(saved.note) || (d.group && saved.note === "*") ? saved.note : place.note,
          learner: member(saved.learner) ? saved.learner : undefined,
        });
      }
      setReady({ key, resume: !!saved });
      return;
    }
    if (index < 0 && place.rubric !== rubric) restore({ ...place, rubric, index: previous.current.index });
    if (index >= 0) previous.current.index = index;
    if (!key) return;
    try {
      const data = JSON.stringify({ ...place, rubric, index: previous.current.index, entry: entry() });
      if (written.current !== key + data) {
        sessionStorage.setItem(key, data);
        written.current = key + data;
      }
    } catch { /* In-memory navigation still works. */ }
  });
  return { key, waiting, rubric, resume: !waiting && ready?.resume };
}
