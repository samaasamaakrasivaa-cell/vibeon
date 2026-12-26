// Разбор содержания заданий (разметка из Разметка_заданий.md) в структуру для показа и проверки.
import { decodeSet, visibleTerms, prefix } from "./wordset";
import type { TaskType } from "./catalog";

export type Seg = { t: "text"; v: string } | { t: "gap"; answers: string[]; hint?: string; options?: string[] };
export type Parsed =
  | { kind: "gaps"; lines: Seg[][]; bank: string[] } // gap, drag, dropdown, errors
  | { kind: "test"; context?: string; qs: { q: string; options: string[]; correct: number[] }[] }
  | { kind: "tf"; items: { s: string; a: "T" | "F" | "NS" }[]; ns: boolean }
  | { kind: "pairs"; pairs: [string, string][] }
  | { kind: "columns"; cols: { name: string; words: string[] }[] }
  | { kind: "words"; items: { word: string; hint: string }[] } // picture, letters, crossword
  | { kind: "sentences"; items: string[][] } // sentence (токены)
  | { kind: "lines"; items: string[] } // textorder, speak, dictation, open
  | { kind: "pairsArrow"; items: { q: string; key?: string; answers: string[] }[] } // transform, translate
  | { kind: "wordset"; items: import("./word-example").LessonEntry[] }
  | { kind: "text"; text: string }
  | { kind: "mark"; lines: MarkTok[][]; targets: number }; // выдели слова: строки из слов и промежутков

/** Слово (или фраза из [скобок]) — можно выделить; target — его нужно найти. Остальное — пробелы и знаки. */
export type MarkTok = { t: "w"; v: string; target: boolean; i: number } | { t: "x"; v: string };

const stripNum = (l: string) => l.replace(/^\s*(\d+[.)]|[a-zA-Zа-яА-Я][)]|[-•*])\s+/, "");
const lines = (c: string) => c.split(/\r?\n/).map((l) => stripNum(l.trim())).filter(Boolean);
const DASH = /\s+[—–-]\s+/;
const alts = (s: string) => s.split("/").map((x) => x.trim()).filter(Boolean);

/** Keep the author's original numbering and spacing when editing one example in the preview. */
export function wordSetExampleFields(content: string) {
  const fields: { start: number; end: number; value: string; prefix: string }[] = [];
  for (const match of content.matchAll(/[^\r\n]+/g)) {
    const raw = match[0];
    const line = stripNum(raw.trim());
    if (!line || !line.split(DASH)[0].trim()) continue;
    const offset = raw.indexOf(line);
    const separators = [...raw.slice(offset).matchAll(new RegExp(DASH.source, "g"))];
    const second = separators[1];
    const end = match.index + raw.length;
    const start = second ? match.index + offset + second.index : end;
    const prefix = second?.[0] ?? " — ";
    fields.push({ start, end, value: content.slice(start + prefix.length, end), prefix });
  }
  return fields;
}

export function splitTestContent(content: string) {
  const blocks = content.split(/\n\s*\n/).map((block) => block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)).filter((block) => block.length);
  const first = blocks[0];
  // A standalone italic line before the questions is context, not a question or answer.
  const context = blocks.length > 1 && first?.length === 1 ? /^\*([^*]+)\*$/.exec(first[0])?.[1].trim() : undefined;
  return { context, blocks: context ? blocks.slice(1) : blocks };
}

/** Строка с [ответами](подсказкой). Для выбора из списка — варианты со *. */
export function parseGapLine(line: string, kind: "gap" | "dropdown" | "errors"): Seg[] {
  const out: Seg[] = [];
  const re = /\[([^\]]+)\](?:\(([^)]*)\))?/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (m.index > last) out.push({ t: "text", v: line.slice(last, m.index) });
    const raw = m[1].replace(/✓/g, "*").replace(/\|/g, "/");
    const parts = alts(raw);
    if (kind === "gap") {
      out.push({ t: "gap", answers: parts.map((p) => p.replace(/\*$/, "").trim()), hint: m[2]?.trim() || undefined });
    } else {
      const options = parts.map((p) => p.replace(/\*$/, "").trim());
      let answers = parts.filter((p) => p.endsWith("*")).map((p) => p.replace(/\*$/, "").trim());
      if (kind === "errors" && answers.length === 0 && options.length === 2) answers = [options[1]]; // [неверно|верно]
      if (kind === "dropdown" && answers.length === 0) answers = [options[0]];
      out.push({ t: "gap", answers, options, hint: m[2]?.trim() || undefined });
    }
    last = re.lastIndex;
  }
  if (last < line.length) out.push({ t: "text", v: line.slice(last) });
  return out;
}

