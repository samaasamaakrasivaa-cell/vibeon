import type { ResponseEdit } from "./ai-feedback";
import type { Coverage, ProductionDraft, WritingFeedbackInput } from "./production-feedback";
import { describe5, RUB_V2 } from "./rubric";
import { pointThin } from "./writing-standard";

// Текст для ученика: балл и критерий экзаменатора, разные приёмы с примерами,
// затем ошибка с его фразой и несколькими вариантами, в конце рекомендации.

const say = (input: WritingFeedbackInput, ru: string, eng: string) => input.lang === "en" ? eng : ru;
const strong = (text: string) => `**${text.replace(/\*/g, "")}**`;
const em = (text: string) => `*${text.replace(/\*/g, "")}*`;

function band(input: WritingFeedbackInput, id: string, mark: number) {
  const rubric = RUB_V2.writing.find((item) => item.id === id);
  return rubric ? describe5(rubric, input.level, mark) : "";
}

function sentences(text: string) {
  return text.split(/(?<=[.!?])\s+/).map((item) => item.trim()).filter(Boolean);
}

function take(matches: string[], limit = 2) {
  return [...new Set(matches.map((item) => item.trim()).filter(Boolean))].slice(0, limit);
}

function scan(text: string, pattern: RegExp) {
  return take([...text.matchAll(pattern)].map((match) => match[0]));
}

type Pattern = { title: string; quotes: string[] };

function patterns(input: WritingFeedbackInput, id: string, draft: ProductionDraft): Pattern[] {
  const text = input.answers[0] ?? "";
  const found: Pattern[] = [];
  const add = (title: string, quotes: string[]) => {
    const clean = take(quotes.filter((quote) => quote && text.includes(quote)));
    if (clean.length) found.push({ title, quotes: clean });
  };
  if (id === "content") {
    input.points.forEach((point, index) => {
      const row = draft.coverage[index];
      if (row?.status === "full" && row.quote && !pointThin(point, row)) add(say(input, `Пункт «${point}» раскрыт. ${row.reason}`, `The point “${point}” is covered. ${row.reason}`), [row.quote]);
    });
  }
  if (id === "organisation") {
    add(say(input, "Есть средства последовательности.", "Sequencing linkers are used."), scan(text, /\b(at first|firstly|first of all|secondly|finally|then|after that)\b/gi));
    add(say(input, "Есть противопоставление или уступка.", "Contrast or concession is used."), scan(text, /\b(however|although|whereas|on the other hand)\b/gi));
    add(say(input, "Есть связь причины.", "A reason link is used."), scan(text, /\b(because|so that|therefore|as a result)\b/gi));
    const closing = sentences(text).find((item) => /\b(in conclusion|to sum up|i recommend|i would be grateful)\b/i.test(item));
    if (closing) add(say(input, "Есть завершение к адресату.", "There is a closing move to the reader."), [closing]);
  }
  if (id === "language") {
    const complex = sentences(text).filter((item) => /\b(because|although|which|if|who)\b/i.test(item) && item.split(/\s+/).length >= 8);
    add(say(input, "Есть сложное предложение, и это не один и тот же приём подряд.", "Complex sentences use more than one structure."), take(complex, 2));
    add(say(input, "Есть пассив.", "The passive is used."), scan(text, /\b(?:is|are|was|were|been)\s+[a-z]+ed\b/gi));
  }
  if (id === "achievement") {
    add(say(input, "Формат обращения к адресату выдержан.", "The text addresses the reader in the expected format."), scan(text, /\b(i would like to|i recommend|i suggest|i propose|dear)\b/gi));
  }
  const seen = new Set(found.flatMap((item) => item.quotes));
  for (const item of draft.criteria[id]?.strengths ?? []) {
    if (!item.quote || !text.includes(item.quote) || seen.has(item.quote)) continue;
    found.push({ title: item.comment, quotes: [item.quote] });
    if (found.length >= 4) break;
  }
  return found.slice(0, 4);
}

function rewrites(point: string, noun: string) {
  const text = point.toLowerCase();
  if (/time|when|meet|another day/.test(text)) return ["Could we meet on Friday instead?", "I am free on Saturday morning if that is better for you."];
  if (/benefit|group|people|audience/.test(text)) return [
    `These changes would give families a safe place to spend time in the ${noun} and older residents somewhere quiet to sit.`,
    `Children could play on a safe path, and older residents would have benches in the shade.`,
  ];
  if (/\bwhy\b|reason|because/.test(text)) return [
    `This matters because the ${noun} is currently unsafe for children in the evening.`,
    `The lighting should be repaired so that residents can use the path after work.`,
  ];
  if (/describ|space|condition|current/.test(text)) return [
    `At the moment the ${noun} is littered and the benches are broken.`,
    `The paths are dark in the evening, and there are no seats for older residents.`,
  ];
  return [
    `I would add one precise sentence: the ${noun} needs a clear change and a reason.`,
    `The council should repair the ${noun} because families and older residents use it every day.`,
  ];
}

