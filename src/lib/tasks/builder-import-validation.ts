import { isType, MAX_SECTION_TITLE, sectionTitle, type TaskOptions, type TaskType } from "./catalog";
import { cleanOpts, MAX_IMPORT_IMAGES, MAX_IMPORT_LESSONS, MAX_IMPORT_UNITS, MAX_TASKS, normalizedTitle } from "./import-json";
import { MAX_BUILDER_TITLE, MAX_BUILDER_SECTIONS, validateBuilderTask } from "./builder-validation";
import { parse } from "./parse";

type RawTask = { type: TaskType; title: string; content: string; part?: string; section?: "lesson" | "homework" | "words"; teacherOnly?: boolean; options?: TaskOptions };
type Ref = { value: string; prefix?: string };
type ImportValidation = { ok: true; task: RawTask & { options: TaskOptions } } | { ok: false; error: string };
const msg = (lang: string, ru: string, en: string) => lang === "en" ? en : ru;

/** Relative paths and absolute VibeOn upload URLs both require a current teacher-owned Upload. */
export function localImportKey(value: string) {
  const match = /^(?:https:\/\/(?:www\.)?vibeon\.online)?\/api\/files\/([\w./-]+)$/i.exec(value);
  if (!match || match[1].split("/").some(part => !part || part === "." || part === "..")) return null;
  return match[1];
}

/** No server-side remote fetch. Only explicit public HTTPS links or owned VibeOn uploads. */
export function validImportMediaUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 1000 || /[\s\\]/.test(value)) return false;
  if (localImportKey(value)) return true;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password && (url.port === "" || url.port === "443") &&
      host.includes(".") && !/^[\d.]+$/.test(host) && !host.includes(":") &&
      !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(host) &&
      !/(?:^|\.)vibeon\.online$/.test(host);
  } catch { return false; }
}

export function importMediaRefs(options: TaskOptions, type?: TaskType): Ref[] {
  return [
    ...(options.src ? [{ value: options.src, prefix: type === "audio" || type === "video" ? type + "/" : undefined }] : []),
    ...(options.url ? [{ value: options.url }] : []),
    ...(Array.isArray(options.images) ? options.images.map(im => ({ value: im.src, prefix: "image/" })) : []),
    ...(Array.isArray(options.pics) ? options.pics.map(value => ({ value, prefix: "image/" })) : []),
  ];
}

export function importMediaIssue(type: TaskType, content: string, options: TaskOptions, lang: string = "ru") {
  const invalid = msg(lang, "Укажите рабочую ссылку HTTPS или загрузите свой файл VibeOn для каждого медиа. Карточка не будет пустой.", "Provide a working HTTPS URL or upload your own VibeOn file for each media item. Empty cards are not imported.");
  if ((type === "image" && !options.images?.length) ||
      ((type === "audio" || type === "video") && !options.src) || (type === "link" && !options.url)) return invalid;
  if (type === "picture") {
    const parsed = parse(type, content);
    if (parsed.kind !== "words" || !parsed.items.length || options.pics?.length !== parsed.items.length) return invalid;
  }
  if ((options.images?.length ?? 0) > MAX_IMPORT_IMAGES || (options.pics?.length ?? 0) > 60)
    return msg(lang, "Не более 30 изображений или 60 картинок к словам за одно задание.", "A task can include up to 30 images or 60 pictures for words.");
  if (importMediaRefs(options, type).some(ref => !validImportMediaUrl(ref.value))) return invalid;
  if (options.images?.some(im => (im.caption?.length ?? 0) > 300)) return msg(lang, "Сократите подпись картинки до 300 символов.", "Shorten image captions to 300 characters.");
  return null;
}

