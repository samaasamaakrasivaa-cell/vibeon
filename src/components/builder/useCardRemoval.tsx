"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { deleteTask, undoCardRemoval, type RemovalSnapshot } from "@/lib/teacher/courses";

type Last = { templateId: string; id: string; token: string };

export function useCardRemoval(templateId: string | null, en: boolean, enabled: boolean, reload?: () => void) {
  const router = useRouter();
  const [last, setLast] = useState<Last>();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const current = last?.templateId === templateId ? last : undefined;
  useEffect(() => {
    if (!last) return;
    const timer = setTimeout(() => setExpanded(false), 30000);
    return () => clearTimeout(timer);
  }, [last]);

  async function run(card?: Omit<RemovalSnapshot, "templateId"> & { id: string }) {
    if (!enabled || !templateId || lock.current || (!card && !current)) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const result = card
        ? await deleteTask(card.id, true, { ...card, templateId })
        : await undoCardRemoval(templateId, current!.id, current!.token);
      if (!result.ok) {
        if (!card) setLast(undefined);
        setError(result.error);
        return;
      }
      setLast(card && result.token ? { templateId, id: card.id, token: result.token } : undefined);
      setExpanded(!!card);
      router.refresh();
      reload?.();
    } catch {
      setError(en ? "Check your connection and refresh the lesson." : "Проверьте связь и обновите урок.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!enabled || !current) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.shiftKey || e.altKey || !(e.metaKey || e.ctrlKey) ||
          (e.code !== "KeyZ" && e.key.toLowerCase() !== "z") || document.querySelector("dialog[open]") ||
          (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("input,textarea,select,[role=textbox]")))) return;
      e.preventDefault();
      void run();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });

  const notice = enabled && (current || error) && <div role="status" className="flex items-center gap-2"
    style={{ position: "fixed", bottom: "max(20px,env(safe-area-inset-bottom))", right: 16, zIndex: 110,
      background: "var(--card,white)", color: "var(--text)", padding: 8, borderRadius: 14,
      boxShadow: "0 3px 16px #0002", maxWidth: "calc(100vw - 32px)" }}>
    {error && <><span>{error}</span><button className="btn plain sm" onClick={() => setError("")}>{en ? "Close" : "Закрыть"}</button></>}
    {current && <>{expanded && <span>{en ? "Deleted" : "Удалено"}</span>}
      <button type="button" className="btn tinted sm" disabled={busy} onClick={() => void run()}
        aria-keyshortcuts="Control+Z Meta+Z" title="Ctrl+Z / ⌘Z">
        {expanded ? (en ? "Undo" : "Отменить") : (en ? "Undo deletion" : "Отменить удаление")}
      </button></>}
  </div>;
  return { remove: run, busy, notice };
}
