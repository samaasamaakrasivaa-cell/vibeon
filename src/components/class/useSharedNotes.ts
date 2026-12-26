"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { liveWriteDelay } from "@/lib/class/live-write";
import type { ClassData } from "./ClassRoom";

type Save = (sid: string, text: string, keepalive: boolean) => Promise<{ ok?: boolean }>;
export type NoteState = "" | "saving" | "error" | "saved" | "conflict";
type Note = {
  text: string;
  confirmed: string;
  state: NoteState;
  timer?: ReturnType<typeof setTimeout>;
  started?: number;
  inFlight?: string;
};

function snapshot(d: ClassData): Record<string, string> {
  if (d.group && d.role === "teacher")
    return Object.fromEntries(d.group.members.map(m => [m.sid, d.byStudent?.[m.sid]?.note ?? ""]));
  return { [d.student?.id ?? "_"]: d.studentNote ?? "" };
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
      else sessionStorage.setItem(key(sid), JSON.stringify({ base: note.confirmed, text: note.text }));
    } catch { /* Keep retrying in memory if storage is unavailable. */ }
  }, [key, d.preview]);

  const flush = useCallback(function flush(sid: string, keepalive = false) {
    const note = store.get(sid);
    if (!note || (note.state !== "saving" && note.state !== "error")) return;
    if (note.inFlight !== undefined && !keepalive) return;
    clearTimeout(note.timer);
    note.timer = undefined;
    note.started = undefined;
    const text = note.text;
    note.inFlight = text;
    void save(sid, text, keepalive).then(result => {
      if (store.get(sid) !== note || note.inFlight !== text) return;
      note.inFlight = undefined;
      if (note.state === "conflict") return;
      if (result.ok) note.confirmed = text;
      if (note.text !== text) {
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
    if (note.state === "saving" || note.state === "error" || note.state === "conflict") {
      if (text === note.inFlight) return;
      note.state = text === note.text ? "saved" : "conflict";
      if (note.state === "saved") persist(sid, note);
    } else {
      note.text = text;
      note.state = "";
    }
    note.confirmed = text;
    redraw();
  }, [persist, store]);

  const previous = useRef<Record<string, string>>({});
  useLayoutEffect(() => {
    for (const [sid, note] of store) if (!Object.hasOwn(server, sid)) {
      clearTimeout(note.timer);
      store.delete(sid);
    }
    for (const [sid, text] of Object.entries(server)) {
      if (store.has(sid)) {
        if (previous.current[sid] !== text) receive(sid, text);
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
          note.state = draft.base === text ? "error" : "conflict";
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
    note.state = "saving";
    persist(sid, note);
    const now = performance.now();
    note.started ??= now;
    clearTimeout(note.timer);
    note.timer = setTimeout(() => { note.timer = undefined; flush(sid); }, liveWriteDelay(note.started, now, 500));
    redraw();
  };
  const value = (sid: string) => store.get(sid)?.text ?? server[sid] ?? "";
  return { value, receive, change, state: (sid: string) => store.get(sid)?.state ?? "" };
}
