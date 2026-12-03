/** Resolve one HTTP byte range. Ignore unsupported units and multipart requests. */
export function recordingRange(range: string | null, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range?.trim() ?? "");
  if (!match) return null;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  if ((!first && !last) || !Number.isSafeInteger(start) || start >= size || end < start) return false;
  return { start, end };
}
