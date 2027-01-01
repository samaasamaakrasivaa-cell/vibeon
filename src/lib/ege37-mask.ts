import { scrubWithMap } from "./ai/check-core";
import { quoteIndex37, type scope37 } from "./ege37";

// Keep UTF-16 offsets inside scrubWithMap. Only expose code-point ranges within the masked fragment.
export function mask37(fragment: string, names: (string | null)[], scope: ReturnType<typeof scope37>) {
  const mapping = scrubWithMap(fragment, names);
  const ranges = scope.words.filter((w) => !w.n);
  const excluded: { start: number; end: number }[] = [];
  if (ranges.length) {
    let raw = 0,
      masked = 0,
      i = 0,
      utf = 0;
    const offsets = [0];
    for (const c of fragment) {
      raw += c.length;
      offsets.push(raw);
    }
    for (const c of mapping.text) {
      const from = mapping.toOrig(utf);
      utf += c.length;
      const to = mapping.toOrig(utf, true);
      while (i < ranges.length && offsets[ranges[i].end] <= from) i++;
      if (i < ranges.length && offsets[ranges[i].start] < to) {
        const previous = excluded.at(-1);
        if (previous?.end === masked) previous.end++;
        else excluded.push({ start: masked, end: masked + 1 });
      }
      masked++;
    }
  }
  function restore(finding: { quote: string; occurrence?: number }) {
    const i = quoteIndex37(mapping.text, finding.quote, finding.occurrence);
    const start = mapping.toOrig(i);
    const raw = fragment.slice(start, mapping.toOrig(i + finding.quote.length, true));
    if (scrubWithMap(raw, names).text !== finding.quote) throw Error("partial placeholder");
    let occurrence = 1;
    for (let j = fragment.indexOf(raw); j >= 0 && j < start; j = fragment.indexOf(raw, j + 1)) occurrence++;
    finding.occurrence = occurrence;
    finding.quote = raw;
  }
  return { text: mapping.text, excluded, restore };
}
