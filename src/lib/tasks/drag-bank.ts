// The persisted gap values are words, not bank indices. Rebuild occupied tiles
// per series, as a multiset, so existing saved answers need no migration.
export function occupiedDragTiles(bank: readonly string[], values: readonly string[]): Set<number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const occupied = new Set<number>();
  bank.forEach((word, index) => {
    const count = counts.get(word) ?? 0;
    if (count > 0) {
      occupied.add(index);
      counts.set(word, count - 1);
    }
  });
  return occupied;
}

export type GapDragTile = { taskId: string; series: number; index: number; word: string };
export const GAP_DRAG_TILE_TYPE = "application/x-vibeon-gap-tile";

export function availableDragWord(tile: GapDragTile | null, taskId: string, series: number, bank: readonly string[], occupied: ReadonlySet<number>): string | undefined {
  if (!tile || tile.taskId !== taskId || tile.series !== series ||
      !Number.isInteger(tile.index) || tile.index < 0 || tile.index >= bank.length ||
      tile.word !== bank[tile.index] || occupied.has(tile.index)) return undefined;
  return bank[tile.index];
}

export function parseGapDragTile(data: string): GapDragTile | null {
  try {
    const value = JSON.parse(data);
    return value && typeof value.taskId === "string" && typeof value.series === "number" &&
      typeof value.index === "number" && typeof value.word === "string" ? value : null;
  } catch {
    return null;
  }
}
