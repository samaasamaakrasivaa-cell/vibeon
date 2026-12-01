import type { ReactNode } from "react";

const HEADINGS = new Set([
  "Тебе удалось", "Однако", "Рекомендации", "Подробный разбор", "Например:", "Уже получается", "Точки роста", "Что сделать",
  "You managed", "However", "Recommendations", "Detailed review", "For example:", "Already working", "Growth", "What to do",
]);

/** Жирный **так**, курсив *так*. Текст ученика не исполняется как HTML. */
function inline(line: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let cursor = 0;
  for (const match of line.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) nodes.push(line.slice(cursor, start));
    if (match[1] != null) nodes.push(<strong key={start}>{match[1]}</strong>);
    else nodes.push(<em key={start}>{match[2]}</em>);
    cursor = start + match[0].length;
  }
  if (cursor < line.length) nodes.push(line.slice(cursor));
  return nodes.length ? nodes : [line];
}

export function RichNote({ text }: { text: string }) {
  return <div className="rich-note">{text.split("\n").map((line, index) => {
    const heading = HEADINGS.has(line.trim());
    return <p key={index} className={heading ? "rich-note-h" : undefined}>{line ? inline(line) : "\u00a0"}</p>;
  })}</div>;
}
