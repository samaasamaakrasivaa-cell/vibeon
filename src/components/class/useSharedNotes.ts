"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { liveWriteDelay } from "@/lib/class/live-write";
import type { ClassData } from "./ClassRoom";

export const TEACHER_NOTE = "$teacher";
type Save = (sid: string, text: string, base: string, keepalive: boolean) => Promise<{ ok?: boolean; current?: string }>;
export type NoteState = "" | "draft" | "saving" | "error" | "saved" | "conflict";
type Note = {
  text: string;
  confirmed: string;
  state: NoteState;
  timer?: ReturnType<typeof setTimeout>;
  started?: number;
  inFlight?: string;
};

function snapshot(d: ClassData): Record<string, string> {
  const shared = d.group && d.role === "teacher"
    ? Object.fromEntries(d.group.members.map(m => [m.sid, d.byStudent?.[m.sid]?.note ?? ""]))
    : { [d.student?.id ?? "_"]: d.studentNote ?? "" };
  return { ...shared, [TEACHER_NOTE]: d.note ?? "" };
}

// A shared note belongs to the lesson instance, even if the teacher pins a
// different template. Keep its queue alive when switching group members.
export function useSharedNotes(d: ClassData, connected: boolean, save: Save) {
  const scope = JSON.stringify([d.me.id, d.role, d.id, !!d.preview]);
  const [, redraw] = useReducer(n => n + 1, 0);
  const store = useMemo(() => new Map<string, Note>(), [scope]);
  const server = useMemo(() => snapshot(d), [d]);
  const key = useCallback((sid: string) => `vo:shared-note:${scope}:${sid}`, [scope]);

  const persist = useCallback((sid: string, note: Note) => {
    if (d.preview) return;
    try {
      if (note.state === "saved") sessionStorage.removeItem(key(sid));
      else sessionStorage.setItem(key(sid), JSON.stringify({ base: note.confirmed, text: note.text, state: note.state }));
    } catch { /* Keep retrying in memory if storage is unavailable. */ }
  }, [key, d.preview]);

  const flush = useCallback(function flush(sid: string, keepalive = false) {
    const note = store.get(sid);
    if (!note || (note.state !== "saving" && note.state !== "error")) return;
    if (note.inFlight !== undefined) return;
    clearTimeout(note.timer);
    note.timer = undefined;
    note.started = undefined;
    const text = note.text;
    note.inFlight = text;
    void save(sid, text, note.confirmed, keepalive).then(result => {
      if (store.get(sid) !== note || note.inFlight !== text) return;
      note.inFlight = undefined;
      if (note.state === "conflict") return;
      if (typeof result.current === "string") {
        note.confirmed = result.current;
        note.state = note.text === result.current ? "saved" : "conflict";
        persist(sid, note);
        redraw();
        return;
      }
      if (result.ok) note.confirmed = text;
      if (note.text !== text || note.state === "draft") {
        persist(sid, note);
        if (!note.timer) flush(sid);
        return;
      }
      note.state = result.ok ? "saved" : "error";
      persist(sid, note);
      redraw();
    });
  }, [persist, store, save]);

  const receive = useCallback((sid: string, text: string) => {
    const note = store.get(sid);
    if (!note || text === note.confirmed) return;
    if (note.state === "draft" || note.state === "saving" || note.state === "error" || note.state === "conflict") {
      if (text === note.inFlight) return;
      note.state = text === note.text ? "saved" : "conflict";
    } else {
      note.text = text;
      note.state = "";
    }
    note.confirmed = text;
    if (note.state) persist(sid, note);
    redraw();
    return true;
  }, [persist, store]);

  const previous = useRef<Record<string, string>>({});
  useLayoutEffect(() => {
    for (const [sid, note] of store) if (!Object.hasOwn(server, sid)) {
      clearTimeout(note.timer);
      store.delete(sid);
    }
    for (const [sid, text] of Object.entries(server)) {
      if (store.has(sid)) {
        if (d.preview && previous.current[sid] !== text) receive(sid, text);
        continue;
      }
      const note: Note = { text, confirmed: text, state: "" };
      store.set(sid, note);
      if (d.preview) continue;
      try {
        const draft = JSON.parse(sessionStorage.getItem(key(sid)) ?? "null");
        if (typeof draft?.text !== "string" || typeof draft.base !== "string") continue;
        if (draft.text === text) sessionStorage.removeItem(key(sid));
        else {
          note.text = draft.text;
          note.state = draft.base !== text || draft.state === "conflict" ? "conflict"
            : draft.state === "draft" ? "draft" : "error";
          redraw();
        }
      } catch { /* Invalid session data cannot block the room. */ }
    }
    previous.current = server;
  }, [server, store, receive, key, d.preview]);

  useEffect(() => {
    const retry = () => {
      for (const [sid, note] of store) if (note.state === "error") flush(sid);
    };
    const leave = () => { for (const sid of store.keys()) flush(sid, true); };
    const hide = () => { if (document.hidden) leave(); else retry(); };
    window.addEventListener("online", retry);
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hide);
    const timer = setInterval(retry, 4000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", retry);
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hide);
      leave();
      store.clear();
    };
  }, [flush, store]);
  useEffect(() => {
    if (connected) for (const [sid, note] of store) if (note.state === "error") flush(sid);
  }, [connected, flush, store]);

  const change = (sid: string, text: string) => {
    const note = store.get(sid);
    if (!note) return;
    note.text = text;
    note.state = sid === TEACHER_NOTE ? "draft" : "saving";
    persist(sid, note);
    if (sid === TEACHER_NOTE) { redraw(); return; }
    const now = performance.now();
    note.started ??= now;
    clearTimeout(note.timer);
    note.timer = setTimeout(() => { note.timer = undefined; flush(sid); }, liveWriteDelay(note.started, now, 500));
    redraw();
  };
  const value = (sid: string) => store.get(sid)?.text ?? server[sid] ?? "";
  const commit = () => {
    const note = store.get(TEACHER_NOTE);
    if (note?.state !== "draft") return;
    note.state = "saving";
    persist(TEACHER_NOTE, note);
    redraw();
    flush(TEACHER_NOTE);
  };
  return { value, receive, change, commit, state: (sid: string) => store.get(sid)?.state ?? "" };
}
