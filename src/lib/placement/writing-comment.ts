import type { ResponseEdit } from "./ai-feedback";
import type { Coverage, ProductionDraft, WritingFeedbackInput } from "./production-feedback";
import { closingExamples, exampleBelongs, isFormalTask, learnerExamples, pointThin } from "./writing-standard";

// Текст для ученика: балл и критерий экзаменатора, разные приёмы с примерами,
// затем ошибка с его фразой и несколькими вариантами, в конце рекомендации.

const say = (input: WritingFeedbackInput, ru: string, eng: string) => input.lang === "en" ? eng : ru;
const strong = (text: string) => `**${text.replace(/\*/g, "")}**`;
const em = (text: string) => `*${text.replace(/\*/g, "")}*`;

function sentences(text: string) {
  return text.split(/(?<=[.!?])\s+/).map((item) => item.trim()).filter(Boolean);
}

function take(matches: string[], limit = 20) {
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
  }
  return found;
}

function nounOf(text: string) {
  return text.toLowerCase().match(/\b(park|square|library|school|path|street|town|office|area|hotel|island|museum|market|beach)\b/)?.[1] ?? "place";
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
  good: ["pleasant", "enjoyable"], nice: ["pleasant", "welcoming"], great: ["excellent", "outstanding"],
  amazing: ["excellent", "remarkable"], bad: ["poor", "disappointing"], beautiful: ["attractive", "striking"],
  interesting: ["engaging", "unusual"],
};