export function parse(type: TaskType, content: string): Parsed {
  const c = content ?? "";
  switch (type) {
    case "gap":
    case "drag":
    case "dropdown":
    case "errors": {
      const k = type === "dropdown" ? "dropdown" : type === "errors" ? "errors" : "gap";
      const ls = lines(c).map((l) => parseGapLine(l, k));
      const bank = ls.flat().flatMap((s) => (s.t === "gap" ? [s.answers[0]] : [])).filter(Boolean);
      return { kind: "gaps", lines: ls, bank };
    }
    case "test": {
      const { context, blocks } = splitTestContent(c);
      return {
        kind: "test", context,
        qs: blocks.map((b) => {
          const [q, ...opts] = b;
          const correct = opts.map((o, i) => (/[*✓]\s*$/.test(o) ? i : -1)).filter((i) => i >= 0);
          return { q: stripNum(q), options: opts.map((o) => stripNum(o).replace(/\s*[*✓]\s*$/, "")), correct: correct.length ? correct : [0] };
        }),
      };
    }
    case "tf": {
      const items = lines(c).map((l) => {
        const m = /^(.*?)\s*[—–-]\s*(T|F|NS|NG|True|False|Not stated|Not given)\s*$/i.exec(l);
        const a = (m?.[2] ?? "T").toUpperCase();
        return { s: m?.[1] ?? l, a: (a.startsWith("N") ? "NS" : a.startsWith("F") ? "F" : "T") as "T" | "F" | "NS" };
      });
      return { kind: "tf", items, ns: items.some((i) => i.a === "NS") };
    }
    case "pairs":
      return { kind: "pairs", pairs: lines(c).map((l) => l.split(DASH)).filter((p) => p.length >= 2).map((p) => [p[0].trim(), p.slice(1).join(" — ").trim()] as [string, string]) };
    case "columns":
      return {
        kind: "columns",
        cols: lines(c).map((l) => {
          const i = l.indexOf(":");
          return i < 0 ? { name: l, words: [] } : { name: l.slice(0, i).trim(), words: l.slice(i + 1).split(",").map((w) => w.trim()).filter(Boolean) };
        }).filter((x) => x.words.length),
      };
    case "picture":
    case "letters":
    case "crossword":
      return { kind: "words", items: lines(c).map((l) => { const [w, ...h] = l.split(DASH); return { word: w.trim(), hint: h.join(" — ").trim() }; }).filter((x) => x.word) };
    case "sentence":
      return { kind: "sentences", items: lines(c).map((l) => l.split(/\s+/).map((w) => w.replace(/_/g, " ")).filter(Boolean)) };
    case "vocab": {
      const ls = lines(c);
      return { kind: "lines", items: ls.length === 1 && ls[0].includes(",") ? ls[0].split(",").map((x) => x.trim()).filter(Boolean) : ls };
    }
    case "textorder":
    case "speak":
    case "dictation":
    case "open":
      return { kind: "lines", items: lines(c) };
    case "transform":
    case "translate":
      return {
        kind: "pairsArrow",
        items: lines(c).map((l) => {
          const [left, right = ""] = l.split(/\s*(?:→|->)\s*/);
          const [q, key] = left.split(/\s*\|\s*/);
          return { q: q.trim(), key: key?.trim() || undefined, answers: alts(right) };
        }),
      };
    case "wordset":
      if (c.startsWith(prefix)) {
        const data = decodeSet(c);
        return {kind:"wordset",items:data ? visibleTerms(data) : []};
      }
      return {
        kind: "wordset",
        items: lines(c).map((l) => { const [word = "", tr = "", ...ex] = l.split(DASH); return { word: word.trim(), tr: tr.trim(), ex: ex.join(" — ").trim() }; }).filter((x) => x.word),
      };
    case "mark": {
      let i = 0, targets = 0;
      const plain = c.replace(/\*\*|__|==|\{\/?\w*\}/g, "").replace(/(^|\s)\*(\S)/g, "$1$2").replace(/(\S)\*(?=\s|$|[.,!?;:])/g, "$1");
      const out = plain.split(/\r?\n/).map((line) => {
        const toks: MarkTok[] = [];
        for (const part of line.split(/(\[[^\]]+\])/)) {
          if (!part) continue;
          if (/^\[[^\]]+\]$/.test(part)) { toks.push({ t: "w", v: part.slice(1, -1).trim(), target: true, i: i++ }); targets++; continue; }
          for (const w of part.split(/([\p{L}\p{N}’'][\p{L}\p{N}’'-]*)/u)) {
            if (!w) continue;
            if (/^[\p{L}\p{N}’']/u.test(w)) toks.push({ t: "w", v: w, target: false, i: i++ }); else toks.push({ t: "x", v: w });
          }
        }
        return toks;
      });
      return { kind: "mark", lines: out, targets };
    }
    default:
      return { kind: "text", text: c };
  }
}

