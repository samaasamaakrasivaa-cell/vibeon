export const NOTE_COLORS = { red: "#ad2831", blue: "#1656a1", green: "#24734c" } as const;
export type NoteColor = keyof typeof NOTE_COLORS;
export type NoteRun = { text: string; bold?: boolean; italic?: boolean; color?: NoteColor };

export function noteRuns(line: string, legacy = true): NoteRun[] {
  const runs: NoteRun[] = [];
  const pattern = legacy ? /\[\[fmt:(b?i?)(red|blue|green)?\]\]([^\n]*?)\[\[\/fmt\]\]|\*\*\*([^*]+)\*\*\*|\*\*([^*]+)\*\*|\*([^*]+)\*/g : /\[\[fmt:(b?i?)(red|blue|green)?\]\]([^\n]*?)\[\[\/fmt\]\]/g;
  let cursor = 0;
  for (const match of line.matchAll(pattern)) {
    const [token, marks, color, text, both, bold, italic] = match;
    if (match.index > cursor) runs.push({ text: line.slice(cursor, match.index) });
    runs.push({ text: text ?? both ?? bold ?? italic, bold: !!(marks?.includes("b") || both || bold),
      italic: !!(marks?.includes("i") || both || italic), color: color as NoteColor | undefined });
    cursor = match.index + token.length;
  }
  if (cursor < line.length) runs.push({ text: line.slice(cursor) });
  return runs;
}

export function formattedNoteRun({ text, bold, italic, color }: NoteRun) {
  if (!text || (!bold && !italic && !color)) return text;
  return `[[fmt:${bold ? "b" : ""}${italic ? "i" : ""}${color ?? ""}]]${text}[[/fmt]]`;
}

export function plainReviewNote(text: string) {
  return text.split("\n").map((line) => noteRuns(line).map((run) => run.text).join("")).join("\n");
}
