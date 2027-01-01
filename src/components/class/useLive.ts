"use client";
import { actionSignal } from "@/lib/class/room-signals";
import type { Report } from "./roomReport";
import { useCallback, useEffect, useRef, useState } from "react";

type Handler = (event: string, data: Record<string, unknown>) => void;
const EVENTS = ["videoChanged", "door", "delivery", "writingPublished", "meeting", "homeworkReady", "answer", "live", "classPosition", "classPositionRequest", "hw", "board", "imageAnnotationsChanged", "chat", "chatRead", "note", "question", "review", "word", "presence", "platformPresence", "reload", "finished", "reset", "snote", "point", "notepoint", "cheer", "retry", "goto"];

/** Подключение к классу: события с сервера (SSE) и отправка действий. Переподключается само. */
export function useLive(lessonId: string, report: Report, onEvent: Handler, onConnect?: () => void) {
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
    let opened = false;
    let presence = Date.now();
    let lastTraffic = Date.now();
    // The server emits presence every 20 seconds. A proxy may keep a dead
    // EventSource nominally open across a deploy without emitting an error.
    const STALE_MS = 30_000;
    const disconnect = () => { report.drop(); if (es) report.mark("close"); es?.close(); es = null; setConnected(false); };
    const recover = (reason: string) => {
      if (!failures++) console.info("[class] recovering", reason);
      disconnect();
    };
    const open = () => {
      if (stop) return;
      clearTimeout(retry); retry = undefined;
      disconnect();
      channel = "";
      presence = Date.now();
      lastTraffic = Date.now();
      const stream = new EventSource(`/api/class/${lessonId}/events`);
      es = stream;
      stream.onopen = () => {
        if (stop || es !== stream) return;
        lastTraffic = Date.now();
        if (failures) console.info("[class] reopened");
      };
      stream.onerror = () => {
        if (stop || es !== stream) return;
        report.mark("error", Date.now() - lastTraffic);
        recover("transport");
        retry = setTimeout(open, Math.min(20_000, 2000 * 2 ** (failures - 1)) + Math.random() * 500);
      };
      stream.addEventListener("room", (event) => {
        if (stop || es !== stream) return;
        const data = JSON.parse(event.data);
        failures = 0;
        report.bind(data.trace);
        report.mark(opened ? "reopen" : "open", Date.now() - presence);
        opened = true;
        channel = data.channel;
        serverClock.current = data.now - Date.now();
        setConnected(true);
        connectedHandler.current?.();
      });
      for (const ev of EVENTS) stream.addEventListener(ev, (e) => {
        if (stop || es !== stream) return;
        lastTraffic = Date.now();
        const data = JSON.parse((e as MessageEvent).data);
        if (ev === "presence") {
          report.hearing();
          report.mark("heartbeat", lastTraffic - presence);
          presence = lastTraffic;
        }
        if (ev === "note" || ev === "snote") report.mark("receive-note");
        if (ev === "live" && (data?.spotlight || data?.classNavigation)) report.mark("receive-navigation");
        handler.current(ev, data);
      });
    };
    reconcile.current = expected => {
      if (channel && es && channel !== expected && Date.now() - lastRepair > STALE_MS) {
        lastRepair = Date.now();
        report.mark("channel-change");
        recover("channel changed");
        open();
      }
    };
    const check = () => {
      if (!stop && !document.hidden && !retry && (!es || Date.now() - presence > STALE_MS)) {
        report.mark("silent", Date.now() - lastTraffic);
        recover("heartbeat");
        open();
      }
    };
    const online = () => { report.mark("online"); if (!stop) open(); };
    const offline = () => { report.mark("offline"); disconnect(); clearTimeout(retry); };
    const resume = () => { if (!document.hidden) report.mark("resume"); };
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", resume);
    const restore = (event: PageTransitionEvent) => { if (event.persisted) { report.mark("resume"); open(); } else check(); };
    window.addEventListener("pageshow", restore);
    open();
    const watchdog = setInterval(check, 5_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("online", online);
    return () => {
      stop = true;
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", resume);
      reconcile.current = () => {};
      window.removeEventListener("pageshow", restore);
      clearTimeout(retry); retry = undefined;
      clearInterval(watchdog);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", online);
      es?.close();
    };
  }, [lessonId, report]);
  const send = useCallback((type: string, data: Record<string, unknown> = {}, keepalive = false) => {
    const started = Date.now();
    const metric = actionSignal(type, data.patch);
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
        if (metric) report.mark(metric, Date.now() - started, response.status);
        return response.ok ? result : { ...result, ok: false };
      }).catch(() => {
        if (metric) report.mark(metric, Date.now() - started);
        return { ok: false };
      })
      .finally(() => { clearTimeout(timeout); keepaliveBytes.current -= reserved; });
  }, [lessonId, report]);
  return { connected, send, reconcile, serverClock };
}
