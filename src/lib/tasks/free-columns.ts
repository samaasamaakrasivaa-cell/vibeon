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
  draft: { to: number; index: number | null; text: string } | null;
  finished: boolean;
};
export const maxOwn = 40;
export const maxText = 240;
const text = (v: unknown): v is string => typeof v === "string" && v.length <= maxText && !/[\r\n\0]/.test(v);
export function emptyPlacement(layout: Layout): Placement {
  return { targets: layout.items.map(() => -1), own: [], draft: null, finished: false };
}
export function ready(p: Placement) {
  return !p.draft && p.targets.every((i) => i >= 0) && (p.targets.length > 0 || p.own.some((item) => item.to >= 0));
}
export function validPlacement(layout: Layout, input: unknown): input is Placement {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const p = input as Placement;
  const target = (n: number) => Number.isInteger(n) && n >= -1 && n < layout.names.length;

  return (
    Object.keys(p).length === 4 &&
    typeof p.finished === "boolean" &&
    Array.isArray(p.targets) &&
    p.targets.length === layout.items.length &&
    p.targets.every(target) &&
    Array.isArray(p.own) &&
    p.own.length <= maxOwn &&
    p.own.every(
      (x) => x && typeof x === "object" && Object.keys(x).length === 2 && text(x.text) && x.text.trim() && target(x.to),
    ) &&
    (p.draft === null ||
      (typeof p.draft === "object" &&
        !Array.isArray(p.draft) &&
        Object.keys(p.draft).length === 3 &&
        text(p.draft.text) &&
        target(p.draft.to) &&
        (p.draft.index === null
          ? p.draft.to >= 0 && p.own.length < maxOwn
          : Number.isInteger(p.draft.index) && p.own[p.draft.index]?.to === p.draft.to))) &&
    (!p.finished || ready(p)) &&
    JSON.stringify(p).length <= 20000
  );
}

export const isFreeSort = (type?: string) => type === "freecolumns" || type === "freerank";
export type Ranking = {
  order: number[];
  own: string[];
  draft: { index: number | null; text: string } | null;
  finished: boolean;
};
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
    Object.keys(r).length === 4 &&
    Array.isArray(r.own) &&
    r.own.length <= maxOwn &&
    r.own.every((v) => text(v) && v.trim()) &&
    (r.draft === null ||
      (!r.finished &&
        typeof r.draft === "object" &&
        !Array.isArray(r.draft) &&
        Object.keys(r.draft).length === 2 &&
        text(r.draft.text) &&
        (r.draft.index === null
          ? r.own.length < maxOwn
          : Number.isInteger(r.draft.index) && r.draft.index >= 0 && r.draft.index < r.own.length))) &&
    typeof r.finished === "boolean" &&
    Array.isArray(r.order) &&
    r.order.length === count + r.own.length &&
    new Set(r.order).size === r.order.length &&
    r.order.every((i) => Number.isInteger(i) && i >= 0 && i < r.order.length) &&
    JSON.stringify(r).length <= 20000
  );
}

export function validSort(task: { type: string; content: string }, input: unknown): input is Ranking | Placement {
  if (task.type === "freerank") return validRanking(rankItems(task.content).length, input);
  const layout = freeColumns(task.content);
  return task.type === "freecolumns" && !!layout && validPlacement(layout, input);
}