// ───────── Проверка ─────────

/** Без регистра и знаков препинания: «It's raining.» = «it's raining»; дефис — как пробел. Апостроф в словах остаётся. */
export const norm = (s: string) =>
  s.toLowerCase().replace(/[’‘`´]/g, "'").replace(/[-‐–—]/g, " ").replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .replace(/(^|\s)'+|'+(?=\s|$)/g, "$1").replace(/\s+/g, " ").trim();

// краткие и полные формы — одно и то же: can't = cannot = can not, I'm = I am, they've = they have…
const SHORT: [RegExp, string][] = [
  [/\bcan't\b/g, "cannot"], [/\bwon't\b/g, "will not"], [/\bshan't\b/g, "shall not"], [/\bain't\b/g, "is not"],
  [/n't\b/g, " not"], [/'m\b/g, " am"], [/'re\b/g, " are"], [/'ve\b/g, " have"], [/'ll\b/g, " will"], [/\bcan not\b/g, "cannot"],
];
/** Все прочтения ответа: 's — is / has (или притяжательное), 'd — would / had. */
function forms(s: string) {
  let x = norm(s);
  for (const [re, to] of SHORT) x = x.replace(re, to);
  let acc = [""];
  for (const w of x.replace(/\s+/g, " ").trim().split(" ")) {
    const m = /^(.+)'([sd])$/.exec(w);
    const vs = m ? [w, ...(m[2] === "s" ? [`${m[1]} is`, `${m[1]} has`] : [`${m[1]} would`, `${m[1]} had`])] : [w];
    acc = acc.flatMap((a) => vs.map((v) => (a ? `${a} ${v}` : v))).slice(0, 64);
  }
  return acc;
}

/** Ответ верный, если совпадает с одним из вариантов (через «/» в задании) — без учёта регистра, знаков препинания и кратких форм. */
export const same = (a: string, answers: string[]) => {
  const fa = new Set(forms(a));
  return answers.some((x) => forms(x).some((f) => fa.has(f)));
};

/** Расстояние Левенштейна — для диктанта («орфография»). */
export function lev(a: string, b: string) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}

/** exact — точно; spelling — ошибки в написании (≤ 15 % символов); wrong — не совпало. */
export function dictationGrade(input: string, answer: string): "exact" | "spelling" | "wrong" {
  const a = norm(input), b = norm(answer);
  if (a === b) return "exact";
  return lev(a, b) <= Math.max(1, Math.round(b.length * 0.15)) ? "spelling" : "wrong";
}

/** Детерминированное перемешивание (одинаковое на сервере и в браузере). */
export function shuffle<T>(arr: T[], seed: string): T[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  // не оставляем порядок совпадающим с правильным, если элементов больше одного
  if (a.length > 1 && a.every((x, i) => x === arr[i])) a.push(a.shift()!);
  return a;
}

// ───────── Кроссворд ─────────

export type CwWord = { word: string; clue: string; row: number; col: number; across: boolean; n: number };
export type Crossword = { rows: number; cols: number; words: CwWord[]; grid: (string | null)[][] };

/** Простая раскладка: каждое слово пытаемся пересечь с уже размещёнными. */
export function buildCrossword(items: { word: string; hint: string }[]): Crossword {
  const list = items.map((x) => ({ word: x.word.toUpperCase().replace(/[^A-Z]/g, ""), clue: x.hint })).filter((x) => x.word.length > 1).sort((a, b) => b.word.length - a.word.length);
  const cells = new Map<string, string>();
  const placed: Omit<CwWord, "n">[] = [];
  const key = (r: number, c: number) => `${r},${c}`;
  const fits = (w: string, r: number, c: number, across: boolean) => {
    let crosses = 0;
    for (let i = 0; i < w.length; i++) {
      const rr = across ? r : r + i, cc = across ? c + i : c;
      const v = cells.get(key(rr, cc));
      if (v && v !== w[i]) return -1;
      if (v) crosses++;
      else {
        // соседи сбоку не должны касаться
        const n1 = across ? cells.get(key(rr - 1, cc)) : cells.get(key(rr, cc - 1));
        const n2 = across ? cells.get(key(rr + 1, cc)) : cells.get(key(rr, cc + 1));
        if (n1 || n2) return -1;
      }
    }
    const before = across ? cells.get(key(r, c - 1)) : cells.get(key(r - 1, c));
    const after = across ? cells.get(key(r, c + w.length)) : cells.get(key(r + w.length, c));
    if (before || after) return -1;
    return crosses;
  };
  const put = (w: string, clue: string, r: number, c: number, across: boolean) => {
    for (let i = 0; i < w.length; i++) cells.set(key(across ? r : r + i, across ? c + i : c), w[i]);
    placed.push({ word: w, clue, row: r, col: c, across });
  };
  for (const [idx, it] of list.entries()) {
    if (idx === 0) { put(it.word, it.clue, 0, 0, true); continue; }
    let best: { r: number; c: number; across: boolean; score: number } | null = null;
    for (const p of placed)
      for (let i = 0; i < p.word.length; i++)
        for (let j = 0; j < it.word.length; j++) {
          if (p.word[i] !== it.word[j]) continue;
          const across = !p.across;
          const r = p.across ? p.row - j : p.row + i;
          const c = p.across ? p.col + i : p.col - j;
          const s = fits(it.word, r, c, across);
          if (s > 0 && (!best || s > best.score)) best = { r, c, across, score: s };
        }
    if (best) put(it.word, it.clue, best.r, best.c, best.across);
    else {
      // не пересеклось — ставим ниже отдельной строкой
      const maxR = Math.max(...placed.map((p) => (p.across ? p.row : p.row + p.word.length - 1)));
      put(it.word, it.clue, maxR + 2, 0, true);
    }
  }
  const minR = Math.min(...placed.map((p) => p.row)), minC = Math.min(...placed.map((p) => p.col));
  const norm2 = placed.map((p) => ({ ...p, row: p.row - minR, col: p.col - minC }));
  const rows = Math.max(...norm2.map((p) => (p.across ? p.row + 1 : p.row + p.word.length)));
  const cols = Math.max(...norm2.map((p) => (p.across ? p.col + p.word.length : p.col + 1)));
  const grid: (string | null)[][] = Array.from({ length: rows }, () => Array(cols).fill(null));
  for (const p of norm2) for (let i = 0; i < p.word.length; i++) grid[p.across ? p.row : p.row + i][p.across ? p.col + i : p.col] = p.word[i];
  // нумерация по положению первой клетки
  const starts = [...new Set(norm2.map((p) => p.row * 1000 + p.col))].sort((a, b) => a - b);
  const words = norm2.map((p) => ({ ...p, n: starts.indexOf(p.row * 1000 + p.col) + 1 }));
  return { rows, cols, words, grid };
}

/** Делит строки на серии по N (для «Заполни пропуски» с банком слов). */
export function series<T>(arr: T[], size?: number) {
  if (!size || size <= 0 || arr.length <= size) return [arr];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/** Только адреса плееров можно открывать во фрейме. Страница сайта остаётся ссылкой. */
export type VideoSource = {
  kind: "file" | "iframe" | "external";
  src: string;
  host?: "youtube" | "rutube" | "vk" | "drive" | "vimeo";
  timing: "clip" | "start" | "manual";
};

export function videoEmbed(value: string, clip?: { start?: number; end?: number }): VideoSource | null {
  const src = value.trim();
  const local = src.startsWith("/api/files/");
  if (!local && !/^https?:\/\//i.test(src)) return null;
  let url: URL;
  try { url = local ? new URL(src, "https://local.invalid") : new URL(src); }
  catch { return null; }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
  const host = url.hostname.replace(/^(www|m)\./, "");
  const path = url.pathname;
  if (local && !path.startsWith("/api/files/")) return null;
  const params = url.searchParams;
  const start = clip?.start && clip.start > 0 ? Math.round(clip.start) : 0;
  const end = clip?.end && clip.end > start ? Math.round(clip.end) : 0;
  if (local || /\.(mp4|webm|mov|m4v)$/i.test(path)) {
    const fragment = start || end ? `#t=${start}${end ? `,${end}` : ""}` : "";
    return { kind: "file", timing: "clip", src: fragment ? src.split("#")[0] + fragment : src };
  }
  if (["youtu.be", "youtube.com", "youtube-nocookie.com"].includes(host)) {
    const id = host === "youtu.be" ? path.split("/")[1]
      : path === "/watch" ? params.get("v") : /^\/(?:shorts|embed|live)\/([\w-]+)/.exec(path)?.[1];
    if (id && /^[\w-]{11}$/.test(id)) {
      const query = new URLSearchParams({ rel: "0" });
      if (start) query.set("start", String(start));
      if (end) query.set("end", String(end));
      return { kind: "iframe", host: "youtube", timing: "clip", src: `https://www.youtube-nocookie.com/embed/${id}?${query}` };
    }
  }
  if (host === "rutube.ru") {
    const id = /^\/(?:video(?:\/private)?|play\/embed)\/([\w-]+)\/?$/.exec(path)?.[1];
    if (id) {
      const player = new URL(`https://rutube.ru/play/embed/${id}`);
      const access = params.get("p");
      if (access) player.searchParams.set("p", access);
      if (start) player.searchParams.set("t", String(start));
      if (end) player.searchParams.set("stopTime", String(end));
      return { kind: "iframe", host: "rutube", timing: "clip", src: player.href };
    }
  }
  if (/^vk(?:video)?\.(?:com|ru)$/.test(host)) {
    const video = /^\/video(-?\d+)_(\d+)\/?$/.exec(path);
    const player = new URL("https://vk.com/video_ext.php");
    if (video) {
      player.searchParams.set("oid", video[1]);
      player.searchParams.set("id", video[2]);
      player.searchParams.set("hd", "2");
    } else if (path === "/video_ext.php" && /^-?\d+$/.test(params.get("oid") ?? "") && /^\d+$/.test(params.get("id") ?? "")) {
      player.search = url.search;
      player.searchParams.delete("autoplay");
    } else return { kind: "external", timing: "manual", src };
    if (start) player.searchParams.set("t", `${Math.floor(start / 60)}m${start % 60}s`);
    return { kind: "iframe", host: "vk", timing: "start", src: player.href };
  }
  if (host === "drive.google.com") {
    const id = /^\/file\/d\/([\w-]+)/.exec(path)?.[1] ?? params.get("id");
    if (id && /^[\w-]+$/.test(id)) {
      const player = new URL(`https://drive.google.com/file/d/${id}/preview`);
      const key = params.get("resourcekey");
      if (key) player.searchParams.set("resourcekey", key);
      return { kind: "iframe", host: "drive", timing: "manual", src: player.href };
    }
  }
  if (host === "player.vimeo.com" && /^\/video\/\d+\/?$/.test(path)) {
    url.searchParams.delete("autoplay");
    return { kind: "iframe", host: "vimeo", timing: "manual", src: url.href };
  }
  return { kind: "external", timing: "manual", src };
}
/** 754 → «12:34», 3754 → «1:02:34». */
export const fmtTime = (x: number) => { const h = Math.floor(x / 3600), m = Math.floor((x % 3600) / 60), s = Math.floor(x % 60); return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s).padStart(2, "0")}`; };
/** «12:34», «1:02:34» или число секунд → секунды. */
export const parseTime = (v: string) => { const p = v.trim().split(":").map(Number); if (p.some((x) => !Number.isFinite(x))) return NaN; return p.reduce((a, x) => a * 60 + x, 0); };
