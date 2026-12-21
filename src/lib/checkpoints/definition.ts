import { choicePrompt, questionModes, questionScore } from "./multiple-choice";
import { master, productive, splitResult } from "./master";
import { isMultipleChoice, multipleChoiceInstruction, multipleChoiceSets, multipleChoiceScores, type MultipleChoiceScoringMode } from "./multiple-choice";
import { checkpointMedia, crosswordLayout, extraCheckpointTypes, isCheckpointMaterial, markText, checkpointMarkProjection, type CrosswordPosition, type PublicMarkToken } from "./extra";
import { sentenceBank, sentenceOrder, sentenceText } from "./sentence";
import { checkpointPassPercent } from "./settings";
import { z } from "zod";
import { parseImportValue, MAX_TASKS, type ImpIssue } from "../tasks/import-json";
import { norm, parse, same, shuffle, splitTestContent, videoEmbed } from "../tasks/parse";

// Separate namespace so a rollback to the legacy app never treats these as ordinary attempts.
export const checkpointKind = "custom-checkpoint";
export const checkpointStatus = {
  assigned: "custom-assigned",
  review: "custom-review",
  done: "custom-done",
} as const;
export const checkpointRemovedStatus = "custom-removed";
export const checkpointTemplateSubject = "checkpoint-template:v1";
export const maxImportBytes = 512_000;
const task = z.object({
  type: z.enum(["info", "text", "test", "test-multi", "gap", "dropdown", "errors", "pairs", "sentence", "open", "essay", "record", "tf", "translate", "transform", ...extraCheckpointTypes]),
  choiceMode:z.enum(questionModes).optional(),
  media: checkpointMedia.optional(),
  fixed: z.array(z.number().int().min(0).max(199)).max(200).optional(),
  title: z.string().max(1500),
  content: z.string().max(50000),
  topic: z.string().max(120).optional(),
  grammar: z.string().max(3000).optional(),
  explanation: z.string().trim().max(1500).optional(),
  explanations: z.array(z.string().trim().max(1500).nullable()).max(1000).optional(),
  key: z.string().max(5000).optional(),
  nonum: z.boolean().optional(),
});
export const checkpointDefinition = z.object({
  version: z.literal(1),
  assessmentVersion: z.literal(master).optional(),
  title: z.string().trim().min(1).max(160),
  level: z.string().max(20),
  subtopic: z.string().trim().max(160).optional(),
  stages: z.array(z.object({
    title: z.string().trim().min(1).max(80),
    graded: z.boolean(),
    hints: z.boolean(),
    tasks: z.array(task).min(1).max(MAX_TASKS),
  })).min(1).max(MAX_TASKS),
});
export type Definition = z.infer<typeof checkpointDefinition>;
type Task = z.infer<typeof task>;

type Item = { question: string; sourceIndex?: number; options?: string[]; accepted?: string[]; keyword?: string; context?: string; sentence?: string[]; fixed?: number[]; order?: true;
  mark?: PublicMarkToken[][]; targets?: number[]; crossword?: CrosswordPosition };
