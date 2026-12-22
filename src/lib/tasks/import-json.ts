// Импорт готового урока или курса из JSON (например, подготовленного Claude по PDF) — без ИИ-разбора на платформе.
// Формат совпадает с заданиями конструктора: type + title + content в разметке платформы (см. HOWTO).

import { invalidErrorLine } from "./homework-shape";
import { HOWTO, cleanHomeworkContext, type HomeworkContext, isTaskTimerSeconds, isType, sectionTitle, TYPES, type TaskType } from "./catalog";
import { cleanInfo, type TInfo } from "./teacher-info";

/** Опции из файла: в том числе режим пропусков и закреплённые строки (0-based). */
export type ImpOpts = {
  homeworkContext?: HomeworkContext; aiTalk?: boolean; aiMins?: number; limitSec?: number;
  markRequired?: boolean; markable?: boolean; answer?: boolean; limitWords?: number; aipre?: boolean; nonum?: boolean; mode?: "drag"; help?: { vocab?: string; grammar?: string }; fixed?: number[]; teacherKey?: string; tags?: import("./tags").TaskTags };
type ImportOptions = { allowDrag?: boolean; keepMedia?: boolean };
type ImportedMedia = { urls: unknown[]; label?: unknown; images?: unknown; layout?: unknown; clipStart?: unknown; clipEnd?: unknown; script?: unknown; showScript?: unknown };
export type ImpTask = { type: TaskType; title: string; content: string; section?: "lesson" | "homework" | "words"; teacherOnly?: boolean; part?: string; options?: ImpOpts; media?: ImportedMedia };
/** Многострочная формулировка: до 1500 знаков, не больше одной пустой строки подряд. */
export const cleanTitle = (x: string) => x.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 1500);
const lines = (x: unknown) => (Array.isArray(x) ? x.map((v) => s(v, 300)).join("\n") : s(x, 3000)).trim();
// Read the same allowlist at the JSON boundary and on server-side lesson creation.
function conditions(o: ImpOpts | undefined, type: string): ImpOpts {
  const result: ImpOpts = {};
  const context = cleanHomeworkContext(o?.homeworkContext);
  if (context) result.homeworkContext = context;
  if (type === "speak" && o?.aiTalk === true) {
    result.aiTalk = true;
    if (typeof o.aiMins === "number" && Number.isInteger(o.aiMins) && o.aiMins > 0 && o.aiMins <= 60)
      result.aiMins = o.aiMins;
  } else if (["letters", "record", "speak"].includes(type) && isTaskTimerSeconds(o?.limitSec)) {
    result.limitSec = o.limitSec;
  }
  return result;
}

