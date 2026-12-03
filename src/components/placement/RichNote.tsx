import type { ReactNode } from "react";
import { NOTE_COLORS, noteRuns } from "@/lib/placement/review-format";

const HEADINGS = new Set([
  "Тебе удалось", "Однако", "Рекомендации", "Подробный разбор", "Например:", "Уже получается", "Точки роста", "Что сделать",
  "You managed", "However", "Recommendations", "Detailed review", "For example:", "Already working", "Growth", "What to do",
]);

export function RichNoteInline({ text, legacy = true }: { text: string; legacy?: boolean }) {
  return <>{noteRuns(text, legacy).map(({ text, bold, italic, color }, index) => {
    let output: ReactNode = text;
    if (bold) output = <strong>{output}</strong>;
    if (italic) output = <em>{output}</em>;
    return <span key={index} style={color ? { color: NOTE_COLORS[color] } : undefined}>{output}</span>;
  })}</>;
}

export const isReviewNoteHeading = (line: string) => HEADINGS.has(line.trim());

export function RichNote({ text, legacy = true }: { text: string; legacy?: boolean }) {
  return <div className="rich-note">{text.split("\n").map((line, index) => {
    const heading = isReviewNoteHeading(line);
    return <p key={index} className={heading ? "rich-note-h" : undefined}>{line ? <RichNoteInline text={line} legacy={legacy} /> : "\u00a0"}</p>;
  })}</div>;
}
