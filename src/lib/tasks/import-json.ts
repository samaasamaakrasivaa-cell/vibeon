// Импорт готового урока или курса из JSON (например, подготовленного Claude по PDF) — без ИИ-разбора на платформе.
// Формат совпадает с заданиями конструктора: type + title + content в разметке платформы (см. HOWTO).

import { isFreeSort } from "@/lib/tasks/free-columns";
import { supportsMaterialAnswer } from "@/lib/tasks/image-answer";
import { invalidErrorLine } from "./homework-shape";
import { HOWTO, cleanHomeworkContext, isTaskTimerSeconds, isType, sectionTitle, TYPES, type TaskOptions, type TaskType } from "./catalog";
import { cleanTags } from "./tags";
import { MAX_BUILDER_TITLE, normalizeJsonTest } from "./builder-validation";
import { cleanInfo, type TInfo } from "./teacher-info";

/** Общий разрешённый набор настроек импортированного задания. Имена совпадают с редактором. */
export type ImpOpts = TaskOptions;
type ImportOptions = { allowDrag?: boolean; keepMedia?: boolean };
type ImportedMedia = { urls: unknown[]; label?: unknown; images?: unknown; layout?: unknown; clipStart?: unknown; clipEnd?: unknown; script?: unknown; showScript?: unknown };
export type ImpTask = { type: TaskType; title: string; content: string; section?: "lesson" | "homework" | "words"; teacherOnly?: boolean; part?: string; options?: ImpOpts; media?: ImportedMedia };
/** Многострочная формулировка: до 1500 знаков, не больше одной пустой строки подряд. */
export const normalizedTitle = (x: string) => x.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
export const cleanTitle = (x: string) => normalizedTitle(x).slice(0, MAX_BUILDER_TITLE);
const record = (x: unknown): Record<string, unknown> => x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : {};
const text = (x: unknown) => typeof x === "string" ? x : "";
const lines = (x: unknown) => (Array.isArray(x) ? x.map(v => text(v)).join("\n") : text(x)).trim();

export const MAX_IMPORT_UNITS = 40;
export const MAX_IMPORT_LESSONS = 20;
export const MAX_IMPORT_IMAGES = 30;

