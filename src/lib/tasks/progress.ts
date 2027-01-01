// «Дорожка» выполнения задания: по пункту на вопрос/пропуск/строку — верно, ошибка, ещё не сделано, сделано (без автопроверки).
// Считается по ответу ученика так же, как проверяют сами задания (TaskView), — для учителя в групповом уроке.
import { rankItems, validRanking, freeColumns, validPlacement, emptyPlacement } from "./free-columns";
import { materialWriting } from "@/lib/tasks/image-answer";
import { hasHighlight, requiredHighlight } from "./homework-shape";
import type { TaskOptions, TaskType } from "./catalog";
import { legacyGapCheck, typedGap, typedGapMatches } from "./gap-result";
import { buildCrossword, dictationGrade, parse, same, type Seg } from "./parse";

export type Step = "ok" | "bad" | "todo" | "done";
type P = Record<string, unknown>;
const rec = <T,>(x: unknown) => ((x && typeof x === "object" ? x : {}) as Record<string, T>);
const filled = (v: unknown) => typeof v === "string" ? !!v.trim() : v != null;

/** Ученик уже проверил ответ (кнопка «Проверить» или режим «проверять сразу») — только тогда показываем верно/ошибка. */
export const isFinal = (task: { options: TaskOptions }, a: P | undefined) => task.options.checkMode === "instant" || !!a?.checked;

/** Ученик ошибался по пути: у поля была неверная попытка (красная точка) — даже если потом исправил.
 *  В тестах и True/False попыток по полям нет — там считаем, что ответ меняли после проверки (2+ нажатия). */
export function hadWrongTry(task: { type: string }, a: P | undefined): boolean {
  const h = a?.hist as Record<string, { ok?: boolean }[]> | undefined;
  if (h && Object.values(h).some((xs) => Array.isArray(xs) && xs.some((x) => x && x.ok === false))) return true;
  const tr = a?.tries as Record<string, number> | undefined;
  return (task.type === "test" || task.type === "tf") && !!tr && Object.values(tr).some((n) => Number(n) >= 2);
}

/** null — у задания нет ответа ученика. До проверки ответы — «сделано», без верно/ошибка: ученик ещё может передумать. */
export function progressOf(task: { id: string; type: TaskType; content: string; options: TaskOptions }, a: P | undefined): Step[] | null {
  if (task.type === "freerank") {
    const order = a?.place;
    const hasOrder = validRanking(rankItems(task.content).length, order);
    return [hasOrder ? "done" : "todo", hasOrder && order.finished ? "done" : "todo"];
  }
  if (task.type === "freecolumns") {
    const layout = freeColumns(task.content);
    if (!layout) return null;
    const p = validPlacement(layout, a?.place) ? a.place : emptyPlacement(layout);
    return [...p.targets.map<Step>(to => to < 0 ? "todo" : "done"), p.finished ? "done" : "todo"];
  }
  if (materialWriting(task)) {
    const steps: Step[] = [];
    if (requiredHighlight(task)) steps.push(hasHighlight(a?.sel) ? "done" : "todo");
    const value = rec<string>(a?.val)["0"];
    steps.push(typeof value === "string" && value.trim() ? "done" : "todo");
    return steps;
  }
  const st = rawProgress(task, a);
  if (!st || isFinal(task, a)) return st;
  return st.map((x) => (x === "ok" || x === "bad" ? "done" : x));
}

