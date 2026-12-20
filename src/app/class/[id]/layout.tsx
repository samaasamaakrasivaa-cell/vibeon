"use client";
import { useEffect, type ReactNode } from "react";
import { comparedAnswers } from "@/lib/teacher/support-comparison-action";

/** Only after the classroom has loaded both published versions, never on a link click. */
export default function ClassLayout({ children }: { children: ReactNode }) {
  useEffect(() => {
    const opened = (event: Event) => {
      if (event instanceof CustomEvent) void comparedAnswers(event.detail).catch(() => undefined);
    };
    window.addEventListener("vibeon:homework-compared", opened);
    return () => window.removeEventListener("vibeon:homework-compared", opened);
  }, []);
  return children;
}
