"use client";
import { useCallback, useEffect, useRef, useState } from "react";

type Handler = (event: string, data: Record<string, unknown>) => void;
const EVENTS = ["meeting", "homeworkReady", "answer", "live", "classPosition", "classPositionRequest", "hw", "board", "imageAnnotationsChanged", "chat", "chatRead", "note", "question", "review", "word", "presence", "platformPresence", "reload", "finished", "reset", "snote", "point", "notepoint", "cheer", "retry", "goto"];

/** Подключение к классу: события с сервера (SSE) и отправка действий. Переподключается само. */
export function useLive(lessonId: string, onEvent: Handler, onConnect?: () => void) {
  const [connected, setConnected] = useState(false);
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const connectedHandler = useRef(onConnect);
  const keepaliveBytes = useRef(0);
  connectedHandler.current = onConnect;
  useEffect(() => {
    let es: EventSource | null = null;
    let stop = false;
    let retry: ReturnType<typeof setTimeout>;
    const open = () => {
      es = new EventSource(`/api/class/${lessonId}/events`);
      es.onopen = () => {
        setConnected(true);
        connectedHandler.current?.();
      };
      es.onerror = () => { setConnected(false); es?.close(); if (!stop) retry = setTimeout(open, 2000); };
      for (const ev of EVENTS) es.addEventListener(ev, (e) => handler.current(ev, JSON.parse((e as MessageEvent).data)));
    };
    open();
    return () => { stop = true; clearTimeout(retry); es?.close(); };
  }, [lessonId]);
  const send = useCallback((type: string, data: Record<string, unknown> = {}, keepalive = false) => {
    const body = JSON.stringify({ type, ...data });
    const size = keepalive ? new TextEncoder().encode(body).byteLength : 0;
    // Leave room for smaller lifecycle requests such as the activity ping.
    const reserved = size && keepaliveBytes.current + size <= 60 * 1024 ? size : 0;
    keepaliveBytes.current += reserved;
    return fetch(`/api/class/${lessonId}/act`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body, keepalive: reserved > 0,
    })
      .then(async (response) => {
        const result = await response.json();
        return response.ok ? result : { ...result, ok: false };
      }).catch(() => ({ ok: false }))
      .finally(() => { keepaliveBytes.current -= reserved; });
  }, [lessonId]);
  return { connected, send };
}
