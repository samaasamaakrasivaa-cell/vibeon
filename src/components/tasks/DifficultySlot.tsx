"use client";
import { createContext, useContext, type ReactNode } from "react";
import { testRoundToken } from "@/lib/tasks/test-result";
import { useTaskAnswer } from "./store";

// Task previews and student views have no provider.
export const DifficultyContext = createContext<((index: number, menu?: boolean, option?: number) => {
  control: ReactNode; marked: boolean; failed: boolean;
}) | null>(null);
/** Option notes belong to the same saved pass as the selected answers. */
export function useTestFeedback(taskId: string) {
  const response = useTaskAnswer(taskId);
  return {
    pass: testRoundToken(response),
    notes: response?.gnotes as Record<string, string> | undefined,
    feedback: useContext(DifficultyContext),
  };
}

export function DifficultySlot({ index }: { index: number }) {
  return useContext(DifficultyContext)?.(index).control ?? null;
}
export function DifficultyPair({ index, children }: { index: number; children: ReactNode }) {
  const render = useContext(DifficultyContext);
  return render ? <span style={{display:"inline-flex", alignItems:"center", maxWidth:"100%"}}>
    {render(index).control}{children}
  </span> : children;
}