/** Опции, пришедшие с клиента при создании книги: те же ограничения, что и в конструкторе. */
export function cleanOpts(o: ImpOpts | undefined, type: string): ImpOpts {
  if (!o || typeof o !== "object") return {};
  const h = o.help && typeof o.help === "object" ? { vocab: s(o.help.vocab, 3000).trim(), grammar: s(o.help.grammar, 3000).trim() } : null;
  return {
    ...conditions(o, type),
    ...(typeof o.markRequired === "boolean" && (type === "text" || type === "mark") ? { markRequired: o.markRequired } : {}),
    ...(o.markable === true && type === "text" ? { markable: true } : {}),
    ...(o.answer === true && type === "image" ? { answer: true } : {}),
    ...(type === "image" && o.answer === true && typeof o.limitWords === "number" && o.limitWords > 0 ? { limitWords: Math.round(o.limitWords) } : {}),
    ...(type === "image" && o.answer === true && o.aipre === true ? { aipre: true } : {}),
    ...(o.nonum === true ? { nonum: true } : {}),
    ...(type === "gap" && o.mode === "drag" ? { mode: "drag" } : {}),
    ...(typeof o.teacherKey === "string" && o.teacherKey.trim() ? { teacherKey: o.teacherKey.trim().slice(0, 5000) } : {}),
    ...(h && (h.vocab || h.grammar) ? { help: { ...(h.vocab ? { vocab: h.vocab } : {}), ...(h.grammar ? { grammar: h.grammar } : {}) } } : {}),
    ...(o.tags ? { tags: o.tags } : {}),
    ...(type === "textorder" && Array.isArray(o.fixed) ? { fixed: [...new Set(o.fixed.filter((v) => Number.isInteger(v) && v >= 0 && v < 200))].sort((a, b) => a - b) } : {}),
  };
}
function opts(o: Record<string, unknown>, type: string): ImpOpts | undefined {
  const options = o.options as ImpOpts | undefined;
  const r = conditions(options, type);
  const required = o.markRequired ?? options?.markRequired;
  if ((o.markable ?? options?.markable) === true && type === "text") r.markable = true;
  if (type === "image" && (o.answer ?? options?.answer) === true) {
    r.answer = true;
    const limit = o.limitWords ?? options?.limitWords;
    if (typeof limit === "number" && limit > 0) r.limitWords = Math.round(limit);
    if ((o.aipre ?? options?.aipre) === true) r.aipre = true;
  }
  if (typeof required === "boolean" && (type === "mark" || type === "text")) r.markRequired = required;
  if (o.nonum === true) r.nonum = true;
  if (type === "gap" && (o.options as { mode?: unknown } | null | undefined)?.mode === "drag") r.mode = "drag";
  const kv = o.teacherKey ?? o.key; // ответы для учителя: строка или список строк
  const key = typeof kv === "string" || Array.isArray(kv) ? lines(kv) : "";
  if (key) r.teacherKey = key.slice(0, 5000);
  const h = (o.help ?? o.usefulPhrases ?? null) as Record<string, unknown> | null;
  if (h && typeof h === "object") { const vocab = lines(h.vocab ?? h.vocabulary), grammar = lines(h.grammar ?? h.patterns); if (vocab || grammar) r.help = { ...(vocab ? { vocab } : {}), ...(grammar ? { grammar } : {}) }; }
  // в файле строки нумеруются с 1 (первая, последняя…), на платформе — с 0; "last" — последняя строка
  if (type === "textorder" && Array.isArray(o.fixed)) {
    const n = String(o.content ?? "").split("\n").filter((l) => l.trim()).length;
    const f = [...new Set(o.fixed.map((v) => (v === "last" ? n : Number(v)) - 1).filter((v) => Number.isInteger(v) && v >= 0 && v < n))].sort((a, b) => a - b);
    if (f.length) r.fixed = f;
  }
  // A serialized Task uses zero-based indices under options, unlike the authoring format.
  if (type === "textorder" && !Array.isArray(o.fixed) && Array.isArray(options?.fixed)) {
    const fixed = cleanOpts({ fixed: options.fixed }, type).fixed;
    if (fixed?.length) r.fixed = fixed;
  }
  // тема задания из файла (её потом сверит со справочником «Разметить темы»)
  const topic = s(o.topic, 120).trim();
  const skill = o.skill ?? options?.tags?.skill;
  if (topic) r.tags = { topicName: topic };
  if (typeof skill === "string" && ["grammar", "vocabulary", "reading", "listening", "writing", "speaking"].includes(skill))
    r.tags = { ...r.tags, skill: skill as import("./tags").TagSkill };
  return Object.keys(r).length ? r : undefined;
}
/** meta урока: блок «Для учителя», длительность, подзаголовок — не задания, ученик их не видит. */
export type ImpMeta = { teacher?: TInfo; duration?: number; subtitle?: string };
/** Проблема с отдельным заданием файла: оно пропущено, остальные загружаются. */
export type ImpIssue = { lesson: string; n: number; title: string; reason: "type" | "content" | "empty" };
export type ImpPlan = { title?: string; level?: string; units: { title: string; lessons: { title: string; tasks: ImpTask[]; meta?: ImpMeta }[] }[]; issues?: ImpIssue[] };
/** Сколько заданий в каждом разделе (для сводки перед загрузкой и после). */
export const countBySection = (tasks: { section?: string }[]) => ({
  lesson: tasks.filter((x) => (x.section ?? "lesson") === "lesson").length,
  homework: tasks.filter((x) => x.section === "homework").length,
  words: tasks.filter((x) => x.section === "words").length,
});
/** Сколько слов в наборах слов (по строке на слово). */
export const wordCount = (tasks: ImpTask[]) => tasks.filter((x) => x.type === "wordset").reduce((a, x) => a + x.content.split("\n").filter((l) => l.trim()).length, 0);
/** Сколько заданий одного урока платформа принимает за раз. */
export const MAX_TASKS = 300;