export function itemsForTask(task: Task, seed = ""): Item[] {
  if (task.type === "test-multi") return multipleChoiceSets(task.content).map(({ marked: _marked, ...item }) => item);
  const parsed = parse(task.type, task.content);
  switch (parsed.kind) {
    case "test":
      return parsed.qs.map(q => ({ question: q.q, context: parsed.context, options: q.options, accepted: q.correct.map(i => q.options[i]) }));
    case "gaps":
      return parsed.lines.flatMap(line => {
        let index = 0;
        const singleGap = line.filter(s => s.t === "gap").length === 1;
        const question = line.map(s => s.t === "text" ? s.v : singleGap ? "____" : `[${++index}]`).join("");
        index = 0;
        return line.flatMap(s => s.t === "text" ? [] : [{
          question: `${question}${singleGap ? "" : ` · [${++index}]`}${s.hint ? ` (${s.hint})` : ""}`,
          options: s.options, accepted: s.answers,
        }]);
      });
    case "columns": {
      const options = parsed.cols.map(col => col.name).sort();
      const words = parsed.cols.flatMap(col => col.words.map(word => ({ question: word, accepted: [col.name], options })));
      return shuffle(words.map((item, sourceIndex) => ({ ...item, sourceIndex })).sort((a, b) => a.question < b.question ? -1 : a.question > b.question ? 1 : 0), seed);
    }
    case "words": {
      const crossword = task.type === "crossword" ? crosswordLayout(parsed) : null;
      const used = new Set<number>();
      return crossword?.words.map(word => {
        const sourceIndex = parsed.items.findIndex((item, index) => !used.has(index) &&
          item.word.toUpperCase() === word.word && item.hint === word.clue);
        used.add(sourceIndex);
        return { question: `${word.n}. ${word.clue}`, accepted: [word.word], sourceIndex,
          crossword: { row: word.row, col: word.col, across: word.across, length: word.word.length, number: word.n } };
      }) ?? [];
    }
    case "mark": {
      const { lines: mark, targets } = checkpointMarkProjection(parsed.lines);
      return mark.some(line => line.some(token => token.t === "w"))
        ? [{ question: task.title || "Выделение слов", accepted: [markText(mark, targets)], mark, targets }] : [];
    }
    case "pairs": {
      const options = [...new Set(parsed.pairs.map(([, right]) => right))].sort();
      return parsed.pairs.map(([question, answer]) => ({ question, options, accepted: [answer] }));
    }
    case "sentences":
      return parsed.items.map((words, index) => {
        const sentence = sentenceBank(words, `${seed}:${index}`);
        return { question: sentence.join(" / "), accepted: [words.join(" ")], sentence };
      });
    case "tf":
      return parsed.items.map(x => ({ question: x.s, options: parsed.ns ? ["True", "False", "Not stated"] : ["True", "False"],
        accepted: [x.a === "T" ? "True" : x.a === "F" ? "False" : "Not stated"] }));
    case "pairsArrow":
      return parsed.items.map(x => ({ question: x.q, keyword: x.key, accepted: x.answers.length ? x.answers : undefined }));
    case "lines": {
      if (task.type === "dictation") return parsed.items.map((text, index) => ({ question: `№${index + 1}`, accepted: [text] }));
      if (task.type === "textorder") {
        const fixed = [...new Set(task.fixed ?? [])].filter(index => index < parsed.items.length).sort((a,b) => a-b);
        const movable = sentenceBank(parsed.items.filter((_, index) => !fixed.includes(index)), seed);
        let cursor = 0;
        const sentence = parsed.items.map((line, index) => fixed.includes(index) ? line : movable[cursor++]);
        return [{ question: task.title || "Порядок текста", accepted: [parsed.items.join("\n")], sentence, fixed, order: true }];
      }
      return isCheckpointMaterial(task.type) ? [] : parsed.items.map(question => ({ question }));
    }
    case "text":
      return task.type === "essay" || task.type === "record" ? [{ question: parsed.text || task.title }] : [];
    default:
      return [];
  }
}

