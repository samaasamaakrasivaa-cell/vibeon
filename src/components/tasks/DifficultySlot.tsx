"use client";
import { createContext, useContext, type ReactNode } from "react";

// Task previews, homework and student views have no provider.
export const DifficultyContext = createContext<((index: number) => ReactNode) | null>(null);
export function DifficultySlot({ index }: { index: number }) {
  return useContext(DifficultyContext)?.(index) ?? null;
}
export function DifficultyPair({ index, children }: { index: number; children: ReactNode }) {
  const render = useContext(DifficultyContext);
  return render ? <span style={{display:"inline-flex", alignItems:"center", maxWidth:"100%"}}>
    {render(index)}{children}
  </span> : children;
}
