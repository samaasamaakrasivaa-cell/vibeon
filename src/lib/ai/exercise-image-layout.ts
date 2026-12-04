import sharp from "sharp";
import { outlineWordLines, readOutlineWords } from "./course-outline-table";

type Word = ReturnType<typeof readOutlineWords>[number];
type Stroke = { left: number; right: number };

export function exerciseColumnDivider(words: Word[], width: number) {
  const starts = words.filter(({ text }) => /^\d{1,3}[.)]$/u.test(text));
  const left = starts.filter((word) => word.left < width * 0.25);
  const right = starts.filter((word) => word.left > width * 0.42 && word.left < width * 0.65);
  if (left.length < 3 || right.length < 3) return null;
  const edge = Math.min(...right.map((word) => word.left));
  const stable = right.filter((word) => word.left - edge < width * 0.04);
  return stable.length >= 3 ? Math.floor(edge - width * 0.012) : null;
}

function middle(values: number[]) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

/** Recover short horizontal rules at a numbered stem's text baseline. */
export async function exerciseImageText(bitmap: Buffer, words: Word[], deadline: number) {
  const groups = new Map<string, Word[]>();
  for (const word of words) {
    const group = groups.get(word.line) ?? [];
    group.push(word);
    groups.set(word.line, group);
  }
  const lines = [...groups.values()].map((group) => {
    const text = group.filter((word) => /[\p{L}\p{N}]/u.test(word.text));
    return { group, baseline: middle(text.map(({ top, height }) => top + height)), height: middle(text.map((word) => word.height)) };
  }).sort((a, b) => a.baseline - b.baseline);
  const typical = middle(lines.filter((line) => line.height > 0).map((line) => line.height));
  if (!typical) return outlineWordLines(words);

  const { data, info } = await sharp(bitmap).normalise().toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
  const strokes = new Map<number, Stroke[]>();
  const min = Math.max(12, Math.round(typical * 1.8)), max = Math.round(typical * 10);
  const { width, height } = info;
  function strokesAt(y: number) {
    const found = strokes.get(y);
    if (found) return found;
    if (Date.now() >= deadline) throw new Error("Exercise extraction timed out");
    const result: Stroke[] = [];
    for (let x = 0; x < width;) {
      const start = x;
      while (x < width && data[y * width + x] < 110) x++;
      const length = x - start;
      if (length >= min && length <= max) {
        const center = start + Math.floor(length / 2);
        const firstRow = y === 0 || data[(y - 1) * width + center] >= 110;
        const thin = y + 4 >= height || data[(y + 4) * width + center] >= 110;
        if (firstRow && thin) result.push({ left: start, right: x });
      }
      x++;
    }
    strokes.set(y, result);
    return result;
  }

  let inStem = false;
  for (const { group, baseline, height: glyph } of lines) {
    const head = group[0].text;
    if (/^\d{1,3}[.)]$/u.test(head)) inStem = true;
    if (/^[A-H][.)]$/iu.test(head) || /^[A-H][.)][\p{L}]/iu.test(head)) inStem = false;
    if (!inStem || glyph < 6) continue;
    const margin = Math.floor(Math.max(3, glyph * 0.35));
    for (let y = Math.max(0, baseline - margin); y <= Math.min(height - 1, baseline + margin); y++) {
      for (const { left, right } of strokesAt(y)) {
        const before = group.some((word) => word.left + word.width <= left + 3 && /[\p{L}\p{N}]/u.test(word.text));
        const overlap = group.filter((word) => word.left + 4 < right && word.left + word.width > left + 4);
        if (!before || overlap.some((word) => /[\p{L}\p{N}]/u.test(word.text))) continue;
        for (const word of overlap) group.splice(group.indexOf(word), 1);
        group.push({ text: "___", left, top: y, width: right - left, height: 1, confidence: 99, line: group[0].line });
      }
    }
  }
  return outlineWordLines([...groups.values()].flatMap((group) => group.sort((a, b) => a.left - b.left)));
}

/** pdftotext -layout aligns columns with spaces. Require repeated numbered starts on both sides. */
export function separateExerciseTextColumns(source: string) {
  const lines = source.split("\n");
  const starts = lines.flatMap((line) => [...line.matchAll(/ {5,}(?=\d{1,3}[.)]\s)/gu)].map((hit) => hit.index + hit[0].length));
  const left = lines.filter((line) => /^\s*\d{1,3}[.)]\s/u.test(line)).length;
  if (left < 3 || starts.length < 3) return source;
  const right = middle(starts);
  if (right < 35 || starts.filter((column) => Math.abs(column - right) <= 4).length < 3) return source;
  if (lines.some((line) => line.slice(right - 3, right).trim())) return source;
  return [lines.map((line) => line.slice(0, right - 3).trimEnd()).join("\n").trim(),
    lines.map((line) => line.slice(right - 3).trim()).join("\n").trim()].join("\n\n");
}