/** Option fidelity: keep supported values, not arbitrary fields from an untrusted JSON file. */
export function cleanOpts(o: ImpOpts | undefined, type: string): ImpOpts {
  if (!o || typeof o !== "object") return {};
  const r: ImpOpts = {};
  const context = cleanHomeworkContext(o.homeworkContext);
  if (context) r.homeworkContext = context;
  for (const key of ["hidden", "nonum", "noreveal", "split", "showScript", "ns", "check", "multi", "teacherOnly", "aipre", "ai"] as const) {
    if (o[key] === true) r[key] = true;
  }
  if (o.checkMode === "instant" || o.checkMode === "button") r.checkMode = o.checkMode;
  if (type === "gap" && o.mode === "drag") r.mode = "drag";
  if (typeof o.markRequired === "boolean" && (type === "text" || type === "mark")) r.markRequired = o.markRequired;
  if (type === "text" && o.markable === true) r.markable = true;
  if ((type === "image" || supportsMaterialAnswer(type)) && o.answer === true) r.answer = true;
  if (type === "speak" && o.aiTalk === true) r.aiTalk = true;
  if (typeof o.limitWords === "number" && Number.isFinite(o.limitWords) && o.limitWords > 0) r.limitWords = Math.round(o.limitWords);
  if (typeof o.seriesSize === "number" && Number.isFinite(o.seriesSize) && o.seriesSize > 0 && o.seriesSize < 50) r.seriesSize = Math.round(o.seriesSize);
  if (["letters", "record", "speak"].includes(type) && isTaskTimerSeconds(o.limitSec) && !(type === "speak" && o.aiTalk)) r.limitSec = o.limitSec;
  if (typeof o.aiMins === "number" && Number.isInteger(o.aiMins) && o.aiMins > 0 && o.aiMins <= 60 && (r.aiTalk || r.ai)) r.aiMins = o.aiMins;
  for (const key of ["script", "src", "url", "label", "aiPrompt", "aiGoal", "aiWords", "teacherKey"] as const) {
    if (typeof o[key] === "string" && o[key]!.trim()) r[key] = o[key]!.trim();
  }
  if (Array.isArray(o.images)) r.images = o.images.map(im => ({
    src: text(im?.src).trim(),
    ...(text(im?.caption).trim() ? { caption: text(im.caption).trim() } : {}),
    ...(im?.size === "s" || im?.size === "l" ? { size: im.size } : {}),
  }));
  if (Array.isArray(o.pics)) r.pics = o.pics.map(url => text(url).trim());
  if (o.layout === "carousel" || o.layout === "stack") r.layout = o.layout;
  if (typeof o.clipStart === "number" && Number.isInteger(o.clipStart) && o.clipStart >= 0 && o.clipStart < 86400) r.clipStart = o.clipStart;
  if (typeof o.clipEnd === "number" && Number.isInteger(o.clipEnd) && o.clipEnd > (r.clipStart ?? 0) && o.clipEnd < 86400) r.clipEnd = o.clipEnd;
  if (o.help && typeof o.help === "object") {
    const vocab = text(o.help.vocab).trim(), grammar = text(o.help.grammar).trim();
    if (vocab || grammar) r.help = { ...(vocab ? { vocab } : {}), ...(grammar ? { grammar } : {}), ...(o.help.hidden === true ? { hidden: true } : {}) };
  }
  const tags = cleanTags(o.tags);
  if (tags) r.tags = tags;
  if (type === "textorder" && Array.isArray(o.fixed)) r.fixed = [...new Set(o.fixed.filter(v => Number.isInteger(v) && v >= 0 && v < 200))].sort((a,b) => a-b);
  if (isFreeSort(type)) {
    delete r.checkMode;
    delete r.teacherKey;
    delete r.check;
    delete r.aipre;
    delete r.ai;
  }
  return r;
}