function repeated(text: string) {
  const stop = new Set("which there their about would could should these those because while where after before quite really something someone through another".split(" "));
  const proper = new Set((text.match(/\b[A-Z][a-z]{3,}\b/g) ?? []).map((word) => word.toLowerCase()));
  const counts = new Map<string, number>();
  for (const word of text.toLowerCase().match(/[a-z]{5,}/g) ?? []) if (!stop.has(word) && !proper.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return [...counts.entries()].filter(([word, n]) => n >= 3 && SYNONYMS[word]).sort((a, b) => b[1] - a[1]).map(([word]) => word);
}

function exampleKind(example: string) {
  const text = example.toLowerCase();
  if (/could we meet|i am free|on friday|on saturday|i am sorry/.test(text)) return "time";
  if (/\brecommend\b|suits|who it suits|for people who|anyone who/.test(text)) return "who";
  if (/\bbecause\b|so that|this matters|this mattered/.test(text)) return "why";
  if (/\bbut\b|however|could be|did not|not so|drawback/.test(text)) return "evaluate";
  if (/at the moment|is easy to picture|concrete detail|visitor|littered|benches|paths are/.test(text)) return "describe";
  if (/try this yourself|invite/.test(text)) return "invite";
  return "other";
}

function pointKind(point: string) {
  const text = point.toLowerCase();
  if (/time|when|meet|another day|apolog/.test(text)) return "time";
  if (/recommend|\bwho\b|audience|benefit|group|people/.test(text)) return "who";
  if (/\bwhy\b|reason|because/.test(text)) return "why";
  if (/good|not so good|advantage|disadvantage|opinion|plus|minus|\bbad\b/.test(text)) return "evaluate";
  if (/describ|space|condition|current|\bplace\b/.test(text)) return "describe";
  if (/invite/.test(text)) return "invite";
  return "other";
}

function pointWord(n: number, en: boolean) {
  if (en) return n === 1 ? "point" : "points";
  const mod10 = n % 10, mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "пункт";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "пункта";
  return "пунктов";
}

function listed(items: { title: string; quotes: string[] }[], heading: string, example: string) {
  if (!items.length) return "";
  return [heading, ...items.flatMap((item, index) => [
    `${index + 1}. ${item.title}`,
    example,
    ...item.quotes.map((quote) => `«${quote}»`),
  ])].join("\n");
}

export function writingCriterionText(input: WritingFeedbackInput, draft: ProductionDraft, id: string, edits: ResponseEdit[]) {
  const row = draft.criteria[id];
  const text = input.answers[0] ?? "";
  const noun = nounOf(text);
  const counts = { full: 0, partial: 0, missing: 0 };
  draft.coverage.forEach((item) => { if (item.status === "full" || item.status === "partial" || item.status === "missing") counts[item.status]++; });
  const total = counts.full + counts.partial + counts.missing;
  const task = `${input.genre ?? ""}\n${input.task}`.toLowerCase();
  const expectsClose = !/email to (a |your )?friend|message to|note to|story|diary|chat |blog/.test(task) && /proposal|essay|article|report|review|letter|council/.test(task);
  const hasClose = /\b(in conclusion|to sum up|to conclude|i recommend|i would be grateful)\b/i.test(text);
  const style = edits.filter((edit) => edit.category === "register");
  const grammar = edits.filter((edit) => edit.category === "grammar" || edit.category === "punctuation");
  const words = edits.filter((edit) => edit.category === "vocabulary" || edit.category === "collocation" || edit.category === "spelling");
  const checks = id === "content"
    ? say(input, "В этом аспекте проверяется ответ на каждый пункт задания.", "This aspect checks whether each task point is answered.")
    : id === "achievement"
      ? say(input, "В этом блоке проверяются формат задания, адресат, уместность тона и удержание внимания читателя.", "This aspect checks the task format, the reader, the tone and whether the writing holds the reader's attention.")
      : id === "organisation"
        ? say(input, "В этом блоке проверяются порядок идей, разные средства связи и завершение текста.", "This aspect checks the order of ideas, a range of links and a closing move.")
        : say(input, "В этом блоке проверяются грамматические формы, точность лексики и разнообразие слов.", "This aspect checks grammatical forms, precise vocabulary and a range of words.");
  const effect = id === "content"
    ? (row.mark >= 5
      ? say(input, "В твоей работе видно, что ты раскрыл пункты задания. Для максимального балла этого достаточно.", "Your answer covers the task points. That is enough for the top mark.")
      : counts.partial === total && total > 0
        ? say(input, `В твоей работе видно, что ты затронул все части задания и постарался упомянуть их в тексте, однако на снижение балла повлияло то, что ${counts.partial} ${pointWord(counts.partial, false)} из ${total} раскрыты не полностью, а частично.`,
          `Your answer touches every task point, but the mark is lower because ${counts.partial} of ${total} are only partly covered.`)
        : say(input, `В твоей работе полностью раскрыто ${counts.full}, частично ${counts.partial}, пропущено ${counts.missing}. На снижение балла повлияли неполные и пропущенные пункты.`,
          `You covered ${counts.full} fully, ${counts.partial} partly and missed ${counts.missing}. The incomplete and missing points keep the mark below the top.`))
    : id === "achievement"
      ? (row.mark >= 5
        ? say(input, "Тебе удалось удержать формат и тон. Для максимального балла этого достаточно.", "You kept the format and the tone. That is enough for the top mark.")
        : style.length
          ? say(input, "Тебе удалось следовать формату задания, однако для максимального балла не хватило уместности тона и удержания внимания читателя.", "You followed the task format, but the top mark also needs an appropriate tone and the reader's attention.")
          : say(input, "Для максимального балла не хватило полного соответствия формату, адресату и тону.", "The top mark needs a fuller match to the format, the reader and the tone."))
      : id === "organisation"
        ? (row.mark >= 5
          ? say(input, "У тебя есть порядок идей и завершение. Для максимального балла этого достаточно.", "The ideas are ordered and the text closes. That is enough for the top mark.")
          : expectsClose && text.trim().split(/\s+/).length >= 80 && !hasClose
            ? say(input, "У тебя есть порядок идей, однако для максимального балла не хватило завершающего хода к адресату.", "The ideas are ordered, but the top mark also needs a closing move to the reader.")
            : say(input, "Для максимального балла не хватило более разнообразных средств связи между идеями.", "The top mark needs a wider range of links between ideas."))
        : (row.mark >= 5
          ? say(input, "Тебе удалось удержать формы и лексику. Для максимального балла этого достаточно.", "The forms and vocabulary hold. That is enough for the top mark.")
          : grammar[0]
            ? say(input, `Тебе удалось удержать часть фраз, однако на снижение балла повлияла форма «${grammar[0].original}»: точнее «${grammar[0].corrected}».`,
              `Some sentences hold, but «${grammar[0].original}» should be «${grammar[0].corrected}».`)
            : (words[0] ?? style[0])
              ? say(input, `Тебе удалось удержать часть слов, однако на снижение балла повлияло «${(words[0] ?? style[0]).original}»: точнее «${(words[0] ?? style[0]).corrected}».`,
                `Some words hold, but «${(words[0] ?? style[0]).original}» is better as «${(words[0] ?? style[0]).corrected}».`)
              : say(input, "Тебе удалось использовать часть нужных форм, однако для максимального балла не хватило более точных слов и более сложных форм.", "You used some of the forms this level needs, but the top mark also needs more precise words and more complex forms."));
  const plus = patterns(input, id, draft);
  if (id === "language") {
    const clean = sentences(text).find((sentence) => sentence.split(/\s+/).length >= 8
      && ![...grammar, ...words, ...style].some((edit) => sentence.includes(edit.original)));
    if (clean && !plus.some((item) => item.quotes.includes(clean))) plus.unshift({
      title: say(input, "Фраза держится и по грамматике, и по лексике.", "This sentence holds in both grammar and vocabulary."),
      quotes: [clean],
    });
  }
  const plusBlock = listed(plus, say(input, "Тебе удалось", "You managed"), say(input, "Например:", "For example:"));
  const problems: string[] = [];
  if (id === "content") {
    const given = (row.recommendations ?? []).map((item) => item.example).filter((example) => exampleBelongs(example, input) && /[a-z]{2,}/i.test(example));
    const used = new Set<string>();
    const rows = weakRows(input, draft.coverage);
    if (rows.length) problems.push(say(input, "Части задания раскрыты не полностью.", "Some task points are not fully covered."));
    for (const [index, item] of rows.entries()) {
      const status = item.row.status === "missing" ? say(input, "пропущено", "missing") : say(input, "раскрыто частично", "partly covered");
      const kind = pointKind(item.point);
      const matched = given.filter((example) => !used.has(example) && exampleKind(example) === kind);
      const examples = (matched.length ? matched : learnerExamples(item.point, input).filter((example) => exampleBelongs(example, input) && !used.has(example))).slice(0, 2);
      examples.forEach((example) => used.add(example));
      problems.push([
        `${index + 1}. ${item.point} — ${status}.`,
        item.row.reason,
        item.row.quote ? `«${item.row.quote}»` : "",
        examples.length ? say(input, "Так можно написать:", "One way to write it:") : "",
        ...examples.map((example) => em(example)),
      ].filter(Boolean).join("\n"));
    }
  } else if (id === "achievement" && style.length) {
    problems.push([
      say(input, "Тон слишком разговорный или оценочный для этого адресата.", "The tone is too conversational or judgemental for this reader."),
      ...style.map((edit) => `${strong(edit.original)} → ${strong(edit.corrected)}. ${edit.explanation}`),
      say(input, "Так можно написать:", "One way to write it:"),
      em(`The ${noun} is currently poorly maintained, so I would like to propose the following changes.`),
      em("I recommend these changes because families and older residents would use the area more safely."),
    ].join("\n"));
  } else if (id === "organisation" && row.mark < 5 && expectsClose && text.trim().split(/\s+/).length >= 80 && !hasClose) {
    const closing = sentences(text).at(-1);
    problems.push([
      say(input, "Нет завершающего хода к адресату.", "There is no closing move to the reader."),
      closing ? `«${closing}»` : "",
      say(input, "Так можно закончить:", "The text could end like this:"),
      ...closingExamples(input).map((example) => em(example)),
    ].filter(Boolean).join("\n"));
  } else if (id === "language") {
    const again = repeated(text);
    if (grammar.length) problems.push([say(input, "Грамматические ошибки.", "Grammar."), ...grammar.map((edit) => `${strong(edit.original)} → ${strong(edit.corrected)}. ${edit.explanation}`)].join("\n"));
    if (words.length || style.length) problems.push([say(input, "Лексику, сочетаемость или орфографию нужно поправить.", "A word, a collocation or the spelling needs a more precise choice."), ...[...words, ...style].map((edit) => `${strong(edit.original)} → ${strong(edit.corrected)}. ${edit.explanation}`)].join("\n"));
    if (again.length) problems.push([
      say(input, `Повторяются слова: ${again.join(", ")}.`, `These words are repeated: ${again.join(", ")}.`),
      say(input, "Их можно заменить синонимами этого уровня.", "They can be replaced with synonyms at this level."),
      ...again.map((word) => `${word} — ${SYNONYMS[word].join(", ")}`),
    ].join("\n"));
  }
  for (const item of row.growth ?? []) {
    if (!item.quote || !text.includes(item.quote) || problems.some((problem) => problem.includes(item.quote))) continue;
    problems.push([item.comment, `«${item.quote}»`].filter(Boolean).join("\n"));
  }
  const however = problems.length ? [say(input, "Однако", "However"), ...problems].join("\n") : "";
  const practiceBody = row.mark >= 5
    ? say(input, "Продолжай удерживать эти приёмы.", "Keep using these patterns.")
    : id === "content"
      ? say(input, "Отвечай на каждый пункт глубже и смотри в суть: добавляй конкретные детали, кто что получает и почему. Избегай общих и субъективных оценок.", "Answer each point in more depth: add the concrete detail of who gains what and why. Avoid general and subjective judgements.")
      : id === "achievement"
        ? (isFormalTask(input)
          ? say(input, "Следи за регистром обращения. Старайся избегать разговорных вставок и субъективных оценок: для этого адресата нужен спокойный официальный тон.", "Watch the register. Avoid conversational asides and subjective judgements: this reader needs a calm formal tone.")
          : /\breview\b/i.test(task)
            ? say(input, "Для отзыва напиши, кому это место подойдёт и почему. Разговорный тон здесь нормален, если рядом есть факт, а не общая оценка.", "For a review, say who the place suits and why. A conversational tone is fine when a fact sits next to it.")
            : say(input, "Держи тон этого адресата: другу можно проще, читателю статьи нужно яснее. Не подменяй текст письмом в официальную службу.", "Keep the tone this reader expects. Do not turn the text into a letter to an official body."))
        : id === "organisation"
          ? say(input, "Заканчивай текст выводом и обращением к адресату. Не обрывай последнюю мысль на новой детали.", "End with a conclusion and a word to the reader. Do not stop the last idea on a new detail.")
          : grammar[0]
            ? say(input, `Повтори форму «${grammar[0].original}» и пиши её как «${grammar[0].corrected}». ${(words[0] ?? style[0]) ? `Слово «${(words[0] ?? style[0]).original}» замени на «${(words[0] ?? style[0]).corrected}».` : "Вместо общей оценки бери более точное слово."}`,
              `Write «${grammar[0].corrected}» instead of «${grammar[0].original}». ${(words[0] ?? style[0]) ? `Replace «${(words[0] ?? style[0]).original}» with «${(words[0] ?? style[0]).corrected}».` : "Use a precise word instead of a vague judgement."}`)
            : (words[0] ?? style[0])
              ? say(input, `Слово «${(words[0] ?? style[0]).original}» замени на «${(words[0] ?? style[0]).corrected}» и не повторяй общую оценку.`,
                `Replace «${(words[0] ?? style[0]).original}» with «${(words[0] ?? style[0]).corrected}» and avoid repeating a vague judgement.`)
              : say(input, "Повтори согласование подлежащего и сказуемого. Вместо общей оценки и повтора одного слова бери более точное.", "Revise subject-verb agreement. Replace a vague judgement or a repeated word with a more precise one.");
  const practice = [say(input, "Рекомендации", "Recommendations"), practiceBody].join("\n");
  const detail = [plusBlock, however].filter(Boolean).join("\n");
  const languageBox = id === "language" && draft.language ? (["grammar", "vocabulary"] as const).map((key) => {
    const label = key === "grammar" ? say(input, "Грамматика", "Grammar") : say(input, "Лексика", "Vocabulary");
    const row = draft.language![key];
    return [
      label,
      `${say(input, "Точность", "Accuracy")} · ${row.accuracy}`,
      `${say(input, "Диапазон", "Range")} · ${row.range}`,
    ].join("\n");
  }).join("\n\n") : "";
  return [checks, effect, languageBox, say(input, "Подробный разбор", "Detailed review"), detail, practice].filter(Boolean).join("\n\n");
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