export function checkpointTaskIssue(task: Task, items = itemsForTask(task)): string | undefined {
  if ((task.explanation || task.explanations?.length) && !items.length)
    return "Добавляйте пояснения только в карточки с ответами.";
  if (task.explanations && task.explanations.length !== items.length)
    return `В explanations должно быть ${items.length} значений по порядку вопросов. Для пропуска укажите null.`;
  if (isCheckpointMaterial(task.type)) {
    if (task.type === "wordset") {
      const parsed = parse(task.type, task.content);
      return parsed.kind === "wordset" && parsed.items.length && parsed.items.every(word => word.word && word.tr)
        ? undefined : "Укажите хотя бы одну строку «слово — перевод — пример» (пример необязателен).";
    }
    if (task.type === "vocab") return task.content.trim() ? undefined : "Укажите слова или фразы в поле content.";
    if (!task.media) return "Укажите ссылку HTTPS в поле src, url или content.";
    if (task.type !== "image" && task.media.urls.length !== 1) return "Укажите одну ссылку на материал.";
    if (task.type === "video" && !videoEmbed(task.media.urls[0])) return "Укажите ссылку на поддерживаемую видеоплощадку или видеофайл.";
    return;
  }
  if (task.type === "columns") {
    const rows = task.content.split(/\r?\n/).filter(line => line.trim());
    const words = items.map(item => item.question.toLowerCase());
    if (rows.length < 2 || rows.some(line => !/^\s*[^:]+:\s*[^,\s]/.test(line)))
      return "Укажите не менее двух колонок в формате «Колонка: слово, слово», по одной колонке на строку.";
    if (new Set(words).size !== words.length) return "Укажите каждое слово только один раз.";
  }
  if (task.type === "textorder") {
    const item = items[0];
    const tokens = item?.sentence ?? [];
    if (!item || tokens.length > 200 || new Set(tokens.filter((_, index) => !item.fixed?.includes(index))).size < 2)
      return "Оставьте от двух разных незакреплённых строк. Всего допустимо до 200 строк.";
  }
  if (task.type === "mark") {
    if (/\[\s*\]/.test(task.content)) return "Удалите пустые квадратные скобки или впишите в них правильное слово.";
    if ((items[0]?.mark?.flat().filter(token => token.t === "w").length ?? 0) > 1000)
      return "Сократите текст до 1000 слов или блоков.";
  }
  if (task.type === "dictation") {
    if (items.some(item => item.accepted![0].length > 1500)) return "Сократите каждую строку диктанта до 1500 символов.";
    if (task.media && task.media.urls.length !== items.length) return "Укажите по одной аудиоссылке на каждую строку диктанта.";
  }
  if (task.type === "crossword" && !items.length)
    return "Укажите до 30 английских слов (2–24 буквы), каждое с подсказкой через тире на отдельной строке.";
  if (task.type === "record" && !task.content.trim()) return "Добавьте инструкцию для голосового ответа.";
  if (task.type === "test-multi") {
    const sets = multipleChoiceSets(task.content);
    if (!sets.length) return "Добавьте хотя бы один набор вариантов.";
    for (const [index, set] of sets.entries()) {
      if (set.options.length !== 4 || set.options.some(option => !option.trim()) || new Set(set.options).size !== 4)
        return `Набор ${index + 1}. Укажите четыре разных варианта на отдельных строках. Разделите наборы пустой строкой.`;
      if (!set.marked) return `Набор ${index + 1}. Поставьте звёздочку в конце каждого правильного варианта.`;
    }
  }
  if (task.type === "test") {
    const { blocks } = splitTestContent(task.content);
    if (!blocks.length) return "Добавьте вопрос и варианты ответа.";
    for (const [index, [, ...options]] of blocks.entries()) {
      const location = blocks.length > 1 ? `Вопрос ${index + 1}. ` : "";
      if (options.length < 2)
        return location + "Укажите хотя бы два варианта сразу под вопросом. Каждый вариант должен быть на отдельной строке без пустых строк между ними.";
      const marked = options.filter(line => /[*✓]$/.test(line)).length;
      if (marked === 0) return location + "Поставьте звёздочку в конце строки с правильным ответом.";
      if (marked > 1) return location + "Отмечено несколько ответов. Оставьте звёздочку только у одного варианта.";
    }
  }
  if (task.type === "sentence") {
    if (!items.length) return "Запишите каждое предложение в правильном порядке на отдельной строке.";
    const badLine = items.findIndex(item => new Set(item.sentence).size < 2 || (item.sentence?.length ?? 0) > 200);
    if (badLine >= 0) return `Строка ${badLine + 1}. Укажите от 2 до 200 слов или блоков, из них хотя бы два разных.`;
  }
  if (!items.length && !isCheckpointInstruction(task.type)) return "Проверьте разметку и ключ.";
  if (items.some(item => item.options && (item.options.length < 2 || new Set(item.options).size !== item.options.length ||
    !item.accepted?.length || item.accepted.some(answer => !item.options!.includes(answer)))))
    return "Проверьте варианты и ключ.";
}

export class CheckpointTaskError extends Error {
  constructor(message: string, readonly stageIndex: number, readonly taskIndex: number) {
    super(message);
  }
}

