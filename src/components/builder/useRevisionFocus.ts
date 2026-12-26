"use client";

import { useLayoutEffect, useRef } from "react";
import { revisionSlots } from "@/lib/tasks/revision-slots";
import type { TaskData } from "../tasks/TaskView";

// A replacement remounts its inputs. Restore only a known surviving slot,
// never steal focus from another exercise, a dialog or an unrelated tab.
export function useRevisionFocus(tasks: TaskData[]) {
  const previous = useRef(tasks);
  const activeCard = useRef<string | undefined>(undefined);
  const focused = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    const remember = (event: FocusEvent) => {
      const node = event.target;
      focused.current = node instanceof HTMLInputElement && node.dataset.revisionField ? node : null;
      activeCard.current = focused.current?.closest('[id^="task-"]')?.id.slice(5);
    };
    const leave = (event: FocusEvent) => {
      const field = focused.current;
      queueMicrotask(() => {
        if (
          event.target === field &&
          focused.current === field &&
          field?.isConnected &&
          document.activeElement !== field
        )
          focused.current = null;
      });
    };
    document.addEventListener("focusin", remember);
    document.addEventListener("focusout", leave);
    return () => {
      document.removeEventListener("focusin", remember);
      document.removeEventListener("focusout", leave);
    };
  }, []);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = tasks;
    const input = focused.current;
    if (!input || input.isConnected || document.activeElement !== document.body) return;
    focused.current = null;
    const source = activeCard.current;
    const old = before.find((task) => task.id === source);
    const next = tasks.find((task) => task.options.previousCardId === source);
    if (!old || !next || old.type !== next.type) return;
    const target = revisionSlots(old, next).targetFor(input.dataset.revisionField!);
    if (!target) return;
    const box = document.getElementById("task-" + next.id);
    const field = box?.querySelector<HTMLInputElement>(`input[data-revision-field="${target}"]`);
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(input.selectionStart, input.selectionEnd);
  }, [tasks]);
}
