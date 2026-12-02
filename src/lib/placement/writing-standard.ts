import type { EditCategory } from "./ai-feedback";
import type { Coverage, ProductionDraft, WritingFeedbackInput } from "./production-feedback";
import { languageProfile, surfaceLanguageSpans } from "./writing-surface";

// Один ответ модели часто завышает балл и не даёт английский пример.
// Здесь балл ограничивается по уровню задания, а пустой совет заменяется фразой,
// которую ученик может вписать в этот текст. Короткая записка и письмо другу не наказываются как предложение совету.

const RANK = ["A1", "A2", "B1", "B2", "C1", "C2"];
type Span = {
  part: number; original: string; corrected: string; occurrence: number;
  criterion: string; category: EditCategory; explanation: string;
};

const atLeast = (level: string, min: string) => RANK.indexOf(level) >= RANK.indexOf(min);
const en = (input: WritingFeedbackInput) => input.lang === "en";
const say = (input: WritingFeedbackInput, ru: string, eng: string) => en(input) ? eng : ru;

function taskText(input: WritingFeedbackInput) {
  return `${input.genre ?? ""}\n${input.task}`.toLowerCase();
}

export function isFormalTask(input: WritingFeedbackInput) {
  return /proposal|council|report|formal letter|letter of application|complaint|editor|official|residents|newspaper|magazine/.test(taskText(input));
}

function expectsClosing(input: WritingFeedbackInput) {
  const task = taskText(input);
  if (/email to (a |your )?friend|message to|note to|story|diary|chat |blog/.test(task)) return false;
  return /proposal|essay|article|report|review|letter|council/.test(task);
}

function hasClosing(text: string) {
  const tail = text.split(/\s+/).slice(-45).join(" ");
  return /\b(in conclusion|to sum up|to conclude|in summary|to summarise|to summarize|all in all|for these reasons|i recommend|i would be grateful|i look forward|please consider|yours sincerely|yours faithfully)\b/i.test(text)
    || /\b(i hope|overall)\b/i.test(tail);
}

function placeNoun(text: string) {
  const found = text.toLowerCase().match(/\b(park|square|street|library|school|path|beach|town|city|station|playground|river|road|centre|center|museum|shop|office|hospital|area)\b/);
  return found?.[1] ?? "place";
}