export function validateDefinition(value: unknown, fileNumbers?: number[][]): Definition {
  const result = checkpointDefinition.safeParse(value);
  if (!result.success) throw new Error("Проверьте название, этапы и формат заданий.");
  const definition = result.data;
  const allTasks = definition.stages.flatMap(stage => stage.tasks);
  if (allTasks.length > MAX_TASKS || JSON.stringify(definition).length > maxImportBytes)
    throw new Error("Срез превышает допустимый размер.");
  let graded = 0;
  let total = 0;
  definition.stages.forEach((stage, stageIndex) => {
    let exercise = 0;
    stage.tasks.forEach((task, taskIndex) => {
      const textOnly = task.type === "info" || task.type === "text";
      if (!textOnly) exercise++;
      const items = itemsForTask(task);
      const issue = checkpointTaskIssue(task, items);
      if (issue) {
        const title = (task.title.trim() || task.content.trim()).split("\n")[0].slice(0, 100);
        const label = title ? ` «${title}»` : "";
        const fileNumber = fileNumbers?.[stageIndex]?.[taskIndex];
        const location = fileNumber ? `Задание №${fileNumber} в файле · ${stage.title}` : textOnly ? `${stage.title}, карточка ${taskIndex + 1}` : `${stage.title}, задание ${exercise}`;
        throw new CheckpointTaskError(`${location}${label}. ${issue}`, stageIndex, taskIndex);
      }
      total += items.length;
      if (stage.graded && checkpointScored(task.type, items)) graded += items.length;
    });
  });
  if (!graded) throw new Error("Добавьте хотя бы одно зачётное задание.");
  if (total > 1000) throw new Error("В срезе может быть до 1000 полей ответа.");
  return definition;
}