const s = (x: unknown, n: number) => (typeof x === "string" ? x : x == null ? "" : String(x)).slice(0, n);
// одно плохое задание пропускается с пометкой, остальные (в том числе домашка и слова после него) загружаются
function mediaFrom(o: Record<string, unknown>, type: TaskType): ImportedMedia | undefined {
  if (type === "dictation") {
    const urls = o.audio;
    if (urls === undefined) return;
    return { urls: Array.isArray(urls) ? urls : [urls] };
  }
  if (type !== "image" && type !== "video" && type !== "audio" && type !== "link") return;
  const options = (o.options ?? {}) as Record<string, unknown>;
  const images = o.images ?? options.images;
  const source = o.src ?? o.url ?? options.src ?? options.url;
  if (type === "image" && Array.isArray(images)) return {
    urls: images.map(image => typeof image === "string" ? image : image?.src),
    images: images.map(image => ({ caption: image?.caption, size: image?.size })),
    layout: o.layout ?? options.layout,
  };
  return {
    urls: source !== undefined ? [source] : typeof o.content === "string" ? o.content.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [],
    label: o.label ?? options.label,
    clipStart: o.clipStart ?? options.clipStart,
    clipEnd: o.clipEnd ?? options.clipEnd,
    script: o.script ?? options.script,
    showScript: o.showScript ?? options.showScript,
  };
}
function task(x: unknown, bad?: (reason: ImpIssue["reason"]) => void, importOptions?: ImportOptions): ImpTask | null {
  const o = (x ?? {}) as Record<string, unknown>;
  const type = s(o.type, 20);
  if (!isType(type) || (TYPES[type].g === "tech" && !(type === "drag" && importOptions?.allowDrag))) { bad?.("type"); return null; }
  if (o.content != null && typeof o.content !== "string") { bad?.("content"); return null; }
  if (!["image", "audio", "video", "link", "divider"].includes(type) && !String(o.content ?? "").trim() && !String(o.title ?? "").trim()) { bad?.("empty"); return null; }
  if (type === "errors" && !importOptions?.keepMedia && invalidErrorLine(s(o.content, 50000))) { bad?.("content"); return null; }
  const sec = o.section === "homework" || o.section === "words" ? o.section : "lesson";
  const privateInCheckpoint = importOptions?.keepMedia && (o.options as { teacherOnly?: unknown } | undefined)?.teacherOnly === true;
  const part = importOptions?.keepMedia ? s(o.part, 80) : sectionTitle(o.part);
  return { type, title: cleanTitle(s(o.title, 3000)), content: s(o.content, 50000), section: sec, teacherOnly: privateInCheckpoint || o.teacherOnly === true || (type === "note" && o.teacherOnly !== false) || undefined, /* заметки — по умолчанию только учителю */ part: part || undefined, options: opts(o, type), ...(importOptions?.keepMedia ? { media: mediaFrom(o, type) } : {}) };
}
const tasksOf = (x: unknown, lesson = "", issues?: ImpIssue[], beforeTask?: (value: unknown, number: number) => void, importOptions?: ImportOptions) =>
  Array.isArray(x) ? x.map((t, i) => {
    beforeTask?.(t, i + 1);
    return task(t, (reason) => issues?.push({ lesson, n: i + 1, title: s((t as { title?: unknown })?.title, 80), reason }), importOptions);
  }).filter((t): t is ImpTask => !!t) : [];

/** Разбирает текст: JSON урока ({title, tasks}), нескольких уроков ({lessons}) или курса ({units}). null — это не JSON такого вида. */
export function parseImport(text: string): ImpPlan | null {
  const raw = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  if (!raw.startsWith("{") && !raw.startsWith("[")) return null;
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return null; }
  return parseImportValue(j);
}

