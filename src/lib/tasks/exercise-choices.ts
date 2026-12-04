import { EXERCISE_TEXT_LIMIT, EXERCISE_UNREADABLE, type ExerciseDraft } from "./exercise-attachment";
import { norm } from "./parse";

const letters = "ABCDEFGH";
const keySection = /^[ \t]*(?:answer[ \t]+key|ключ|ответы)[ \t]*[:.][ \t]*([^\n]*(?:\n[ \t]*(?:\d{1,3}[ \t]*[.):–—-]?[ \t]*[a-h]\b[ ,;.\t]*)+\s*(?=\n|$))*)/gimu;
const numbered = /^[ \t]*(\d{1,3})[.)][ \t]+/gmu;
const option = /(?:^|[ \t])[‘’_—–]*([A-H])[.)][ \t]*/giu;
export const EXERCISE_QUESTION_LIMIT = 120;

type Choice = { number: number; question: string; options: string[]; key?: string; review?: true };
type Choices = { items: Choice[]; intro: string; missing: number[]; tooLarge: boolean };

const noArticle = (label: string) => label.split("/").map((part) => part.trim() === "*" ? "(no article)" : part.trim()).join(" / ");
const marker = /\s*✓\s*$/u;

function sourceKeys(source: string) {
  const sections = [...source.matchAll(keySection)];
  if (sections.length !== 1) return new Map<number, string>();
  const rest = sections[0][1].trim();
  const matches = [...rest.matchAll(/(\d{1,3})\s*[.):–—-]?\s*([a-h])\b/gi)];
  if (rest.replace(/\d{1,3}\s*[.):–—-]?\s*[a-h]\b/gi, "").match(/[^\s,;.]/u) ||
    new Set(matches.map(([, number]) => Number(number))).size !== matches.length) return new Map<number, string>();
  return new Map(matches.map(([, number, key]) => [Number(number), key.toUpperCase()]));
}