/** Preserve contiguous stages, including a reused label later in the file. */
export function importCheckpoint(text: string): Definition {
  if (new TextEncoder().encode(text).length > maxImportBytes) throw new Error("Файл слишком большой.");
  const trimmed = text.trimStart();
  const opening = /^```(?:json)?\s*/i.exec(trimmed)?.[0].length ?? 0;
  const offset = text.length - trimmed.length + opening;
  const raw = text.slice(offset).trimEnd().replace(/```\s*$/, "");
  let metadata: unknown;
  try { metadata = JSON.parse(raw); }
  catch (error) {
    const message = (error as SyntaxError).message;
    const position = /position (\d+)/i.exec(message);
    const prefix = text.slice(0, offset + (position ? Number(position[1]) : raw.length));
    const lines = prefix.split(/\r?\n/);
    const location = position || /end of JSON/i.test(message)
      ? `Строка ${lines.length}, столбец ${(lines.at(-1)?.length ?? 0) + 1}. ` : "";
    throw new Error(`Ошибка синтаксиса JSON. ${location}${message.replace(/ at position \d+.*$/i, "")}`);
  }
  const issues: ImpIssue[] = [];
  const modes = new Map<number, unknown>();
  const explicitMulti = new Set<number>();
  const feedback = new Map<number, { explanation?: unknown; explanations?: unknown }>();
  const plan = parseImportValue(metadata, issues, (value, number) => {
    const source = value as Record<string, unknown> | null;
    if (!source || source.teacherOnly === true || (source.type === "note" && source.teacherOnly !== false)) return;
    if (source.explanation !== undefined || source.explanations !== undefined)
      feedback.set(number, { explanation: source.explanation, explanations: source.explanations });
    if (source.choiceMode !== undefined) modes.set(number,source.choiceMode);
    if (source.multi === true || (source.options as { multi?: unknown } | undefined)?.multi === true) explicitMulti.add(number);
    for (const [field, limit] of Object.entries({ content: 50000, title: 1500, part: 80, topic: 120 })) {
      const fieldValue = source[field];
      if (typeof fieldValue === "string" && fieldValue.length > limit)
        throw new Error(`Задание №${number} в файле. Сократите поле ${field} до ${limit} символов.`);
    }
  }, { allowDrag: true, keepMedia: true });
  if (issues.length) {
    const messages = {
      type: "Укажите поддерживаемый тип задания в поле type. Список есть в инструкции к срезу.",
      content: "Поле content должно быть строкой. Разделяйте строки внутри неё через \\n.",
      empty: "Добавьте текст задания в поле content.",
    };
    throw new Error(issues.slice(0, 5).map(issue =>
      `Задание №${issue.n} в файле${issue.title ? ` «${issue.title}»` : ""}. ${messages[issue.reason]}`
    ).join("\n") + (issues.length > 5 ? `\nЕщё ошибок: ${issues.length - 5}.` : ""));
  }
  if (!plan || plan.units.length !== 1 || plan.units[0].lessons.length !== 1)
    throw new Error("В файле должен быть один срез с непустым массивом tasks.");
  const lesson = plan.units[0].lessons[0];
  const stages: Definition["stages"] = [];
  const fileNumbers: number[][] = [];
  for (const [index, rawTask] of lesson.tasks.entries()) {
    if (rawTask.teacherOnly) continue;
    const location = `Задание №${index + 1} в файле${rawTask.title ? ` «${rawTask.title.slice(0, 80)}»` : ""}.`;
    if (rawTask.section !== "lesson") throw new Error(`${location} Поменяйте section на lesson или удалите это поле.`);
    const checked = task.safeParse({
      type: rawTask.type === "test" && (explicitMulti.has(index + 1) || isMultipleChoice(rawTask.content)) ? "test-multi" : rawTask.type,
      choiceMode:modes.get(index+1), title: rawTask.title, content: rawTask.content, ...feedback.get(index + 1),
      topic: rawTask.options?.tags?.topicName, grammar: rawTask.options?.help?.grammar, key: rawTask.options?.teacherKey,
      nonum: rawTask.options?.nonum, media: rawTask.media, fixed: rawTask.options?.fixed,
    });
    if (!checked.success) {
      const issue = checked.error.issues[0];
      if (issue.path[0] === "type") {
        throw new Error(`${location} Тип «${rawTask.type}» не поддерживается в контрольных срезах. Выберите тип из инструкции.`);
      }
      if (issue.path[0] === "media") {
        throw new Error(`${location} Укажите рабочую ссылку HTTPS в src, url или content. Для image можно передать массив images.`);
      }
      if (issue.path[0] === "explanations" || issue.path[0] === "explanation")
        throw new Error(`${location} В explanation укажите текст до 1500 символов. В explanations передайте массив до 1000 элементов. На каждый ответ укажите строку до 1500 символов или null.`);
      const limit = issue.code === "too_big" ? ` Сократите текст до ${issue.maximum} символов.` : "";
      throw new Error(`${location} Проверьте поле ${issue.path.join(".")}.${limit}`);
    }
    const title = rawTask.part || "Тест";
    if (stages.at(-1)?.title !== title) {
      const warmup = /^warm[ -]?up$/i.test(title);
      stages.push({ title, graded: !warmup, hints: warmup, tasks: [] });
      fileNumbers.push([]);
    }
    stages.at(-1)!.tasks.push(checked.data);
    fileNumbers.at(-1)!.push(index + 1);
  }
  const subtopic = (metadata as { subtopic?: unknown }).subtopic;
  if (subtopic !== undefined && (typeof subtopic !== "string" || subtopic.trim().length > 160))
    throw new Error("Подтема в поле subtopic должна быть строкой длиной до 160 символов.");
  return validateDefinition({ version: 1, title: lesson.title, level: lesson.meta?.teacher?.level ?? "", subtopic, stages }, fileNumbers);
}

export type Answer = { value: string; unknown: boolean; first?: string; recording?: string };
export type Answers = Record<string, Answer>;
export const pointMark = z.object({
  max: z.number().positive().max(1000).multipleOf(0.01),
  score: z.number().min(0).multipleOf(0.01),
}).refine(mark => mark.score <= mark.max);
export type PointMark = z.infer<typeof pointMark> & {exact?:import("./master").Exact; suggested?:boolean};
export type Marks = Record<string, boolean | PointMark>;
export function checkpointRecommendation(correct: number, total: number, passPercent: number | null = checkpointPassPercent) {
  if (total <= 0 || passPercent === null) return null;
  return Math.round(correct * 100) * 100 >= Math.round(total * 100) * passPercent ? "passed" : "retake";
}
export function isCheckpointInstruction(type: Task["type"]) {
  return type === "info" || type === "text" || isCheckpointMaterial(type);
}