/** Shared normalization for importers that need to report JSON syntax separately. */
export function parseImportValue(j: unknown, issues: ImpIssue[] = [], beforeTask?: (value: unknown, number: number) => void, importOptions?: ImportOptions): ImpPlan | null {
  if (!j || typeof j !== "object") return null;
  // одно упражнение ({ "type": …, "title": …, "content": … }) — как урок из одного задания
  const one = !Array.isArray(j) && j && typeof j === "object" && typeof (j as Record<string, unknown>).type === "string" && !("tasks" in (j as object));
  const o = (Array.isArray(j) ? { tasks: j } : one ? { tasks: [j] } : j) as Record<string, unknown>;
  const lesson = (l: unknown, i: number) => {
    const x = (l ?? {}) as Record<string, unknown>;
    const teacher = cleanInfo({ level: x.level ?? o.level, ...((x.teacher ?? {}) as object) });
    const duration = Number(x.duration ?? x.durationMin ?? 0) || undefined;
    const meta: ImpMeta = { ...(Object.keys(teacher).length ? { teacher } : {}), ...(duration ? { duration } : {}), ...(x.subtitle ? { subtitle: s(x.subtitle, 160) } : {}) };
    const title = s(x.title, 160) || `Lesson ${i + 1}`;
    return { title, tasks: tasksOf(x.tasks, title, issues, beforeTask, importOptions), ...(Object.keys(meta).length ? { meta } : {}) };
  };
  let units: ImpPlan["units"] = [];
  if (Array.isArray(o.units)) units = o.units.map((u, i) => { const x = (u ?? {}) as Record<string, unknown>; return { title: s(x.title, 120) || `Unit ${i + 1}`, lessons: Array.isArray(x.lessons) ? x.lessons.map(lesson) : [] }; });
  else if (Array.isArray(o.lessons)) units = [{ title: s(o.unit, 120) || s(o.title, 120) || "Unit 1", lessons: o.lessons.map(lesson) }];
  else if (Array.isArray(o.tasks)) units = [{ title: s(o.unit, 120) || "Unit 1", lessons: [lesson(o, 0)] }];
  else return null;
  units = units.map((u) => ({ ...u, lessons: u.lessons.filter((l) => l.tasks.length) })).filter((u) => u.lessons.length);
  return units.length ? { title: s(o.course ?? (Array.isArray(o.units) ? o.title : ""), 120) || undefined, level: s(o.level, 40) || undefined, units, ...(issues.length ? { issues } : {}) } : null;
}