function opts(o: Record<string, unknown>, type: string, keepMedia = false): ImpOpts | undefined {
  const options = record(o.options);
  const source = { ...o, ...options } as ImpOpts;
  // Privacy is monotonic. A true flag at either supported location must never be downgraded by false at the other.
  source.hidden = o.hidden === true || options.hidden === true;
  delete source.teacherOnly; // canonical top-level flag, resolved by task()
  const key = lines(o.teacherKey ?? o.key ?? options.teacherKey);
  if (key) source.teacherKey = key;
  const outerHelp = record(o.help ?? o.usefulPhrases), nestedHelp = record(options.help);
  const vocab = lines(outerHelp.vocab ?? outerHelp.vocabulary ?? nestedHelp.vocab),
    grammar = lines(outerHelp.grammar ?? outerHelp.patterns ?? nestedHelp.grammar);
  source.help = vocab || grammar ? { ...(vocab ? { vocab } : {}), ...(grammar ? { grammar } : {}),
    ...(outerHelp.hidden === true || nestedHelp.hidden === true ? { hidden: true } : {}) } : undefined;
  if (type === "textorder" && Array.isArray(o.fixed)) {
    const n = String(o.content ?? "").split("\n").filter(l => l.trim()).length;
    source.fixed = [...new Set(o.fixed.map(v => (v === "last" ? n : Number(v)) - 1).filter(v => Number.isInteger(v) && v >= 0 && v < n))].sort((a,b) => a-b);
  }
  const topic = text(o.topic).trim(), skill = o.skill ?? record(options.tags).skill;
  source.tags = { ...record(options.tags), ...(topic ? { topicName: topic } : {}),
    ...(typeof skill === "string" && ["grammar","vocabulary","reading","listening","writing","speaking"].includes(skill) ? { skill: skill as import("./tags").TagSkill } : {}) };

  if (!keepMedia) {
    // All ordinary imports share the same representation. Preserve malformed/missing entries for validation.
    const raw = o.images ?? options.images;
    const url = o.src ?? o.url ?? options.src ?? options.url;
    const fallback = typeof o.content === "string" ? o.content.split(/\r?\n/).map(x => x.trim()).filter(Boolean) : [];
    if (type === "image") {
      const images = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : url !== undefined ? [url] : fallback;
      source.images = images.map(im => typeof im === "string" ? { src: im } : { src: text(record(im).src), caption: text(record(im).caption), size: record(im).size as "s" | "l" });
    }
    if (type === "audio" || type === "video") source.src = typeof url === "string" ? url : fallback[0];
    if (type === "link") source.url = typeof url === "string" ? url : fallback[0];
  } else {
    // Checkpoint importer validates media independently using raw media data.
    delete source.images; delete source.pics; delete source.src; delete source.url;
  }
  const r = cleanOpts(source, type);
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
import { decodeSet, importSet, prefix, validSet } from "./wordset";
export const wordCount = (tasks: ImpTask[]) => tasks.filter((x) => x.type === "wordset").reduce((a, x) => a + (decodeSet(x.content)?.entries.length ?? x.content.split("\n").filter((l) => l.trim()).length), 0);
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
  const o = { ...((x ?? {}) as Record<string, unknown>) };
  const type = s(o.type, 20);
  if (type === "wordset") {
    if (o.entries !== undefined || o.wordset !== undefined) {
      if (o.content != null && o.content !== "") { bad?.("content"); return null; }
      o.content = importSet(o.entries, o.wordset ?? {});
      if (!o.content) { bad?.("content"); return null; }
    }
    if (typeof o.content==="string" && o.content.startsWith(prefix) &&
        (o.content.length>50000 || !validSet(decodeSet(o.content)))) { bad?.("content"); return null; }
  }
  if (!isType(type) || (importOptions?.keepMedia && TYPES[type].g === "tech" && !(type === "drag" && importOptions?.allowDrag))) { bad?.("type"); return null; }
  if (o.content != null && typeof o.content !== "string") { bad?.("content"); return null; }
  if (!["image", "audio", "video", "link", "divider"].includes(type) && !String(o.content ?? "").trim() && !String(o.title ?? "").trim()) { bad?.("empty"); return null; }
  if (type === "errors" && !importOptions?.keepMedia && invalidErrorLine(text(o.content))) { bad?.("content"); return null; }
  if (!importOptions?.keepMedia && o.section !== undefined && !["lesson", "homework", "words"].includes(String(o.section))) { bad?.("content"); return null; }
  const sec = o.section === "homework" || o.section === "words" ? o.section : "lesson";
  const nestedPrivate = record(o.options).teacherOnly;
  const part = importOptions?.keepMedia ? s(o.part, 80) : sectionTitle(o.part);
  return { type, title: normalizedTitle(text(o.title)), content: type === "test" && !importOptions?.keepMedia ? normalizeJsonTest(text(o.content)) : text(o.content), section: sec, teacherOnly: nestedPrivate === true || o.teacherOnly === true || (type === "note" && o.teacherOnly !== false && nestedPrivate !== false) || undefined, /* заметки — по умолчанию только учителю */ part: part || undefined, options: opts(o, type, importOptions?.keepMedia), ...(importOptions?.keepMedia ? { media: mediaFrom(o, type) } : {}) };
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

export type ImportMode = "lesson" | "section" | "exercises";
export type ImportDestination =
  | { mode: "lesson"; title: string; placement: "current" | "new"; allowDuplicates?: boolean }
  | { mode: "section"; title: string; mergeId?: string; allowDuplicates?: boolean }
  | { mode: "exercises"; beforeTaskId?: string; allowDuplicates?: boolean };

/** Infer the intent of old JSON, but keep the choice editable. Explicit importKind
 * never depends on task.part heuristics. Multi-lesson documents stay in BookImport. */
export function inspectLessonImport(raw: string, plan: ImpPlan) {
  let value: unknown;
  try { value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "")); }
  catch { return null; }
  const o = record(value);
  const declared = o.importKind;
  if (declared !== undefined && declared !== "lesson" && declared !== "section" && declared !== "exercises") return null;
  const lessons = plan.units.flatMap(u => u.lessons);
  const multiple = Array.isArray(o.units) || Array.isArray(o.lessons) || lessons.length !== 1;
  const tasks = lessons[0]?.tasks ?? [];
  const parts = [...new Set(tasks.map(t => sectionTitle(t.part)).filter(Boolean))];
  const title = text(o.title).trim();
  const whole = Boolean(o.teacher || o.duration || o.durationMin || o.subtitle || o.level || tasks.some(t => t.section !== "lesson") || parts.length > 1);
  const mode: ImportMode = declared === "lesson" || declared === "section" || declared === "exercises" ? declared :
    Array.isArray(value) || typeof o.type === "string" ? "exercises" : whole ? "lesson" : parts.length === 1 ? "section" : title ? "lesson" : "exercises";
  return { mode, title: mode === "section" ? (title || parts[0] || "") : title, multiple };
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
    const meta: ImpMeta = { ...(Object.keys(teacher).length ? { teacher } : {}), ...(duration ? { duration } : {}), ...(x.subtitle ? { subtitle: importOptions?.keepMedia ? s(x.subtitle, 160) : text(x.subtitle) } : {}) };
    const title = text(x.title).trim() || `Lesson ${i + 1}`;
    return { title, tasks: tasksOf(x.tasks, title, issues, beforeTask, importOptions), ...(Object.keys(meta).length ? { meta } : {}) };
  };
  let units: ImpPlan["units"] = [];
  if (Array.isArray(o.units)) units = o.units.map((u, i) => { const x = (u ?? {}) as Record<string, unknown>; return { title: text(x.title).trim() || `Unit ${i + 1}`, lessons: Array.isArray(x.lessons) ? x.lessons.map(lesson) : [] }; });
  else if (Array.isArray(o.lessons)) units = [{ title: (importOptions?.keepMedia ? s(o.unit, 120) || s(o.title, 120) : text(o.unit).trim() || text(o.title).trim()) || "Unit 1", lessons: o.lessons.map(lesson) }];
  else if (Array.isArray(o.tasks)) units = [{ title: (importOptions?.keepMedia ? s(o.unit, 120) : text(o.unit).trim()) || "Unit 1", lessons: [lesson(o, 0)] }];
  else return null;
  if (!importOptions?.keepMedia) for (const unit of units) {
    if (!unit.lessons.length) issues.push({ lesson: unit.title, n: 0, title: unit.title, reason: "empty" });
    for (const lesson of unit.lessons) if (!lesson.tasks.length && !issues.some(issue => issue.lesson === lesson.title))
      issues.push({ lesson: lesson.title, n: 0, title: lesson.title, reason: "empty" });
  }
  units = units.map((u) => ({ ...u, lessons: u.lessons.filter((l) => l.tasks.length) })).filter((u) => u.lessons.length);
  return units.length ? { title: (importOptions?.keepMedia ? s(o.course ?? (Array.isArray(o.units) ? o.title : ""), 120) : text(o.course ?? (Array.isArray(o.units) ? o.title : "")).trim()) || undefined, level: (importOptions?.keepMedia ? s(o.level, 40) : text(o.level).trim()) || undefined, units, ...(issues.length ? { issues } : {}) } : null;
}