function checkpointScored(type: Task["type"], items: Item[]) {
  return !isCheckpointInstruction(type) && (type !== "mark" || !!items[0]?.targets?.length);
}

export function checkpointCards(definition: Definition) {
  return definition.stages.flatMap((stage, stageIndex) => stage.tasks.map((task, taskIndex) => {
    const id = `${stageIndex}:${taskIndex}`;
    const items = itemsForTask(task, id).map(({ sourceIndex, ...item }, index) => ({
      ...item, id: `${id}:${index}`, explanation: task.explanations?.[sourceIndex ?? index] || task.explanation,
    }));
    const instruction = isCheckpointInstruction(task.type);
    const choiceMode = task.type === "test-multi" ? task.choiceMode ?? (definition.assessmentVersion ? "one" : undefined) : undefined;
    const title = choiceMode ? [task.title === multipleChoiceInstruction ? "" : task.title, choicePrompt[choiceMode]].filter(Boolean).join(" ")
      : task.type === "test-multi" ? task.title || multipleChoiceInstruction : task.title;
    return {
      ...(choiceMode && {choiceMode}), id, stageIndex, taskIndex, stage: stage.title, graded: stage.graded && checkpointScored(task.type, items),
      type: task.type, title, topic: task.topic, help: stage.hints && !stage.graded ? task.grammar : undefined,
      instructions: instruction ? task.content : undefined, media: task.media, key: task.key, rule: task.grammar, items,
    };
  }));
}

/** Only presentation data goes to the learner. Input and navigation IDs still match the server. */
export function studentCards(definition: Definition) {
  const cards = checkpointCards(definition);
  const totals = definition.stages.map(() => 0);
  const positions = definition.stages.map(() => 0);
  for (const card of cards) {
    if (card.items.length > 0) totals[card.stageIndex]++;
  }
  return cards.map(({ key: _key, topic: _topic, rule: _rule, items, ...card }) => {
    const task = definition.stages[card.stageIndex].tasks[card.taskIndex];
    const media = card.media && {
      ...card.media,
      script: (task.type === "audio" || task.type === "video") && card.media.showScript ? card.media.script : undefined,
    };
    const parsed = task.type === "test" || task.type === "gap" || task.type === "drag" || task.type === "dropdown" || task.type === "errors" ? parse(task.type, task.content) : null;
    let input = 0;
    const lines = parsed?.kind === "gaps" ? parsed.lines.map(line => line.map(part => part.t === "text"
      ? { text: part.v }
      : task.type === "errors"
        ? { id: items[input++].id, wrong: part.options?.find(option => option && !part.answers.includes(option)) }
        : { id: items[input++].id, hint: part.hint }
    )) : undefined;
    return {
      ...card, media, type: task.type === "test-multi" ? "test" as const : task.type, multi: task.type === "test-multi", nonum: task.nonum, number: items.length > 0 ? positions[card.stageIndex]++ : -1,
      stageTotal: totals[card.stageIndex], dragBank: task.type === "drag" ? shuffle([...new Set(items.flatMap(item => item.accepted ?? []))].sort(), card.id) : undefined, lines, testContext: parsed?.kind === "test" ? parsed.context : undefined,
      items: items.map(({ accepted: _accepted, context: _context, targets: _targets, explanation: _explanation, options, ...item }) => ({
        ...item, options: task.type === "errors" ? undefined : options,
      })),
    };
  });
}

export function matchesCheckpointTemplate(template: { title: string; topic: string; definition: Definition }, query: string) {
  const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase().replace(/ё/g, "е");
  const { level, subtopic, stages } = template.definition;
  const terms = [template.title, template.topic, level, subtopic, ...stages.flatMap(stage => stage.tasks.map(task => task.topic))];
  const search = normalize(terms.filter(Boolean).join(" "));
  return normalize(query).trim().split(/\s+/).every(term => search.includes(term));
}

