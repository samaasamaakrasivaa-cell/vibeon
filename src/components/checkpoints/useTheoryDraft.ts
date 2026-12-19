"use client";

import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { saveCheckpointTheory } from "@/lib/checkpoints/actions";
import { theoryDraftSchema, type RevisionDraft } from "@/lib/checkpoints/revisions";

type Theory = z.infer<typeof theoryDraftSchema>;
type Status = "idle" | "saving" | "saved" | "failed" | "conflict";
const pendingWrite = z.object({
  expected: z.string(), sending: theoryDraftSchema, latest: theoryDraftSchema,
});
type Write = z.infer<typeof pendingWrite>;

// Only question indices, credit decisions and scoring mode. Never store answers or teacher notes.
// Replay an interrupted write first, then the latest click, even on a reload during a slow save.
export function useTheoryDraft(id: string, version: string, revisionVersion: string, initial?: RevisionDraft) {
  const storageKey = JSON.stringify(["checkpoint-theory", id, version, revisionVersion]);
  const [theory, setTheory] = useState<Theory>({ decisions: initial?.decisions ?? {}, mode: initial?.mode });
  const [status, setStatus] = useState<Status>(initial?.theoryVersion ? "saved" : "idle");
  const saved = useRef(initial?.theoryVersion ?? "");
  const queue = useRef<Write | null>(null);
  const busy = useRef(false);

  function remember(write: Write | null) {
    queue.current = write;
    try {
      if (write) sessionStorage.setItem(storageKey, JSON.stringify(write));
      else sessionStorage.removeItem(storageKey);
    } catch { /* Private browsing may disable storage. Server saving still works. */ }
  }

  async function flush() {
    if (busy.current || !queue.current) return;
    busy.current = true;
    setStatus("saving");
    try {
      while (queue.current) {
        const { expected, sending } = queue.current;
        const result = await saveCheckpointTheory(id, version, revisionVersion, expected, sending);
        if ("error" in result) {
          remember(null);
          setStatus("conflict");
          return;
        }
        saved.current = result.saved;
        const latest = queue.current.latest;
        remember(latest === sending ? null : { expected: result.saved, sending: latest, latest });
      }
      setStatus("saved");
    } catch {
      setStatus("failed");
    } finally {
      busy.current = false;
    }
  }

  useEffect(() => {
    // The parent is keyed by checkpoint, publication and revision. Never rehydrate over a live edit.
    if (queue.current) return;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return;
      const write = pendingWrite.parse(JSON.parse(raw));
      queue.current = write;
      setTheory(write.latest);
      void flush();
    } catch { remember(null); }
  }, [storageKey]);

  function change(next: Theory) {
    setTheory(next);
    remember(queue.current ? { ...queue.current, latest: next } : { expected: saved.current, sending: next, latest: next });
    void flush();
  }
  return { theory, change, status, retry: flush, theoryVersion: saved.current,
    blocked: status !== "idle" && status !== "saved" };
}