/** Инструкция для Claude (или другого ИИ): как подготовить JSON, который платформа примет без правок. */
export function importPrompt(scope: "lesson" | "section" | "exercise" | "exercises" = "lesson") {
  const types = (Object.keys(TYPES) as TaskType[]).filter((k) => TYPES[k].g !== "tech" && HOWTO[k] && !["image", "audio", "video", "picture"].includes(k));
  const markup = `- For wordset use "entries":[{"word":"take part","translation":"участвовать","definition":"to join an activity","examples":["I take part in a race.","We take part every year."]}], "wordset":{"translation":true,"definition":true,"examples":true} INSTEAD of content. Enable translation, definition or both. Preserve supplied meanings in separate fields and never invent missing ones. Legacy word — meaning — example lines in content are also accepted.\n- For text, video, audio, link, mark, vocab, wordset and speak only when requested, set "options": {"answer":true,"limitWords":150,"teacherKey":"Private sample answer","aipre":true}. One written field per card. For speak this is a plan only. Image keeps one field per picture. Omit answer by default. Supply actual audio/video transcripts in options.script or explicit references in teacherKey. Never invent sources.\n` + types.map((k) => `- "${k}" — ${TYPES[k].en}. ${HOWTO[k]![0]}`).join("\n");
  if (scope === "section") return `Prepare ONE new VibeOn lesson section, preserving exercise order and keys. Return only valid JSON:
{"importKind":"section","title":"Grammar","tasks":[{"type":"gap","title":"Complete the sentences","content":"We [went](go) home yesterday."}]}
All tasks belong to this new section. Use a single section title; don't include lesson-level metadata, homework or a separate words tab. Preserve supported options and teacher-only notes. Do not invent file URLs.
Task types and markup:
${markup}`;
  if (scope === "exercises") return `Prepare one or several VibeOn exercises for an existing section. Return only valid JSON:
{"importKind":"exercises","tasks":[{"type":"gap","title":"Complete the sentences","content":"We [went](go) home yesterday."}]}
Keep the exercise order and keys. The teacher selects the destination section during import; omit part, section and lesson metadata. Preserve supported options and teacher-only notes. Do not invent file URLs.
Task types and markup:
${markup}`;
  if (scope === "exercise") return `Turn the exercise I give you into exactly ONE VibeOn exercise. Output only a valid JSON object, without Markdown fences or a lesson wrapper:
{"type":"gap","title":"Complete the sentences in the past simple","content":"We [went](go) home yesterday."}

Choose the task type below that matches what the student does. Keep the original instruction, order, questions and options. Preserve provided answers, or fill missing answers from the exercise itself. Put answers in the platform's content markup. For a test, mark correct options with * and separate questions with a blank line. For a dropdown, use [wrong/right*] and mark exactly one correct option. For a gap, use [answer](hint) when a hint is given. Escape line breaks as \\n inside JSON strings. Leave title empty where there is no student-facing instruction.

Task types and markup:
${markup}`;
  return `You are preparing an English lesson for the VibeOn teaching platform. I will give you my lesson materials (for example, a PDF). Turn them into ONE JSON object that the platform can import as is.

Format:
{
  "importKind": "lesson",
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
3. "tasks" with "section": "homework" — EVERY homework exercise from the material must go here, each as a separate task. "tasks" with "section": "words" — the lesson's new words: ONE "wordset" task with ALL target vocabulary of the lesson (structured entries as specified below, or legacy lines). If the material has a vocabulary box, word list or glossary, it must be in "words". If the material has no homework, add none.

Rules:
- Preserve supported options inside "options", e.g. {"multi": true, "ns": true, "split": true, "limitWords": 150, "aipre": true, "teacherKey": "Key", "help": {"vocab": "...", "hidden": true}}. Do not invent file URLs. Images require actual HTTPS URLs or uploaded VibeOn files; write separate cards only when sources exist.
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
- Use options.src for audio/video, options.url for links, options.images for pictures. If a media source is unavailable, add a task { "type": "note", "teacherOnly": true, "part": "<stage>", "title": "Add media", "content": "Add the picture/audio here: <short description, page number>" }.
- If several lessons: { "lessons": [ { "title": "...", "teacher": {...}, "tasks": [...] }, ... ] }.
- If I ask for ONE exercise only (to add to an existing lesson): output just that task object, e.g. { "type": "gap", "title": "Complete the sentences", "content": "...", "options": {} } — no lesson wrapper.
- Before answering, check: is there a "teacher" block? Are all homework exercises in "homework"? Are all new words in one "wordset" in "words"?
- Output only the JSON, no comments before or after it.

Task types and markup:
${markup}`;
}
