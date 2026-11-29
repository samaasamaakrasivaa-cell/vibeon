import "server-only";
import type { CourseOutline, CourseOutlineEntry } from "../tasks/course-outline";

const outlineTitle = /^(?:table of contents|contents|syllabus|scope and sequence|student[’']s book|оглавление|содержание|программа курса)[:.]?$/iu;
const unitHeading = /^(?<label>unit|module|chapter|юнит|модуль|раздел)\s+(?<number>\d{1,3})(?:\s*[.:–—-]\s*|\s+|$)(?<title>.*)$/iu;
const lessonHeading = /^(?<label>(?:lesson|урок)\s+\d{1,3}|\d{1,3}[a-z]|review|revision|progress check|повторение)(?:\s*[.:–—-]\s*|\s+|$)(?<title>.*)$/iu;
const fieldLabel = /^([^:]+):\s*(.*)$/u;

type Field = Exclude<keyof CourseOutlineEntry, "title">;
const fields = [
  ["topics", /^(?:topics?|themes?|темы?)$/iu],
  ["grammar", /^(?:grammar|language focus|грамматика)$/iu],
  ["vocabulary", /^(?:vocabulary|лексика)$/iu],
  ["skills", /^(?:skills?|reading|listening|writing|speaking(?: goal)?|pronunciation|навыки|чтение|аудирование|письмо|говорение|произношение)$/iu],
] as const;

function parts(source: string) {
  return source.normalize("NFKC").split(/\r\n?|\n/u).map((line) => line.trim()).filter(Boolean);
}

function readField(line: string) {
  const match = fieldLabel.exec(line);
  if (!match) return;
  const label = match[1].trim();
  const field = fields.find(([, names]) => names.test(label))?.[0];
  if (field) return { field, label, value: match[2] };
}

/** Distinguishes formatted text from an OCR pass that flattened table columns. */
export function isFormattedCourseOutline(source: string) {
  let hasUnit = false;
  for (const line of parts(source)) {
    if (outlineTitle.test(line)) continue;
    if (unitHeading.test(line)) hasUnit = true;
    else if (!hasUnit || !(lessonHeading.test(line) || readField(line))) return false;
  }
  return hasUnit;
}

export function parseCourseOutline(source: string): CourseOutline {
  const units: CourseOutline["units"] = [];
  let unit: CourseOutline["units"][number] | undefined;
  let entry: CourseOutlineEntry | undefined;
  let field: Field = "topics";
  const empty = (title: string) => ({ title, topics: "", grammar: "", vocabulary: "", skills: "" });

  for (const line of parts(source)) {
    if (outlineTitle.test(line)) continue;
    const heading = unitHeading.exec(line)?.groups;
    if (heading) {
      const label = `${heading.label} ${heading.number}`;
      unit = { ...empty(heading.title ? `${label} — ${heading.title}` : label), lessons: [] };
      units.push(unit);
      entry = unit;
      field = "topics";
      continue;
    }
    if (!unit || !entry) continue;

    const lesson = lessonHeading.exec(line)?.groups;
    if (lesson) {
      entry = empty(lesson.title ? `${lesson.label} — ${lesson.title}` : lesson.label);
      unit.lessons.push(entry);
      field = "topics";
      continue;
    }
    const category = readField(line);
    if (category) field = category.field;

    let value = category?.value ?? line;
    if (!value) continue;
    if (category?.field === "skills" && !/^(?:skills?|навыки)$/iu.test(category.label)) {
      value = `${category.label} — ${value}`;
    }
    entry[field] = entry[field] ? `${entry[field]}\n${value}` : value;
  }
  return { units };
}