export function readExerciseChoices(source: string): Choices | null {
  const raw = source.replace(/\r/g, "").replace(keySection, "");
  const starts = [...raw.matchAll(numbered)];
  if (!starts.length) return null;
  const intro = raw.slice(0, starts[0].index).trim();
  const ordered = starts.every((match, index) => !index || Number(match[1]) > Number(starts[index - 1][1]));
  const keys = ordered ? sourceKeys(source) : new Map<number, string>();
  const items: Choice[] = [];
  const missing: number[] = [];
  let likely = 0;
  for (const [index, match] of starts.entries()) {
    const number = ordered ? Number(match[1]) : index + 1;
    const block = raw.slice(match.index + match[0].length, starts[index + 1]?.index ?? raw.length).trim()
      .replace(/\n(?:[ \t]*\n)?[ \t]*(?:book \d+ part \w+|(?:pre[- ])?intermediate test \d+|page \d+)\s*[\s\S]*$/iu, "");
    const prompt: string[] = [];
    const variants: { label: string; text: string }[] = [];
    for (const line of block.split("\n")) {
      const row = line.trim();
      if (!row || /^(?:(?:pre[- ]intermediate|upper[- ]intermediate|intermediate|elementary|beginner|advanced)[ 	]+)?(?:test|quiz|worksheet)[ 	]*[-–—]?[ 	]*\d{1,3}$/iu.test(row)) continue;
      const isAnswerRow = /^[‘’_—–]*[A-H][.)]/iu.test(row);
      const tags = isAnswerRow ? [...row.matchAll(option)] : [];
      if (tags.length) {
        tags.forEach((sign, i) => variants.push({
          label: sign[1].toUpperCase(),
          text: row.slice(sign.index + sign[0].length, tags[i + 1]?.index ?? row.length).trim(),
        }));
      } else if (!variants.length) prompt.push(row);
      else if (/^\d{1,3}$/u.test(row)) continue;
      else {
        const last = variants.at(-1)!;
        last.text += " " + row;
      }
    }
    if (variants.length >= 2) likely++;
    const question = prompt.join(" ").trim();
    const options = variants.map(({ text }) => noArticle(text.replace(marker, "")));
    if (!question || options.length < 2 || options.length > letters.length ||
      variants.some(({ label }, i) => label !== letters[i]) || options.some((text) => !norm(text) || /[*✓]$/u.test(text)) ||
      new Set(options.map(norm)).size !== options.length) {
      missing.push(number);
      const seen = new Map(variants.map(({ label }, i) => [label, options[i]]));
      const last = Math.max(3, ...variants.map(({ label }) => letters.indexOf(label)));
      items.push({
        number, question: [question, EXERCISE_UNREADABLE].filter(Boolean).join(" "),
        options: [...letters.slice(0, last + 1)].map((label) => {
          const value = seen.get(label);
          return value && !/[*✓]$/u.test(value) ? value : EXERCISE_UNREADABLE;
        }),
        review: true,
      });
      continue;
    }
    const marks = variants.filter(({ text }) => marker.test(text));
    const key = keys.get(number);
    const printed = marks.length === 1 ? marks[0].label : undefined;
    items.push({ number, question, options, key: key && letters.indexOf(key) < options.length ? key : printed });
  }
  if (likely < Math.max(1, Math.ceil(starts.length * 0.75))) return null;
  const lengths = new Map<number, number>();
  for (const item of items) if (!item.review) lengths.set(item.options.length, (lengths.get(item.options.length) ?? 0) + 1);
  const dominant = [...lengths].find(([length, appearances]) => length >= 3 && appearances >= Math.max(3, items.length * 0.8))?.[0];
  if (dominant) for (const item of items) {
    if (!item.review && item.options.length < dominant) {
      item.review = true;
      item.key = undefined;
      item.options.push(...Array<string>(dominant - item.options.length).fill(EXERCISE_UNREADABLE));
      missing.push(item.number);
    }
  }
  // Missing numbered questions stay visible as review rows.
  if (ordered && starts.length >= 3 && starts.length <= EXERCISE_QUESTION_LIMIT &&
    Number(starts.at(-1)![1]) - Number(starts[0][1]) < EXERCISE_QUESTION_LIMIT) {
    for (let number = Number(starts[0][1]); number <= Number(starts.at(-1)![1]); number++) {
      if (!items.some((item) => item.number === number)) {
        missing.push(number);
        items.push({ number, question: EXERCISE_UNREADABLE,
          options: Array<string>(dominant ?? 4).fill(EXERCISE_UNREADABLE), review: true });
      }
    }
  }
  items.sort((a, b) => a.number - b.number);
  return { items, intro, missing: missing.sort((a, b) => a - b),
    tooLarge: starts.length > EXERCISE_QUESTION_LIMIT };
}

export function choiceExerciseDraft(choices: Choices, title: string, raw?: unknown): ExerciseDraft | null {
  if (choices.tooLarge || !choices.items.length) return null;
  const instruction = choices.intro ? [choices.intro, title].join("\n\n") : title;
  if (instruction.length > 1500) return null;
  const entries = raw && typeof raw === "object" && "answers" in raw && Array.isArray(raw.answers) ? raw.answers : [];
  const suggested = new Map<number, string>();
  const duplicates = new Set<number>();
  for (const answer of entries) {
    if (!answer || !Number.isSafeInteger(answer.number)) continue;
    if (suggested.has(answer.number)) duplicates.add(answer.number);
    suggested.set(answer.number, typeof answer.key === "string" ? answer.key.toUpperCase() : "");
  }
  let incomplete = 0, fromSource = 0;
  const content = choices.items.map(({ number, question, options, key }) => {
    const answer = key ?? (!duplicates.has(number) && !choices.missing.includes(number) ? suggested.get(number) : undefined);
    const correct = answer && answer.length === 1 ? letters.indexOf(answer) : -1;
    const valid = correct >= 0 && correct < options.length;
    if (!valid) incomplete++;
    if (key) fromSource++;
    return [question, ...options.map((value, i) => valid && i === correct ? value + "*" : value)].join("\n");
  }).join("\n\n");
  if (content.length > EXERCISE_TEXT_LIMIT) return null;
  return { type: "test", title: instruction, content, answers: incomplete ? "review" : fromSource === choices.items.length ? "source" : "suggested" };
}