function rawProgress(task: { id: string; type: TaskType; content: string; options: TaskOptions }, a: P | undefined): Step[] | null {
  const p = parse(task.type, task.content);
  const ans = a ?? {};
  switch (task.type) {
    case "gap": case "drag": case "dropdown": {
      if (p.kind !== "gaps") return null;
      const val = rec<string>(ans.val), out: Step[] = [];
      p.lines.forEach((l, li) => l.forEach((s, si) => {
        if (s.t !== "gap") return;
        const k = `${li}:${si}`, v = val[k];
        if (!filled(v)) return out.push("todo");
        const ok = typedGap(task) ? typedGapMatches(v, s.answers, legacyGapCheck(task, ans, k)) : same(v, s.answers);
        out.push(ok ? "ok" : "bad");
      }));
      return out;
    }
    case "errors": {
      if (p.kind !== "gaps") return null;
      const found = rec<boolean>(ans.found), fix = rec<string>(ans.fix);
      return p.lines.map((l, i) => {
        const g = l.find((s) => s.t === "gap") as Extract<Seg, { t: "gap" }> | undefined;
        if (!g) return found[i] ? "bad" : "todo"; // строка без ошибки
        if (!found[i] && !filled(fix[i])) return "todo";
        return same(fix[i] ?? "", g.answers) ? "ok" : filled(fix[i]) ? "bad" : "todo";
      });
    }
    case "test": {
      if (p.kind !== "test") return null;
      const sel = rec<number[]>(ans.ans);
      return p.qs.map((q, i) => (!sel[i]?.length ? "todo" : [...sel[i]].sort().join() === [...q.correct].sort().join() ? "ok" : "bad"));
    }
    case "tf": {
      if (p.kind !== "tf") return null;
      const sel = rec<string>(ans.ans);
      return p.items.map((it, i) => (!sel[i] ? "todo" : sel[i] === it.a ? "ok" : "bad"));
    }
    case "pairs": {
      if (p.kind !== "pairs") return null;
      const link = rec<number>(ans.link);
      return p.pairs.map((_, i) => (link[i] === undefined ? "todo" : link[i] === i ? "ok" : "bad"));
    }
    case "columns": case "picture": {
      const buckets = p.kind === "columns" ? p.cols.map((c) => c.words) : p.kind === "words" ? p.items.map((x) => [x.word]) : null;
      if (!buckets) return null;
      const place = rec<number>(ans.place);
      return buckets.flatMap((ws, bi) => ws.map((w) => (place[w] === undefined ? "todo" : place[w] === bi ? "ok" : "bad")));
    }
    case "sentence": case "letters": {
      const items = p.kind === "sentences" ? p.items : p.kind === "words" ? p.items.map((x) => x.word.split("")) : null;
      if (!items) return null;
      const built = rec<number[]>(ans.built), letters = task.type === "letters";
      return items.map((toks, i) => {
        const b = built[i] ?? [];
        if (b.length < toks.length) return "todo";
        const got = b.map((k) => toks[k]).join(letters ? "" : " ");
        return (letters ? got.toLowerCase() === toks.join("").toLowerCase() : same(got, [toks.join(" ")])) ? "ok" : "bad";
      });
    }
    case "textorder": {
      if (p.kind !== "lines") return null;
      const fixed = new Set((task.options.fixed ?? []).filter((i) => i < p.items.length));
      const free = p.items.map((_, i) => i).filter((i) => !fixed.has(i));
      if (!Array.isArray(ans.ord)) return free.map(() => "todo");
      const saved = (ans.ord as number[]).filter((v) => free.includes(v));
      const order = [...saved, ...free.filter((v) => !saved.includes(v))];
      return free.map((pos, k) => (order[k] === pos ? "ok" : "bad"));
    }
    case "transform": case "translate": {
      if (p.kind !== "pairsArrow") return null;
      const val = rec<string>(ans.val);
      return p.items.map((it, i) => !filled(val[i]) ? "todo" : !it.answers.length ? "done" : same(val[i], it.answers) ? "ok" : "bad");
    }
    case "dictation": {
      if (p.kind !== "lines") return null;
      const val = rec<string>(ans.val);
      return p.items.map((x, i) => (!filled(val[i]) ? "todo" : dictationGrade(val[i], x) === "exact" ? "ok" : "bad"));
    }
    case "crossword": {
      if (p.kind !== "words" || !p.items.length) return null;
      const cw = buildCrossword(p.items), cell = rec<string>(ans.cell);
      return cw.words.map((w) => {
        const got = w.word.split("").map((_, i) => (cell[`${w.across ? w.row : w.row + i},${w.across ? w.col + i : w.col}`] ?? "").toUpperCase());
        if (got.some((c) => !c)) return "todo";
        return got.join("") === w.word ? "ok" : "bad";
      });
    }
    // без автопроверки — «сделано / не сделано»
    case "open": {
      if (p.kind !== "lines") return null;
      const val = rec<string>(ans.val);
      return p.items.map((_, i) => (filled(val[i]) ? "done" : "todo"));
    }
    case "essay": return [filled(ans.text) ? "done" : "todo"];
    case "image": {
      if (task.options.answer !== true || !task.options.images?.length) return null;
      const val = rec<string>(ans.val);
      return task.options.images.map((_, i) => (filled(val[i]) ? "done" : "todo"));
    }
    case "speak": if (task.options.aiTalk) return [ans.talkFinished ? "done" : "todo"];
    case "record": return [ans.recording || ans.rec ? "done" : "todo"];
    case "mark": return [Object.values(rec<boolean>(ans.sel)).some(Boolean) ? "done" : "todo"];
    case "text": return task.options.markable ? [Object.values(rec<boolean>(ans.sel)).some(Boolean) ? "done" : "todo"] : null; // текст с выделением слов
    default: return null;
  }
}

/** Кратко: сколько верно / сколько всего, есть ли ошибки, закончено ли. */
export const summary = (s: Step[]) => ({ ok: s.filter((x) => x === "ok" || x === "done").length, bad: s.filter((x) => x === "bad").length, total: s.length, done: s.length > 0 && s.every((x) => x !== "todo") });

