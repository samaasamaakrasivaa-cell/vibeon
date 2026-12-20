type Fragment = { text: string; changed: boolean };

// Keep the two original strings intact, including punctuation, indentation and
// line breaks. Only the learner's own wording is compared, never the answer key.
export function compareWriting(before: string, after: string) {
  const tokens = (s: string) => s.match(/[\p{L}\p{M}\p{N}]+|\s+|[^\s]/gu) ?? [];
  const a = tokens(before), b = tokens(after);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const old: Fragment[] = [], current: Fragment[] = [];
  function push(out: Fragment[], text: string, changed: boolean) {
    if (!text) return;
    const tail = out.at(-1);
    if (tail?.changed === changed) tail.text += text;
    else out.push({ text, changed });
  }
  function same(text: string) { push(old, text, false); push(current, text, false); }
  same(a.slice(0, start).join(""));
  const n = endA - start, m = endB - start;
  // Bound memory on long essays. In large rewrites mark just the middle block.
  if (!n || !m || (n + 1) * (m + 1) > 1_000_000) {
    push(old, a.slice(start, endA).join(""), true);
    push(current, b.slice(start, endB).join(""), true);
  } else {
    const length = new Uint16Array((n + 1) * (m + 1));
    const at = (i: number, j: number) => i * (m + 1) + j;
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      length[at(i, j)] = a[start+i] === b[start+j] ? length[at(i+1, j+1)] + 1 :
        Math.max(length[at(i+1, j)], length[at(i, j+1)]);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start+i] === b[start+j]) { same(a[start+i++]); j++; }
      else if (j === m || i < n && length[at(i+1, j)] >= length[at(i, j+1)]) push(old, a[start+i++], true);
      else push(current, b[start+j++], true);
    }
  }
  same(a.slice(endA).join(""));
  return { old, current };
}