export function validateImportTask(raw: RawTask, lang = "ru"): ImportValidation {
  const fail = (error: string): ImportValidation => ({ ok: false, error });
  if (!raw || !isType(raw.type) || typeof raw.title !== "string" || typeof raw.content !== "string")
    return fail(msg(lang, "Проверьте тип и текст задания.", "Check the task type and content."));
  if (normalizedTitle(raw.title).length > MAX_BUILDER_TITLE)
    return fail(msg(lang, "Сократите название задания до 1500 символов.", "Shorten the task title to 1,500 characters."));
  if (sectionTitle(raw.part).length > MAX_SECTION_TITLE)
    return fail(msg(lang, "Сократите название секции до 1500 символов.", "Shorten the section title to 1,500 characters."));
  if (raw.section !== undefined && raw.section !== "lesson" && raw.section !== "homework" && raw.section !== "words")
    return fail(msg(lang, "Неизвестный раздел задания.", "Unknown task section."));
  const options = cleanOpts(raw.options, raw.type);
  if (raw.teacherOnly === true || options.teacherOnly === true) options.teacherOnly = true;
  if ((options.teacherKey?.length ?? 0) > 5000 || (options.help?.vocab?.length ?? 0) > 3000 ||
      (options.help?.grammar?.length ?? 0) > 3000 || (options.script?.length ?? 0) > 20000 ||
      (options.label?.length ?? 0) > 200 || (options.aiPrompt?.length ?? 0) > 500 ||
      (options.aiGoal?.length ?? 0) > 300 || (options.aiWords?.length ?? 0) > 500)
    return fail(msg(lang, "Слишком длинное поле настроек задания. Сократите ключ (5000), подсказки (3000), транскрипт (20000) или инструкцию ИИ.", "A task option is too long. Shorten the key (5,000), hints (3,000), transcript (20,000), or AI instructions."));
  const checked = validateBuilderTask(raw.type, raw.content, options, lang);
  if (!checked.ok) return checked;
  if (!raw.title.trim() && !raw.content.trim() && !["divider","image","audio","video","link"].includes(raw.type))
    return fail(msg(lang, "Пустое задание.", "Empty task."));
  const mediaIssue = importMediaIssue(raw.type, checked.content, options, lang);
  if (mediaIssue) return fail(mediaIssue);
  // Canonicalize absolute own-upload paths so access verification cannot be bypassed.
  const canonical = (url: string) => { const key = localImportKey(url); return key ? "/api/files/" + key : url; };
  if (options.src) options.src = canonical(options.src);
  if (options.url) options.url = canonical(options.url);
  if (options.images) options.images = options.images.map(im => ({ ...im, src: canonical(im.src) }));
  if (options.pics) options.pics = options.pics.map(canonical);
  return { ok: true, task: { ...raw, title: normalizedTitle(raw.title), content: checked.content, options } };
}

export function importBookLimitIssue(plan: { units: { title: string; lessons: { title: string; tasks: RawTask[] }[] }[] }, lang = "ru") {
  if (!plan.units.length || plan.units.length > MAX_IMPORT_UNITS) return msg(lang, "За один импорт книги нужно от 1 до 40 юнитов. Разделите файл.", "A book import requires 1–40 units. Split the file.");
  for (const unit of plan.units) {
    if (unit.title.length > 120) return msg(lang, "Сократите название юнита до 120 символов.", "Shorten the unit title to 120 characters.");
    if (!unit.lessons.length || unit.lessons.length > MAX_IMPORT_LESSONS) return msg(lang, "В каждом юните нужно от 1 до 20 уроков. Разделите юнит: " + unit.title, "Each unit requires 1–20 lessons. Split the unit: " + unit.title);
    for (const lesson of unit.lessons) {
      if (lesson.title.length > 160) return msg(lang, "Сократите название урока до 160 символов.", "Shorten the lesson title to 160 characters.");
      if (!lesson.tasks.length || lesson.tasks.length > MAX_TASKS) return msg(lang, "В уроке нужно от 1 до 300 заданий. Разделите урок: " + lesson.title, "A lesson requires 1–300 tasks. Split the lesson: " + lesson.title);
      const parts = new Set(lesson.tasks.filter(t => (t.section ?? "lesson") === "lesson").map(t => sectionTitle(t.part).toLowerCase()).filter(Boolean));
      if (parts.size > MAX_BUILDER_SECTIONS) return msg(lang, "Не более 30 секций в уроке: " + lesson.title, "A lesson supports up to 30 sections: " + lesson.title);
    }
  }
  return null;
}