export function checkpointResult(definition: Definition, answers: Answers, marks: Marks = {}, multiMode: MultipleChoiceScoringMode = "per-option") {
  const topics = new Map<string, { correct: number; total: number }>();
  let correct = 0, total = 0, pending = 0;
  const rows = checkpointCards(definition).flatMap(card => card.items.map(item => {
    const answer = answers[item.id];
    const raw = answer?.value ?? "";
    const multi = card.type === "test-multi";
    const count = (multi ? item.options?.length : undefined) ?? item.sentence?.length ?? item.mark?.flat().filter(token => token.t === "w").length ?? 0;
    const decode = (input: string) => {
      const positions = sentenceOrder(input, count) ?? [];
      if (multi) return positions.sort((a, b) => a - b).map(index => item.options![index]).join("\n");
      if (item.mark) return markText(item.mark, positions);
      if (item.sentence) return item.order ? positions.map(index => item.sentence![index]).join("\n") : sentenceText(item.sentence, positions);
      return item.crossword ? input.replaceAll(".", "").toUpperCase() : input;
    };
    const order = item.sentence || item.mark ? sentenceOrder(raw, count) : null;
    const value = decode(raw);
    const first = answer?.first ? decode(answer.first) : undefined;
    const recording = card.type === "record" ? answer?.recording : undefined;
    const answered = answer?.unknown !== true && Boolean(card.type === "record" ? recording : value.trim());
    const manual = !item.accepted;
    const mark = marks[item.id];
    const custom = manual && typeof mark === "object" ? pointMark.safeParse(mark) : undefined;
    const max = custom?.success ? custom.data.max : multi ? item.accepted!.length : definition.assessmentVersion && manual && productive(card) ? 20 : 1;
    const scoresForMultipleChoice = multi
      ? multipleChoiceScores(answered ? raw : "", item.options!, item.accepted!) : undefined;
    const multiScore = card.choiceMode ? questionScore(card.choiceMode,answered ? raw : "",item.options!,item.accepted!) : scoresForMultipleChoice?.[max > 1 ? multiMode : "per-option"];
    let automatic: boolean | null = null;
    if (multiScore !== undefined) automatic = multiScore === max;
    else if (item.accepted) {
      automatic = answered && (item.mark ? item.targets?.length === order?.length && item.targets!.every(index => order?.includes(index))
        : item.order ? order?.length === count && value === item.accepted[0]
          : item.crossword ? raw.toUpperCase() === item.accepted[0]
            : card.type === "dictation" ? norm(value) === norm(item.accepted[0])
              : card.type === "errors" ? item.accepted.includes(value.trim())
                : item.options ? item.accepted.includes(value) : (!item.sentence || order?.length === count) && same(value, item.accepted));
    }
    let score: number | null;
    if (!answered) score = 0;
    else if (multiScore !== undefined) score = card.choiceMode && typeof mark === "boolean" ? (mark ? max : 0) : multiScore;
    else if (custom?.success) score = custom.data.score;
    else if (typeof mark === "boolean") score = Number(mark);
    else if (automatic !== null) score = Number(automatic);
    else score = null;
    pending += Number(score === null);
    if (card.graded) {
      total += Math.round(max * 100);
      correct += Math.round((score ?? 0) * 100);
      if (card.topic) {
        const count = topics.get(card.topic) ?? { correct: 0, total: 0 };
        count.total += Math.round(max * 100);
        count.correct += Math.round((score ?? 0) * 100);
        topics.set(card.topic, count);
      }
    }
    return { ...(definition.assessmentVersion && {assessmentVersion:definition.assessmentVersion}), id: item.id, type: card.type, question: item.question, context: item.context,
      ...((multi || (definition.assessmentVersion && card.type==="test")) && { choices: item.options }), stage: card.stage, stageIndex: card.stageIndex,
      graded: card.graded, topic: card.topic, questionTopic: card.topic?.trim() || definition.subtopic?.trim() || null,
      explanation: item.explanation, rule: item.explanation ? undefined : card.rule, automatic, first, value, unknown: answer?.unknown === true,
      ...(custom?.success && typeof mark === "object" && mark.exact && {exact:mark.exact}),
      ...(card.choiceMode && {automaticScore:multiScore}), answered, manual, max, score, multiScores: !card.choiceMode && max > 1 ? scoresForMultipleChoice : undefined, right: score === null ? null : score === max, recording,
      expected: item.accepted?.join(multi ? "\n" : " / "), key: card.key };
  }));
  return { ...(definition.assessmentVersion && { split:splitResult(rows) }), rows: rows.filter(row => row.type !== "mark" || row.expected), correct: correct / 100, total: total / 100, pending,
    topics: [...topics].map(([topic, counts]) => ({ topic, correct: counts.correct / 100, total: counts.total / 100 })) };
}

