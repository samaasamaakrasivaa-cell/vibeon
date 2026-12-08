import { z } from "zod";
import { buildCrossword, type MarkTok, type Parsed } from "../tasks/parse";

export const extraCheckpointTypes = ["drag", "columns", "textorder", "mark", "dictation", "crossword",
  "image", "video", "audio", "wordset", "vocab", "link"] as const;
export type ExtraCheckpointType = typeof extraCheckpointTypes[number];
export const materialTypes = ["image", "video", "audio", "wordset", "vocab", "link"] as const;
export const isCheckpointMaterial = (type: string): type is typeof materialTypes[number] => (materialTypes as readonly string[]).includes(type);

const source = z.string().max(2048).refine(value => {
  if (/^\/api\/files\/[\w/%.-]+$/.test(value)) return !value.split("/").some(part => part === ".." || /%2e|%2f|%5c/i.test(part));
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; }
  catch { return false; }
});
export const checkpointMedia = z.object({
  urls: z.array(source).min(1).max(10),
  label: z.string().max(200).optional(),
  images: z.array(z.object({ caption: z.string().max(500).optional(), size: z.enum(["s", "l"]).optional() })).max(10).optional(),
  layout: z.enum(["stack", "carousel"]).optional(),
  clipStart: z.number().finite().nonnegative().optional(),
  clipEnd: z.number().finite().nonnegative().optional(),
  script: z.string().max(10000).optional(),
  showScript: z.boolean().optional(),
});
export type CheckpointMedia = z.infer<typeof checkpointMedia>;

export function crosswordLayout(parsed: Parsed) {
  if (parsed.kind !== "words" || !parsed.items.length || parsed.items.length > 30 ||
    parsed.items.some(entry => !/^[a-z]{2,24}$/i.test(entry.word) || !entry.hint)) return null;
  return buildCrossword(parsed.items);
}
export type CrosswordPosition = { row: number; col: number; across: boolean; length: number; number: number };
export function crosswordCells(position: CrosswordPosition) {
  return Array.from({ length: position.length }, (_, i) =>
    `${position.row + (position.across ? 0 : i)},${position.col + (position.across ? i : 0)}`);
}

export type PublicMarkToken = { t: "w"; v: string; i: number } | { t: "x"; v: string };
export function markText(lines: PublicMarkToken[][], selection: number[]) {
  const selected = new Set(selection);
  return lines.flat().flatMap(token => token.t === "w" && selected.has(token.i) ? [token.v] : []).join(" · ");
}
export function checkpointMarkProjection(lines: MarkTok[][]) {
  const targets: number[] = [];
  let index = 0;
  const publicLines = lines.map((line): PublicMarkToken[] => {
    const ranges: { start: number; end: number }[] = [];
    let plain = "";
    for (const token of line) {
      if (token.t === "w" && token.target) ranges.push({ start: plain.length, end: plain.length + token.v.length });
      plain += token.v;
    }
    const result: PublicMarkToken[] = [];
    let offset = 0;
    let range = 0;
    for (const match of plain.matchAll(/[\p{L}\p{N}’'][\p{L}\p{N}’'-]*/gu)) {
      const start = match.index;
      const end = start + match[0].length;
      if (start > offset) result.push({ t: "x", v: plain.slice(offset, start) });
      while (ranges[range] && ranges[range].end <= start) range++;
      if (ranges[range] && ranges[range].start < end) targets.push(index);
      result.push({ t: "w", v: match[0], i: index++ });
      offset = end;
    }
    if (offset < plain.length) result.push({ t: "x", v: plain.slice(offset) });
    return result;
  });
  return { lines: publicLines, targets };
}

export function validCrosswordAnswer(raw: string, word: CrosswordPosition) {
  return !raw || (raw.length === word.length && /^[a-z.]+$/i.test(raw));
}
