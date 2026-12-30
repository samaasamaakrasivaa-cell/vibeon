// One item per line. Commas and colons in either list are ordinary text.
export function columnLists(content: string) {
  const [names, ...items] = content.replace(/\r\n?/g, "\n").split(/^[ \t]*---[ \t]*$/m);
  return {
    names: names.replace(/\n$/, ""),
    items: items.join("\n---\n").replace(/^\n/, ""),
    separated: items.length === 1,
  };
}

export function freeColumns(content: string) {
  const lists = columnLists(content);
  const lines = (value: string) =>
    value
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean);
  const names = lines(lists.names),
    items = lines(lists.items);
  if (
    !lists.separated ||
    !names.length ||
    items.length > 1000 ||
    new Set(names.map((name) => name.normalize().toLowerCase())).size !== names.length
  )
    return null;
  return { names, items };
}

export type Layout = NonNullable<ReturnType<typeof freeColumns>>;
export type Placement = {
  targets: number[];
  own: { text: string; to: number }[];
  draft: string;
  finished: boolean;
};
export const maxOwn = 40;
export const maxText = 240;
export function emptyPlacement(layout: Layout): Placement {
  return { targets: layout.items.map(() => -1), own: [], draft: "", finished: false };
}
export function ready(p: Placement) {
  return (
    !p.draft.trim() && p.targets.every((i) => i >= 0) && (p.targets.length > 0 || p.own.some((item) => item.to >= 0))
  );
}
export function validPlacement(layout: Layout, input: unknown): input is Placement {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const p = input as Placement;
  const target = (n: number) => Number.isInteger(n) && n >= -1 && n < layout.names.length;
  const text = (v: unknown): v is string => typeof v === "string" && v.length <= maxText && !/[\r\n\0]/.test(v);
  return (
    Object.keys(p).length === 4 &&
    typeof p.finished === "boolean" &&
    text(p.draft) &&
    Array.isArray(p.targets) &&
    p.targets.length === layout.items.length &&
    p.targets.every(target) &&
    Array.isArray(p.own) &&
    p.own.length <= maxOwn &&
    p.own.every(
      (x) => x && typeof x === "object" && Object.keys(x).length === 2 && text(x.text) && x.text.trim() && target(x.to),
    ) &&
    (!p.finished || ready(p)) &&
    JSON.stringify(p).length <= 20000
  );
}

export const isFreeSort = (type?: string) => type === "freecolumns" || type === "freerank";
export type Ranking = { order: number[]; finished: boolean };
export const rankItems = (content: string) =>
  content
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
export function validRanking(count: number, input: unknown): input is Ranking {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const r = input as Ranking;
  return (
    count >= 2 &&
    count <= 1000 &&
    Object.keys(r).length === 2 &&
    typeof r.finished === "boolean" &&
    Array.isArray(r.order) &&
    r.order.length === count &&
    new Set(r.order).size === count &&
    r.order.every((i) => Number.isInteger(i) && i >= 0 && i < count)
  );
}

export function validSort(task: { type: string; content: string }, input: unknown): input is Ranking | Placement {
  if (task.type === "freerank") return validRanking(rankItems(task.content).length, input);
  const layout = freeColumns(task.content);
  return task.type === "freecolumns" && !!layout && validPlacement(layout, input);
}