function nounOf(text: string) {
  return text.toLowerCase().match(/\b(park|square|library|school|path|street|town|office|area)\b/)?.[1] ?? "place";
}

function weakRows(input: WritingFeedbackInput, coverage: Coverage[]) {
  return input.points.flatMap((point, index) => {
    const row = coverage[index];
    return row && row.status !== "full" && row.status !== "unavailable" ? [{ point, row }] : [];
  });
}

const SYNONYMS: Record<string, string[]> = {
  park: ["green space", "public garden"], trash: ["litter", "rubbish"], local: ["nearby", "in the area"],
  place: ["area", "site"], people: ["residents", "visitors"], business: ["shop", "company"],
};

function repeated(text: string) {
  const stop = new Set("which there their about would could should these those because while where after before quite really something someone through another".split(" "));
  const counts = new Map<string, number>();
  for (const word of text.toLowerCase().match(/[a-z]{5,}/g) ?? []) if (!stop.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return [...counts.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([word]) => word);
}

export function writingCriterionText(input: WritingFeedbackInput, draft: ProductionDraft, id: string, edits: ResponseEdit[]) {
  const row = draft.criteria[id];
  const text = input.answers[0] ?? "";
  const noun = nounOf(text);
  const counts = { full: 0, partial: 0, missing: 0 };
  draft.coverage.forEach((item) => { if (item.status === "full" || item.status === "partial" || item.status === "missing") counts[item.status]++; });
  const thesis = id === "content"
    ? say(input, `Для содержания проверяется ответ на каждый пункт задания. Полностью раскрыто ${counts.full}, частично ${counts.partial}, пропущено ${counts.missing}.`,
      `Content checks whether each task point is answered. Fully covered: ${counts.full}, partly covered: ${counts.partial}, missing: ${counts.missing}.`)
    : id === "achievement"
      ? say(input, "Для коммуникативной задачи проверяются формат, адресат и уместность тона.", "Communicative achievement checks the format, the reader and whether the tone fits.")
      : id === "organisation"
        ? say(input, "Для организации проверяются порядок идей, разные средства связи и завершение.", "Organisation checks the order of ideas, a range of links and a closing move.")
        : say(input, "Для языка проверяются разные грамматические структуры, точность и уместная лексика, а не повтор одних и тех же слов.", "Language checks a range of structures, accuracy and precise vocabulary, not the same words repeated.");
  const opening = [say(input, `Балл ${row.mark} из 5. ${band(input, id, row.mark)}`, `Mark ${row.mark} out of 5.`), thesis].filter(Boolean).join(" ");
  const plus = patterns(input, id, draft);
  const plusBlock = plus.length ? [say(input, "Тебе удалось", "You managed"), ...plus.map((item, index) =>
    `${index + 1}. ${item.title} ${say(input, "Например:", "For example:")} ${item.quotes.map((quote) => `«${quote}»`).join(", ")}.`),
  ].join("\n") : "";
  const problems: string[] = [];
  if (id === "content") {
    const given = (row.recommendations ?? []).map((item) => item.example).filter((example) => /[a-z]{2,}/i.test(example));
    for (const item of weakRows(input, draft.coverage)) {
      const status = item.row.status === "missing" ? say(input, "пропущено", "missing") : say(input, "частично раскрыто", "partly covered");
      const examples = [...new Set([...given, ...rewrites(item.point, noun)])].slice(0, 3);
      problems.push([
        `${item.point} — ${status}.`,
        item.row.reason,
        item.row.quote ? `«${item.row.quote}»` : "",
        say(input, "Так можно написать:", "One way to write it:"),
        ...examples.map((example) => em(example)),
      ].filter(Boolean).join("\n"));
    }
  } else if (id === "achievement") {
    const style = edits.filter((edit) => edit.category === "register");
    if (style.length) problems.push([
      say(input, "Тон слишком разговорный или оценочный для этого адресата.", "The tone is too conversational or judgemental for this reader."),
      ...style.slice(0, 3).map((edit) => `${strong(edit.original)} → ${strong(edit.corrected)}. ${edit.explanation}`),
      say(input, "Так можно написать:", "One way to write it:"),
      em(`The ${noun} is currently poorly maintained, so I would like to propose the following changes.`),
      em("I recommend these changes because families and older residents would use the area more safely."),
    ].join("\n"));
  } else if (id === "organisation" && row.mark < 5) {
    const task = `${input.genre ?? ""}\n${input.task}`.toLowerCase();
    const expectsClose = !/email to (a |your )?friend|message to|note to|story|diary|chat |blog/.test(task) && /proposal|essay|article|report|review|letter|council/.test(task);
    const hasClose = /\b(in conclusion|to sum up|to conclude|i recommend|i would be grateful)\b/i.test(text);
    if (expectsClose && text.trim().split(/\s+/).length >= 80 && !hasClose) {
      const closing = sentences(text).at(-1);
      problems.push([
        say(input, "Нет завершающего хода к адресату.", "There is no closing move to the reader."),
        closing ? `«${closing}»` : "",
        say(input, "Так можно закончить:", "The text could end like this:"),
        em("In conclusion, I recommend these changes because they would help both families and older residents."),
        em("I would be grateful if the council considered this proposal."),
      ].filter(Boolean).join("\n"));
    }
  } else if (id === "language") {
    const grammar = edits.filter((edit) => edit.category === "grammar").slice(0, 2);
    const words = edits.filter((edit) => edit.category === "vocabulary" || edit.category === "register").slice(0, 3);
    const again = repeated(text);
    if (grammar.length) problems.push([say(input, "Грамматическая ошибка.", "Grammar."), ...grammar.map((edit) => `${strong(edit.original)} → ${strong(edit.corrected)}. ${edit.explanation}`)].join("\n"));
    if (words.length) problems.push([say(input, "Слово или тон нужно заменить.", "A word or the tone needs a more precise choice."), ...words.map((edit) => `${strong(edit.original)} → ${strong(edit.corrected)}.`)].join("\n"));
    if (again.length) problems.push([
      say(input, `Повторяются слова: ${again.join(", ")}.`, `These words are repeated: ${again.join(", ")}.`),
      say(input, "Их можно заменить синонимами этого уровня.", "They can be replaced with synonyms at this level."),
      ...again.map((word) => `${word} — ${(SYNONYMS[word] ?? ["a more precise word"]).join(", ")}`),
    ].join("\n"));
  }
  const however = problems.length ? [say(input, "Однако", "However"), ...problems].join("\n\n") : "";
  const practiceBody = row.mark >= 5
    ? say(input, "Продолжайте удерживать эти приёмы.", "Keep using these patterns.")
    : id === "content"
      ? say(input, "Отвечайте на каждый пункт задания конкретной деталью, а не общей оценкой.", "Answer every required point with one concrete detail, not a general judgement.")
      : id === "achievement"
        ? say(input, "Официальный регистр обращения: без разговорных вставок и субъективных оценок.", "Use the formal register, without conversational asides or subjective judgements.")
        : id === "organisation"
          ? say(input, "Завершайте текст выводом и просьбой к адресату.", "End the text with a conclusion and a request.")
          : say(input, "Повторите согласование подлежащего и сказуемого и берите точное слово вместо общей оценки и повтора.", "Revise subject-verb agreement and choose a precise word instead of a vague judgement or a repetition.");
  const practice = [say(input, "Рекомендации", "Recommendations"), practiceBody].join("\n");
  return [opening, plusBlock, however, practice].filter(Boolean).join("\n\n");
}

export function writingSummary(input: WritingFeedbackInput, draft: ProductionDraft, edits: ResponseEdit[]) {
  const good = (["content", "achievement", "organisation", "language"] as const).flatMap((id) => patterns(input, id, draft).map((item) => item.title)).slice(0, 4);
  const gaps = (["content", "achievement", "organisation", "language"] as const).flatMap((id) => {
    const mark = draft.criteria[id]?.mark;
    if (mark === undefined || mark >= 5) return [];
    return [say(input,
      id === "content" ? "конкретика по пунктам задания" : id === "achievement" ? "тон для адресата" : id === "organisation" ? "завершение текста" : "точность грамматики и лексики",
      id === "content" ? "specific task points" : id === "achievement" ? "tone for the reader" : id === "organisation" ? "a closing move" : "grammar and vocabulary")];
  });
  const steps = (["grammar", "punctuation", "register", "vocabulary"] as const).flatMap((key) => {
    const edit = edits.find((item) => item.category === key);
    return edit ? [`${strong(edit.original)} → ${strong(edit.corrected)}`] : [];
  }).slice(0, 3);
  return [
    say(input, good.length ? `Уже получается: ${good.join(" ")} Это стоит продолжать.` : "Уже получается: отдельного устойчивого приёма, который поднимает балл, пока нет.",
      good.length ? `Already working: ${good.join(" ")} Keep this.` : "Already working: there is not yet a stable pattern that raises the mark."),
    gaps.length ? say(input, `Точки роста: ${gaps.join(", ")}.`, `Growth: ${gaps.join(", ")}.`) : "",
    steps.length ? say(input, `Что сделать: ${steps.join("; ")}.`, `What to do: ${steps.join("; ")}.`) : "",
  ].filter(Boolean).join("\n\n");
}
