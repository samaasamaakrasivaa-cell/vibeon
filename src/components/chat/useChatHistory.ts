"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CHAT_PAGE_SIZE, mergeMessages, type ChatPage, type MessagePosition } from "@/lib/chat/messages";

type Loaded<T> = ({ ok: true } & ChatPage<T>) | { ok: false };
type ReadResult = { ok: boolean; changed?: number };

export function useChatHistory<T extends MessagePosition>(
  initial: ChatPage<T>,
  load: (before: string) => Promise<Loaded<T>>,
  merge?: (previous: T, next: T) => T,
) {
  const list = useRef<HTMLDivElement>(null);
  const previousHeight = useRef<number | null>(null);
  const follow = useRef(true);
  const loadingRef = useRef(false);
  const [messages, setMessages] = useState(initial.messages);
  const [before, setBefore] = useState(initial.before);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    setMessages((items) => mergeMessages(items, initial.messages, merge));
  }, [initial.messages, merge]);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    if (previousHeight.current !== null) {
      // Show the end of the earlier page alongside the point where it joins the current thread.
      node.scrollTop = Math.max(0, node.scrollHeight - previousHeight.current - node.clientHeight / 3);
      previousHeight.current = null;
    } else if (follow.current) {
      node.scrollTop = node.scrollHeight;
    }
  }, [messages]);
  const onScroll = () => {
    const node = list.current;
    if (node) follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 48;
  };
  const loadOlder = async () => {
    if (!before || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setLoadError(false);
    try {
      const result = await load(before);
      if (!result.ok) { setLoadError(true); return; }
      const node = list.current;
      if (node && result.messages.length) previousHeight.current = node.scrollHeight;
      setMessages((items) => mergeMessages(items, result.messages, merge));
      setBefore(result.before);
    } catch {
      setLoadError(true);
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  };
  return { messages, setMessages, list, onScroll, before, loading, loadError, loadOlder };
}

export function useVisibleReads(
  list: React.RefObject<HTMLDivElement | null>,
  messages: MessagePosition[],
  acknowledge: (ids: string[]) => Promise<ReadResult>,
  onRead: () => void,
) {
  const callbacks = useRef({ acknowledge, onRead });
  callbacks.current = { acknowledge, onRead };
  const acknowledged = useRef(new Set<string>());
  const pending = useRef(new Set<string>());
  useEffect(() => {
    const node = list.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const visible = new Set<string>();
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const flush = async () => {
      if (!active || document.visibilityState !== "visible") return;
      const ids = [...visible].filter((id) => !acknowledged.current.has(id) && !pending.current.has(id));
      let changed = false;
      for (let offset = 0; offset < ids.length && active; offset += CHAT_PAGE_SIZE) {
        const batch = ids.slice(offset, offset + CHAT_PAGE_SIZE);
        batch.forEach((id) => pending.current.add(id));
        try {
          const result = await callbacks.current.acknowledge(batch);
          if (result.ok) batch.forEach((id) => acknowledged.current.add(id));
          changed ||= !!result.changed;
        } catch { /* a later visibility change can retry the mark */ }
        finally { batch.forEach((id) => pending.current.delete(id)); }
      }
      if (changed) callbacks.current.onRead();
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), 150);
    };
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.unreadId;
        if (!id) continue;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.01) visible.add(id);
        else visible.delete(id);
      }
      schedule();
    }, { threshold: 0.01 });
    for (const row of node.querySelectorAll("[data-unread-id]")) observer.observe(row);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      active = false;
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [list, messages]);
}