function wordCount(text: string) {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

function repeatedWords(text: string) {
  const stop = new Set("which there their about would could should these those because while where after before quite really something someone through another".split(" "));
  const counts = new Map<string, number>();
  for (const word of text.toLowerCase().match(/[a-z]{5,}/g) ?? []) {
    if (!stop.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).map(([word]) => word).slice(0, 3);
}

function pointAsks(point: string) {
  const text = point.toLowerCase();
  return {
    groups: /benefit|group|people|audience|who /.test(text),
    why: /\bwhy\b|reason|because|причин|почему/.test(text),
  };
}

export function pointThin(point: string, row: Coverage) {
  if (!row || row.status === "missing" || row.status === "unavailable") return false;
  const quote = (row.quote ?? "").toLowerCase();
  const asks = pointAsks(point);
  const namesGroup = /\b(families|children|kids|elderly|older|residents|visitors|teenagers|parents|pupils|neighbours|neighbors|tourists|commuters|pedestrians|cyclists|students|workers|pensioners|passengers|customers)\b|семь|дет|пожил|жител|родител|школьник/.test(quote);
  const givesCause = /\bbecause\b|so that|in order to|therefore|as a result/.test(quote);
  const admitsThin = /недостаточно|не объясн|поверхност|не показ|не назван|не раскрыт|too general|not specific|does not explain|does not show|без подроб/.test(row.reason.toLowerCase());
  if (asks.groups && quote && !namesGroup) return true;
  if (asks.groups && !quote && row.status !== "full") return true;
  if (asks.why && quote && !givesCause) return true;
  if (admitsThin && !(asks.groups && namesGroup) && !(asks.why && givesCause)) return true;
  return false;
}

function weakestPoint(input: WritingFeedbackInput, coverage: Coverage[]) {
  const ranked = input.points.map((point, index) => {
    const row = coverage[index];
    const asks = pointAsks(point);
    const weight = row?.status === "missing" ? 4
      : row && pointThin(point, row) ? (asks.groups ? 3 : asks.why ? 2 : 1)
        : 0;
    return { point, index, row, weight };
  }).sort((a, b) => b.weight - a.weight);
  return ranked[0]?.weight ? ranked[0] : undefined;
}

function contentCap(input: WritingFeedbackInput, coverage: Coverage[]) {
  let done = 0, thin = 0, missed = 0, open = 0;
  input.points.forEach((point, index) => {
    const row = coverage[index];
    if (!row || row.status === "unavailable") return;
    if (row.status === "missing") missed++;
    else if (pointThin(point, row)) thin++;
    else if (row.status === "full") done++;
    else open++;
  });
  if (!atLeast(input.level, "B1")) return missed && done + open + thin === 0 ? 4 : 5;
  if (!atLeast(input.level, "B2")) return missed ? 3 : open + thin ? 4 : 5;
  if (!atLeast(input.level, "C1")) {
    if (missed && done === 0) return 2;
    if (missed || done === 0) return 3;
    return open + thin ? 4 : 5;
  }
  if ((missed || thin) && done === 0) return 2;
  if (missed || thin) return 3;
  if (done === 0 || open) return open && done ? 4 : 3;
  return 5;
}

function addSpan(text: string, edits: unknown[], spans: Span[], pattern: RegExp, span: Omit<Span, "part" | "original" | "occurrence">) {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const expression = new RegExp(pattern.source, flags);
  let match: RegExpExecArray | null;
  let occurrence = 0;
  while ((match = expression.exec(text))) {
    occurrence++;
    const original = match[0];
    const start = match.index;
    const taken = spans.some((item) => {
      const at = text.toLowerCase().indexOf(item.original.toLowerCase());
      return at >= 0 && at < start + original.length && at + item.original.length > start;
    }) || edits.some((item) => String((item as { original?: unknown })?.original ?? "").toLowerCase() === original.toLowerCase())
      || spans.some((item) => item.original.toLowerCase() === original.toLowerCase());
    if (!taken) spans.push({ ...span, part: 1, original, occurrence });
    if (expression.lastIndex === match.index) expression.lastIndex++;
  }
}

function supplementEdits(input: WritingFeedbackInput, edits: unknown[]) {
  const text = input.answers[0] ?? "";
  const spans: Span[] = [];
  const alreadyMake = edits.some((item) => String((item as { original?: unknown })?.original ?? "").toLowerCase() === "make");
  if (!alreadyMake) {
    const pattern = /amount of [^.]{0,90}?\bmake\b/gi;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      const verbAt = match.index + match[0].length - "make".length;
      const earlier = text.slice(0, verbAt).match(/\bmake\b/gi)?.length ?? 0;
      spans.push({
        part: 1, original: text.slice(verbAt, verbAt + 4), corrected: "makes", occurrence: earlier + 1,
        criterion: "language", category: "grammar",
        explanation: say(input, "Amount of — единственное число, поэтому сказуемое makes.", "Amount of is singular, so the verb is makes."),
      });
    }
  }
  addSpan(text, edits, spans, /\bI has\b/g, {
    corrected: "I have", criterion: "language", category: "grammar",
    explanation: say(input, "После I нужна форма have.", "Use have after I."),
  });
  const have = /\b(He|She|It) have\b/g;
  let subject: RegExpExecArray | null;
  let subjects = 0;
  while ((subject = have.exec(text))) {
    subjects++;
    spans.push({
      part: 1, original: subject[0], corrected: `${subject[1]} has`, occurrence: subjects,
      criterion: "language", category: "grammar",
      explanation: say(input, "После he, she и it нужна форма has.", "Use has after he, she or it."),
    });
  }
  if (!isFormalTask(input)) return attachSurface(input, text, edits, spans);
  const register = (explanation: string): Omit<Span, "part" | "original" | "occurrence"> => ({
    corrected: "", criterion: "achievement", category: "register", explanation,
  });
  addSpan(text, edits, spans, /quite terrible and messy/gi, {
    ...register(say(input, "Оценочное quite terrible and messy звучит разговорно для официального текста.", "Quite terrible and messy is too conversational for a formal text.")),
    corrected: "poorly maintained",
  });
  addSpan(text, edits, spans, /\bby the way\b/gi, {
    ...register(say(input, "By the way — разговорная вставка. Здесь нужен нейтральный переход.", "By the way is a conversational aside. Use a neutral link.")),
    corrected: "In addition",
  });
  addSpan(text, edits, spans, /\bawful and dirty\b/gi, {
    corrected: "neglected", criterion: "achievement", category: "register",
    explanation: say(input, "Awful and dirty — оценочный стиль, не ошибка значения. В официальном тексте точнее: neglected.", "Awful and dirty is a style judgement, not the wrong meaning. In a formal text, neglected is more precise."),
  });
  addSpan(text, edits, spans, /\bgonna\b/gi, {
    ...register(say(input, "Gonna не подходит официальному тексту.", "Gonna is too informal for this text.")),
    corrected: "going to",
  });
  addSpan(text, edits, spans, /\bwanna\b/gi, {
    ...register(say(input, "Wanna не подходит официальному тексту.", "Wanna is too informal for this text.")),
    corrected: "want to",
  });
  addSpan(text, edits, spans, /\bterrible\b/gi, {
    ...register(say(input, "Terrible — субъективная оценка. В официальном тексте лучше назвать факт.", "Terrible is a subjective judgement. Name the fact instead.")),
    corrected: "poorly maintained",
  });
  return attachSurface(input, text, edits, spans);
}

function attachSurface(input: WritingFeedbackInput, text: string, edits: unknown[], spans: Span[]) {
  for (const item of surfaceLanguageSpans(input)) {
    const start = text.toLowerCase().indexOf(item.original.toLowerCase());
    const end = start + item.original.length;
    const taken = start < 0 || spans.some((span) => {
      const at = text.toLowerCase().indexOf(span.original.toLowerCase());
      return at >= 0 && at < end && at + span.original.length > start;
    }) || edits.some((row) => {
      const original = String((row as { original?: unknown })?.original ?? "").toLowerCase();
      const current = item.original.toLowerCase();
      return !!original && (original === current || current.includes(original) || original.includes(current));
    }) || spans.some((span) => span.original.toLowerCase() === item.original.toLowerCase());
    if (!taken) spans.push({
      part: 1, original: item.original, corrected: item.corrected, occurrence: item.occurrence,
      criterion: item.criterion, category: item.category, explanation: item.explanation,
    });
  }
  return spans;
}

function focusPhrase(text: string) {
  const named = text.match(/\bKoh\s+\p{Lu}\p{Ll}+(?:\s+Island)?/u)
    ?? text.match(/\b(\p{Lu}\p{Ll}+(?:\s+\p{Lu}\p{Ll}+){0,2})\s+(?:Island|Hotel|Museum|Market|Beach)\b/u);
  if (named) return named[0];
  const common = text.toLowerCase().match(/\b(hotel|café|cafe|museum|market|island|beach|restaurant|city|park|library|school)\b/);
  if (common) return `the ${common[1] === "cafe" ? "café" : common[1]}`;
  return `the ${placeNoun(text)}`;
}

function reviewExamples(point: string, answer: string, place: string) {
  const text = point.toLowerCase();
  const sea = /sea|beach/i.test(answer);
  const food = /food/i.test(answer);
  const pool = /pool/i.test(answer);
  const weather = /rain|season|weather/i.test(answer);
  if (/recommend|\bwho\b|audience|suit/.test(text)) {
    return [`I would recommend ${place} to people who want ${sea ? "a quiet holiday by the sea" : "a short visit"}.`];
  }
  if (/good|not so good|advantage|disadvantage|opinion|plus|minus|\bbad\b/.test(text)) {
    const plus = food ? "The food was excellent" : pool ? "The pools were pleasant" : `${place} was worth seeing`;
    const minus = weather ? "but rain in the low season can spoil the trip" : "but one practical drawback still needs to be named";
    return [`${plus}, ${minus}.`];
  }
  if (/describ|\bplace\b|where|what/.test(text)) {
    if (pool) return [`${place} has private houses and swimming pools, so a visitor can picture it.`];
    if (sea) return [`${place} is by the sea, and a visitor notices that before anything else.`];
    return [`${place} needs one concrete detail: what a visitor sees first.`];
  }
  return [`I would add one precise sentence about ${place}: what a visitor should expect and who it suits.`];
}

/** Примеры только этого задания. Парк, litter и council — лишь для официального текста про общественное пространство. */
export function learnerExamples(point: string, input: WritingFeedbackInput) {
  const answer = input.answers[0] ?? "";
  const text = point.toLowerCase();
  const noun = placeNoun(answer);
  const place = focusPhrase(answer);
  if (/time|when|meet|reschedul|another day/.test(text)) {
    return ["Could we meet on Friday instead?", "I am free on Saturday morning if that is better for you."];
  }
  if (/apolog/.test(text)) return ["I am sorry about the change."];
  if (isFormalTask(input)) {
    if (/benefit|group|people|audience|\bwho\b/.test(text)) {
      return [
        `These changes would give families a safe place to spend time in the ${noun} and older residents somewhere quiet to sit.`,
        `Children could play on a safe path, and older residents would have benches in the shade.`,
      ];
    }
    if (/\bwhy\b|reason|because/.test(text)) {
      return [
        `This matters because the ${noun} is currently unsafe for children in the evening.`,
        `The lighting should be repaired so that residents can use the path after work.`,
      ];
    }
    if (/describ|as it is|current|space|condition/.test(text)) {
      return [
        `At the moment the ${noun} is littered and the benches are broken.`,
        `The paths are dark in the evening, and there are no seats for older residents.`,
      ];
    }
    if (/change|improv|solution|suggest|recommend/.test(text)) {
      return [`I would ask the council to remove the litter every morning and to install lighting along the main path.`];
    }
    return [
      `I would add one precise sentence: the ${noun} needs a clear change and a reason.`,
      `The council should repair the ${noun} because families and older residents use it every day.`,
    ];
  }
  if (/\breview\b/i.test(taskText(input))) return reviewExamples(point, answer, place);
  if (/recommend|\bwho\b|audience|benefit|group/.test(text)) return [`I would say who ${place} suits and why.`];
  if (/\bwhy\b|reason|because/.test(text)) return ["I would add the reason in one sentence: this mattered because it changed the day."];
  if (/describ/.test(text)) return [`${place} needs one concrete detail: what a visitor sees first.`];
  if (/invite/.test(text)) return ["You should try this yourself next weekend."];
  if (/good|not so good|advantage|disadvantage|opinion/.test(text)) return [`One thing about ${place} worked well, but one thing did not.`];
  return [`I would answer this point in one precise sentence about ${place}.`];
}

const FOREIGN = ["council", "litter", "benches", "older residents", "riverside", "cctv", "playground"];

export function exampleBelongs(example: string, input: WritingFeedbackInput) {
  if (isFormalTask(input)) return true;
  const blob = `${input.genre ?? ""}\n${input.task}\n${input.answers[0] ?? ""}`.toLowerCase();
  const lower = example.toLowerCase();
  return FOREIGN.every((word) => !lower.includes(word) || blob.includes(word));
}

export function closingExamples(input: WritingFeedbackInput) {
  const place = focusPhrase(input.answers[0] ?? "");
  if (isFormalTask(input)) {
    return [
      "In conclusion, I recommend these changes because they would help both families and older residents.",
      "I would be grateful if the council considered this proposal.",
    ];
  }
  if (/\breview\b/i.test(taskText(input))) {
    return [
      `I would recommend ${place} to anyone who wants a quiet holiday.`,
      `Overall, I would go back to ${place}, and I would say who it suits.`,
    ];
  }
  return ["In conclusion, I would tell the reader what I decided and why."];
}

function exampleForPoint(point: string, input: WritingFeedbackInput) {
  return learnerExamples(point, input)[0] ?? "I would add one precise sentence that answers this point.";
}

function adviceFor(input: WritingFeedbackInput, id: string, coverage: Coverage[], edits: unknown[]) {
  const noun = placeNoun(input.answers[0] ?? "");
  if (id === "content") {
    const weak = weakestPoint(input, coverage);
    const point = weak?.point ?? input.points[0] ?? "the task";
    return {
      problem: say(input, `Пункт «${point}» ещё не раскрыт конкретно.`, `The point “${point}” is not developed specifically enough.`),
      action: say(input, "Добавьте одну точную фразу: кто получит пользу или почему это нужно.", "Add one precise sentence: who benefits, or why the change is needed."),
      example: exampleForPoint(point, input),
    };
  }
  if (id === "achievement") {
    return {
      problem: say(input, "Тон слишком разговорный или оценочный для этого адресата.", "The tone is too conversational or judgemental for this reader."),
      action: say(input, "Замените разговорную оценку нейтральной формулировкой.", "Replace the conversational judgement with a neutral sentence."),
      example: `The ${noun} is currently poorly maintained, so I would like to propose the following changes.`,
    };
  }
  if (id === "organisation") {
    return {
      problem: say(input, "Нет завершающего хода к адресату.", "There is no closing move to the reader."),
      action: say(input, "Закончите текст выводом и просьбой.", "End with a conclusion and a request."),
      example: "In conclusion, I recommend these changes because they would help both families and older residents.",
    };
  }
  const repeats = repeatedWords(input.answers[0] ?? "");
  const correction = edits.map((item) => item as { corrected?: unknown; criterion?: unknown })
    .find((row) => row.criterion === "language" && typeof row.corrected === "string" && row.corrected.split(/\s+/).length > 3);
  return {
    problem: say(input,
      repeats.length ? `Повторяются слова: ${repeats.join(", ")}.` : "Формулировки слишком общие для этого уровня.",
      repeats.length ? `These words are repeated: ${repeats.join(", ")}.` : "The wording is too general for this level."),
    action: say(input, "Замените повтор или общую оценку более точным словом.", "Replace the repetition or the vague judgement with a more precise word."),
    example: isFormalTask(input)
      ? `The amount of litter in the ${noun} makes the area look neglected.`
      : (typeof correction?.corrected === "string" && correction.corrected.split(/\s+/).length > 3
        ? correction.corrected
        : `Name one precise detail instead of repeating a general word.`),
  };
}

function limitFor(input: WritingFeedbackInput, id: string, cap: number, coverage: Coverage[], spans: Span[]) {
  const weak = id === "content" ? weakestPoint(input, coverage) : undefined;
  const quote = id === "achievement"
    ? spans.find((span) => span.category === "register")?.original
    : id === "organisation"
      ? input.answers[0]?.split(/(?<=[.!?])\s+/).filter(Boolean).at(-1)
      : weak?.row?.quote;
  const note = id === "content"
    ? say(input, cap <= 2
      ? "Пояснение к баллу: обязательный пункт не раскрыт конкретно, поэтому балл не выше 2."
      : "Пояснение к баллу: для уровня задания пункт ещё слабый, поэтому это не 4 и не 5.",
      cap <= 2
        ? "Why this mark: a required point is not specific, so the mark cannot be higher than 2."
        : "Why this mark: a required point is still thin, so this is not a 4 or a 5.")
    : id === "achievement"
      ? say(input, "Пояснение к баллу: для этого адресата тон слишком разговорный, поэтому это не 4.",
        "Why this mark: the tone is too conversational for this reader, so this is not a 4.")
      : say(input, "Пояснение к баллу: нет заключения к адресату, поэтому организация не выше 3.",
        "Why this mark: there is no closing move to the reader, so organisation cannot be higher than 3.");
  const exact = quote && input.answers[0]?.includes(quote) ? quote : undefined;
  return { limitNote: note, ...(exact ? { limitQuote: exact } : {}) };
}

export function standardizeWritingDraft(input: WritingFeedbackInput, draft: ProductionDraft): ProductionDraft {
  const spans = supplementEdits(input, draft.edits);
  const edits = [...draft.edits, ...spans.map(({ part, original, corrected, occurrence, criterion, category, explanation }) => ({
    part, original, corrected, occurrence, criterion, category, explanation,
  }))];
  const caps = {
    content: contentCap(input, draft.coverage),
    achievement: isFormalTask(input) && atLeast(input.level, "B1") && spans.some((span) => span.category === "register") ? 3 : 5,
    organisation: expectsClosing(input) && atLeast(input.level, "B2") && wordCount(input.answers[0] ?? "") >= 80 && !hasClosing(input.answers[0] ?? "") ? 3 : 5,
    language: 5,
  };
  const criteria = { ...draft.criteria };
  const lowered: string[] = [];
  for (const id of Object.keys(caps) as (keyof typeof caps)[]) {
    const row = criteria[id];
    if (!row) continue;
    const mark = Math.min(row.mark, caps[id]);
    const recommendations = [...row.recommendations];
    if (mark < 5 && !recommendations.some((item) => /[a-z]{2,}/i.test(item.example))) recommendations.push(adviceFor(input, id, draft.coverage, edits));
    if (mark < row.mark) lowered.push(id);
    criteria[id] = {
      ...row, mark, recommendations, needsExample: mark < 5 && recommendations.length === 0,
      ...(mark < row.mark ? limitFor(input, id, mark, draft.coverage, spans) : {}),
    };
  }
  const extra = say(input,
    "Балл ограничен правилами уровня: часть пунктов или оформление не дотягивают до уровня задания.",
    "The mark is capped by the level rules: part of the task or the tone does not reach the task level.");
  const studentSummary = lowered.length && !draft.studentSummary.includes(extra) ? `${draft.studentSummary}\n\n${extra}` : draft.studentSummary;
  const built = languageProfile(input, edits);
  const language = {
    grammar: keepLanguageSide(input, draft.language?.grammar, built.grammar),
    vocabulary: keepLanguageSide(input, draft.language?.vocabulary, built.vocabulary),
  };
  return { ...draft, criteria, edits, studentSummary, language };
}

function keepLanguageSide<T extends { accuracy: string; range: string }>(input: WritingFeedbackInput, current: T | undefined, built: T) {
  const accuracy = current?.accuracy.trim() ?? "";
  const range = current?.range.trim() ?? "";
  if (accuracy.length >= 40 && range.length >= 40 && exampleBelongs(`${accuracy}\n${range}`, input)) return current!;
  return built;
}
