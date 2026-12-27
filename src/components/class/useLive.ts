"use client";
import { useCallback, useEffect, useRef, useState } from "react";

type Handler = (event: string, data: Record<string, unknown>) => void;
const EVENTS = ["meeting", "homeworkReady", "answer", "live", "classPosition", "classPositionRequest", "hw", "board", "imageAnnotationsChanged", "chat", "chatRead", "note", "question", "review", "word", "presence", "platformPresence", "reload", "finished", "reset", "snote", "point", "notepoint", "cheer", "retry", "goto"];

/** Подключение к классу: события с сервера (SSE) и отправка действий. Переподключается само. */
export function useLive(lessonId: string, onEvent: Handler, onConnect?: () => void) {
  const [connected, setConnected] = useState(false);
  const reconcile = useRef<(channel: string) => void>(() => {});
  const serverClock = useRef<number | null>(null);
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const connectedHandler = useRef(onConnect);
  const keepaliveBytes = useRef(0);
  connectedHandler.current = onConnect;
  useEffect(() => {
    let es: EventSource | null = null;
    let stop = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let channel = "";
    let lastRepair = 0;
    let failures = 0;
    let lastTraffic = Date.now();
    // The server emits presence every 20 seconds. A proxy may keep a dead
    // EventSource nominally open across a deploy without emitting an error.
    const STALE_MS = 30_000;
    const disconnect = () => { es?.close(); es = null; setConnected(false); };
    const recover = (reason: string) => {
      if (!failures++) console.info("[class] recovering", reason);
      disconnect();
    };
    const open = () => {
      if (stop) return;
      clearTimeout(retry);
      disconnect();
      channel = "";
      lastTraffic = Date.now();
      const stream = new EventSource(`/api/class/${lessonId}/events`);
      es = stream;
      stream.onopen = () => {
        if (stop || es !== stream) return;
        lastTraffic = Date.now();
        if (failures) console.info("[class] reopened");
        failures = 0;
        setConnected(true);
        connectedHandler.current?.();
      };
      stream.onerror = () => {
        if (stop || es !== stream) return;
        recover("transport");
        retry = setTimeout(open, Math.min(20_000, 2000 * 2 ** (failures - 1)) + Math.random() * 500);
      };
      stream.addEventListener("room", (event) => {
        if (stop || es !== stream) return;
        const data = JSON.parse(event.data);
        channel = data.channel;
        serverClock.current = data.now - Date.now();
      });
      for (const ev of EVENTS) stream.addEventListener(ev, (e) => {
        if (stop || es !== stream) return;
        lastTraffic = Date.now();
        handler.current(ev, JSON.parse((e as MessageEvent).data));
      });
    };
    reconcile.current = expected => {
      if (channel && es && channel !== expected && Date.now() - lastRepair > STALE_MS) {
        lastRepair = Date.now();
        recover("channel changed");
        open();
      }
    };
    const check = () => {
      if (!stop && es && !document.hidden && Date.now() - lastTraffic > STALE_MS) {
        recover("heartbeat");
        open();
      }
    };
    const online = () => { if (!stop) open(); };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) online(); else check(); };
    window.addEventListener("pageshow", restore);
    open();
    const watchdog = setInterval(check, 5_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("online", online);
    return () => {
      stop = true;
      reconcile.current = () => {};
      window.removeEventListener("pageshow", restore);
      clearTimeout(retry);
      clearInterval(watchdog);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", online);
      es?.close();
    };
  }, [lessonId]);
  const send = useCallback((type: string, data: Record<string, unknown> = {}, keepalive = false) => {
    const body = JSON.stringify({ type, ...data });
    const size = keepalive ? new TextEncoder().encode(body).byteLength : 0;
    // Leave room for smaller lifecycle requests such as the activity ping.
    const reserved = size && keepaliveBytes.current + size <= 60 * 1024 ? size : 0;
    keepaliveBytes.current += reserved;
    // A half-open POST must not block all later edits to the same note.
    const controller = (type === "snote" || type === "note") ? new AbortController() : undefined;
    const timeout = controller && setTimeout(() => controller.abort(), 8000);
    return fetch(`/api/class/${lessonId}/act`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body, signal: controller?.signal, keepalive: reserved > 0,
    })
      .then(async (response) => {
        const result = await response.json();
        return response.ok ? result : { ...result, ok: false };
      }).catch(() => ({ ok: false }))
      .finally(() => { clearTimeout(timeout); keepaliveBytes.current -= reserved; });
  }, [lessonId]);
  return { connected, send, reconcile, serverClock };
}