/** Инструкция для Claude (или другого ИИ): как подготовить JSON, который платформа примет без правок. */
export function importPrompt(scope: "lesson" | "exercise" = "lesson") {
  const types = (Object.keys(TYPES) as TaskType[]).filter((k) => TYPES[k].g !== "tech" && HOWTO[k] && !["image", "audio", "video", "picture"].includes(k));
  const markup = types.map((k) => `- "${k}" — ${TYPES[k].en}. ${HOWTO[k]![0]}`).join("\n");
  if (scope === "exercise") return `Turn the exercise I give you into exactly ONE VibeOn exercise. Output only a valid JSON object, without Markdown fences or a lesson wrapper:
{"type":"gap","title":"Complete the sentences in the past simple","content":"We [went](go) home yesterday."}

Choose the task type below that matches what the student does. Keep the original instruction, order, questions and options. Preserve provided answers, or fill missing answers from the exercise itself. Put answers in the platform's content markup. For a test, mark correct options with * and separate questions with a blank line. For a dropdown, use [wrong/right*] and mark exactly one correct option. For a gap, use [answer](hint) when a hint is given. Escape line breaks as \\n inside JSON strings. Leave title empty where there is no student-facing instruction.

Task types and markup:
${markup}`;
  return `You are preparing an English lesson for the VibeOn teaching platform. I will give you my lesson materials (for example, a PDF). Turn them into ONE JSON object that the platform can import as is.

Format:
{
  "title": "Lesson title",
  "subtitle": "Short topic line, e.g. Vocabulary: work",
  "level": "B1",
  "duration": 60,
  "teacher": {
    "info": "Lesson info for the teacher: topic, who it is for, materials, anything technical",
    "aims": {
      "main": "The overall aim of the lesson",
      "vocabulary": "Vocabulary aim",
      "grammar": "Grammar aim",
      "skills": "Skills aim (speaking, reading, listening, writing)"
    },
    "overview": "Lesson overview: stages in order with minutes, e.g.\\n1. Lead-in (5 min) — ...\\n2. Vocabulary (10 min) — ...",
    "notes": "Any other comments for the teacher"
  },
  "tasks": [
    { "type": "speak", "part": "Lead-in", "title": "Discuss in pairs", "content": "..." },
    { "type": "text", "part": "Reading", "title": "Read the text", "content": "..." },
    { "type": "gap", "part": "Reading", "title": "Complete the sentences", "content": "..." },
    { "type": "wordset", "section": "words", "title": "New words", "content": "word — перевод — example sentence\\n..." },
    { "type": "gap", "section": "homework", "title": "Homework: complete the sentences", "content": "..." }
  ]
}

Three places, do not mix them up:
1. "teacher" — everything only for the teacher: lesson info, level, timing, aims, overview of stages, teacher comments and tips. NEVER put this into "tasks". Level → "level", length in minutes → "duration".
2. "tasks" with "section": "lesson" (or no section) — what the student does in class. "part" = the lesson stage ("Lead-in", "Vocabulary", "Reading", "Grammar", "Speaking", "Writing"…); tasks with the same part are grouped together.
3. "tasks" with "section": "homework" — EVERY homework exercise from the material must go here, each as a separate task. "tasks" with "section": "words" — the lesson's new words: ONE "wordset" task with ALL target vocabulary of the lesson (word — Russian translation — example sentence, one word per line). If the material has a vocabulary box, word list or glossary, it must be in "words". If the material has no homework, add none.

Rules:
- Set "nonum": true on an exercise when its questions or rows should have no internal numbers.
- For a "gap" exercise where students move words from a word bank, set "options": { "mode": "drag" }. Omit it when students type their answers.
- Keep the order of the original lesson. Do not invent new exercises and do not drop any; keep the original wording and answers.
- "title" — the task instruction the student sees (in English). It must NAME the target topic of the exercise, e.g. "Complete the sentences with the correct form of the verb to be", "Open the brackets: Present Perfect or Present Perfect Continuous" — keep the original meaning, just add the topic if it is missing.
- "topic" — for every exercise, the grammar or vocabulary topic it trains (short, English), e.g. "Present Perfect vs Past Simple", "Phrasal verbs: travel"; "skill" — grammar | vocabulary | reading | listening | writing | speaking. Tasks with a title get a task number; if a block has no instruction (a question card, a text, a picture), leave "title" empty — it will have no number.
- "Useful language", "support words", "phrases to help you" and similar boxes → a separate "vocab" task placed right after the task it supports (same "part"); it is shown as a coloured frame with no task number. Put the box heading (if any) into "title".
- Formatting inside "content" and "title": **bold**, *italic*, __underline__, ==highlight==, and colour {blue}text{/} (blue, red, green, purple, orange). Keep the emphasis of the original material (e.g. key words in bold, examples in italics).
- "content" — the task body in the platform markup for its type (below). Use \\n for new lines. Answers must be inside the markup, not in a separate key.
- "title" may have several lines: use \\n between lines and \\n\\n for an empty line between paragraphs (e.g. a situation, then the instruction).
- "help" — a "Useful phrases" box for a reading, writing or speaking task, hidden under a button until the student needs it: "help": { "vocab": "phrase one\\nphrase two", "grammar": "pattern one\\npattern two" } (one item per line). Use it when the material gives language support for THAT task; a box that stands on its own as a separate block on the page is still a "vocab" task.
- "teacherKey" — answers for the teacher that the student must not see, for tasks whose answers are not in the markup (e.g. "find phrases in the text", open questions, discussion): "teacherKey": "1 — to be honest\\n2 — as far as I know". The teacher opens them with a button.
- Comments in the middle of the lesson that are not exercises (an introduction to a situation, "Now you will read about four people who…", a short explanation before a stage) → an "info" task: no task number, soft background; "title" optional.
- "speak" tasks: by default the student records an answer (a monologue).
- "markable": true on a "text" task — the student can tap words in the text to highlight them (a free tool for working with a text, no right answers). Use it when the material asks to underline or highlight words in a text.
- "fixed" on a "textorder" task — line numbers (from 1) that stay in place and are not shuffled, e.g. "fixed": [1, "last"] for a dialogue whose first and last lines are given.
- "teacherOnly": true — only for a teacher note that must stay next to a specific task (answer key, tip). General lesson information goes to "teacher", not here. Every "note" task is hidden from the student automatically; add "teacherOnly": false only if the student must see that note.
- Pictures, audio and video can't go into JSON: where the material has one, add a task { "type": "note", "teacherOnly": true, "part": "<stage>", "title": "Add media", "content": "Add the picture/audio here: <short description, page number>" }.
- If several lessons: { "lessons": [ { "title": "...", "teacher": {...}, "tasks": [...] }, ... ] }.
- If I ask for ONE exercise only (to add to an existing lesson): output just that task object, e.g. { "type": "gap", "title": "Complete the sentences", "content": "...", "options": {} } — no lesson wrapper.
- Before answering, check: is there a "teacher" block? Are all homework exercises in "homework"? Are all new words in one "wordset" in "words"?
- Output only the JSON, no comments before or after it.

Task types and markup:
${markup}`;
}
