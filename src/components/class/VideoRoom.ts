"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { Playback, VideoSnapshot } from "@/lib/class/video";

export const VideoRoom = createContext<{
  id: string;
  slot: string;
  taskId: string;
  teacher: boolean;
  signal: string;
  connected: boolean;
} | null>(null);

export function useVideoRoom() {
  const room = useContext(VideoRoom);
  const [snapshot, setSnapshot] = useState<VideoSnapshot>();
  const [failed, setFailed] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [busy, setBusy] = useState(false);
  const serial = useRef(0);
  const writing = useRef(false);
  const [readAgain, setReadAgain] = useState(0);
  const { id, slot, taskId, signal, connected, teacher } = room ?? {};
  const request = useCallback(
    async (change?: { version: string; playback: Omit<Playback, "at"> | null }) => {
      if (!id || !connected || writing.current) return;
      const ticket = ++serial.current;
      if (change) {
        writing.current = true;
        setBusy(true);
      }
      const start = Date.now();
      try {
        const result = await fetch("/api/class/" + encodeURIComponent(id) + "/video", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ taskId, slot, change }),
          signal: AbortSignal.timeout(7000),
        });
        if (!result.ok) throw Error();
        const data: VideoSnapshot = await result.json();
        if (ticket !== serial.current) return;
        setFailed(false);
        setRecovering(false);
        // Convert the server anchor to the local clock once, accounting for RTT.
        if (data.playback) data.playback.at += (Date.now() + start) / 2 - data.now;
        setSnapshot(data);
      } catch {
        if (ticket === serial.current) setFailed(true);
      } finally {
        if (change) {
          writing.current = false;
          setBusy(false);
          // A disconnect can invalidate an in-flight response. Never retry a
          // write, only reconcile against the current authoritative snapshot.
          if (ticket !== serial.current) setReadAgain((n) => n + 1);
        }
      }
    },
    [id, slot, taskId, connected],
  );

  useEffect(() => {
    if (!id || !connected) {
      ++serial.current;
      setRecovering(true);
      return;
    }
    void request();
    const resume = () => {
      if (!document.hidden) void request();
    };
    document.addEventListener("visibilitychange", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
    };
  }, [request, signal, id, connected, readAgain]);

  useEffect(() => {
    if (!failed || !connected) return;
    const timer = setTimeout(() => void request(), 2000);
    return () => clearTimeout(timer);
  }, [failed, connected, request]);

  return {
    room,
    snapshot,
    failed,
    recovering,
    busy,
    retry: () => void request(),
    send: (playback: Omit<Playback, "at"> | null) => {
      if (teacher && snapshot && !failed && !recovering) void request({ version: snapshot.version, playback });
    },
  };
}