export function checkpointQuestionTopics(rows: Pick<ReturnType<typeof checkpointResult>["rows"][number], "graded" | "questionTopic" | "right">[]) {
  const topics = new Map<string | null, { assigned: number; correct: number; pending: number }>();
  for (const row of rows) {
    if (!row.graded) continue;
    const topic = topics.get(row.questionTopic) ?? { assigned: 0, correct: 0, pending: 0 };
    topic.assigned += 1;
    topic.correct += Number(row.right === true);
    topic.pending += Number(row.right === null);
    topics.set(row.questionTopic, topic);
  }
  return [...topics].map(([topic, counts]) => ({ topic, ...counts }));
}

type TopicCounts = ReturnType<typeof checkpointQuestionTopics>[number];
export type CheckpointTopicGroup = TopicCounts & { sources: (string | null)[]; details: CheckpointTopicGroup[]; practice?: boolean };

// The original two-topic grammar checkpoint used sibling labels for the four
// strands of Subject raising. Only fold them together in that syllabus.
const raisingStrands = new Set(["subject raising", "existential there", "reporting passive", "subject phrases"]);

export function checkpointTopicGroups(topics: TopicCounts[]) {
  const groups = new Map<string | null, CheckpointTopicGroup>();
  for (const item of topics) {
    const path = item.topic?.match(/^(.+?)\s*·\s*(.+)$/u);
    const topic = path?.[1].trim() || item.topic;
    const key = topic?.toLowerCase() ?? null;
    const group: CheckpointTopicGroup = groups.get(key) ?? { topic, assigned: 0, correct: 0, pending: 0, details: [], sources: [] };
    group.assigned += item.assigned;
    group.correct += item.correct;
    group.pending += item.pending;
    group.sources.push(item.topic);
    group.details.push({ ...item, sources: [item.topic], topic: path?.[2].trim() || item.topic, details: [] });
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.details.length === 1 && group.details[0].topic === group.topic) group.details = [];
  }
  const raising = groups.get("subject raising");
  if (raising && groups.get("infinitive phrases")?.details.length &&
      [...raisingStrands].every(name => groups.get(name)?.details.length)) {
    const strands = [...raisingStrands].map(name => groups.get(name)!);
    const sum = (field: "assigned" | "correct" | "pending") => strands.reduce((n, d) => n + d[field], 0);
    const forms = { ...raising, topic: "Infinitive forms" };
    groups.set("subject raising", { topic: raising.topic, assigned: sum("assigned"),
      correct: sum("correct"), pending: sum("pending"),
      sources: strands.flatMap(strand => strand.sources), details: [forms, ...strands.slice(1)] });
    for (const name of raisingStrands) if (name !== "subject raising") groups.delete(name);
    const communication = groups.get("communication");
    if (communication && communication.details.length === 2 &&
        communication.details.map(skill => skill.topic?.toLowerCase()).sort().join() === "speaking,writing") {
      communication.practice = true;
    }
  }
  return [...groups.values()];
}

export function checkpointTeacherRejected(row: { automatic: boolean | null; right: boolean | null; type: string }) {
  return row.type !== "test-multi" && row.automatic === true && row.right === false;
}

// Keep the original question order and full labels even when a group has been
// renamed for display or two strands contain a skill with the same name.
export function checkpointMistakes<T extends { graded: boolean; right: boolean | null }>(rows: T[]) {
  return rows.flatMap((row, index) => row.graded && row.right === false ? [{ row, number: index + 1 }] : []);
}

export function checkpointTopicMistakes<T extends { row: { questionTopic: string | null } }>(
  mistakes: T[], topic: CheckpointTopicGroup,
) {
  const sources = new Set(topic.sources);
  return mistakes.filter(({ row }) => sources.has(row.questionTopic));
}
