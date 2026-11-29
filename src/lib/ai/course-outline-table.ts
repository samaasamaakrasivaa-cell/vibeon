import { hasCourseOutlineStudentRecords } from "./course-outline-privacy";

type Word = { text: string; left: number; top: number; width: number; height: number; confidence: number; line: string };
type Line = { words: Word[]; y: number };
type Field = "Topics" | "Grammar" | "Vocabulary" | "Skills";
type Column = { left: number; right: number; field: Field; label: string };
type Table = { kind: "main" | "extended"; headingLeft: number; left: number; right: number; bottom: number; columns: Column[] };
type Unit = { title: string; main: string[]; extended: string[] };

const unitNumber = /^(?:unit|module|chapter|юнит|модуль|раздел)\s+(\d{1,3})\b/i;
const lessonCode = /^\|?\s*(\d{1,3})([a-zавс])(?=$|[ |.:–—-])[ |.:–—-]*/iu;
const badgeLookalike = /^\|?\s*([0-9IOSl]{1,3})([A-Da-dАВСавс])(?=$|[ |.:–—-])[ |.:–—-]*/u;
const pageNumber = /(?:^|\s+)[pр][aа][gд][eе]\s+\d+\b.*$/iu;
const publisherNote = /^(?:check and reflect\b|go online\b|(?:language|vocabulary|communication) bank\b)/i;
const headers = [
  ["Language Focus", "Grammar"], ["Grammar", "Grammar"], ["Грамматика", "Grammar"],
  ["Vocabulary", "Vocabulary"], ["Лексика", "Vocabulary"],
  ["Pronunciation", "Skills"], ["Speaking Goal", "Skills"], ["Skills", "Skills"], ["Навыки", "Skills"],
  ["Topics", "Topics"], ["Темы", "Topics"],
] as const;

export function readOutlineWords(tsv: string): Word[] {
  const words: Word[] = [];
  for (const row of tsv.split("\n").slice(1)) {
    const [level, page, block, paragraph, line, , left, top, width, height, confidence, text] = row.split("\t");
    if (level !== "5" || !text?.trim()) continue;
    words.push({
      text: text.trim(), left: Number(left), top: Number(top), width: Number(width), height: Number(height),
      confidence: Number(confidence), line: [page, block, paragraph, line].join(":"),
    });
  }
  return words;
}

export function outlineWordLines(words: Word[]) {
  const lines = new Map<string, string[]>();
  for (const { line, text } of words) {
    const texts = lines.get(line);
    if (texts) texts.push(text);
    else lines.set(line, [text]);
  }
  return [...lines.values()].map((texts) => texts.join(" ")).join("\n");
}

const center = (word: Word) => word.top + word.height / 2;

function visualLines(words: Word[]): Line[] {
  const lines: Line[] = [];
  for (const word of [...words].sort((a, b) => center(a) - center(b))) {
    const line = lines.at(-1);
    const y = center(word);
    if (line && y - line.y <= Math.max(3, word.height * 0.46)) line.words.push(word);
    else lines.push({ words: [word], y });
  }
  for (const line of lines) line.words.sort((a, b) => a.left - b.left);
  return lines;
}

function textOf(words: Word[]) {
  return words.map(({ text }) => text).join(" ");
}

function heading(words: Word[], label: string) {
  const parts = label.toLowerCase().split(" ");
  return words.find((_, index) => parts.every((part, offset) => words[index + offset]?.text.toLowerCase() === part));
}

function findTables(lines: Line[]): Table[] {
  const tables: Table[] = [];
  for (const { words } of lines) {
    const main = heading(words, "Main Lesson") ?? heading(words, "Lesson") ?? heading(words, "Урок");
    const extended = heading(words, "Master your skills lesson");
    const bottom = Math.max(...words.map((word) => word.top + word.height));
    const margin = (extended ?? main)?.height ?? 0;
    const divider = extended ? extended.left - margin : Infinity;
    if (main && main.left < divider && !tables.some((table) => table.kind === "main")) {
      const columns = headers.flatMap(([label, field]) => {
        const word = heading(words, label);
        return word && word.left > main.left && word.left < divider
          ? [{ label, field, left: word.left - margin / 2, right: Infinity }] : [];
      });
      if (columns.length >= 2) tables.push({ kind: "main", headingLeft: main.left, left: 0, right: divider, bottom, columns });
    }
    if (extended && !tables.some((table) => table.kind === "extended")) {
      const goal = heading(words.filter((word) => word.left > extended.left), "Goal");
      const focus = goal && heading(words.filter((word) => word.left > goal.left), "Focus");
      if (goal && focus) {
        tables.push({
          kind: "extended", headingLeft: extended.left, left: divider, right: focus.left + (focus.left - goal.left) * 1.2, bottom,
          columns: [
            { label: "Goal", field: "Skills", left: goal.left - margin / 2, right: Infinity },
            { label: "Focus", field: "Skills", left: focus.left - margin / 2, right: Infinity },
          ],
        });
      }
    }
  }
  const [main, extended] = ["main", "extended"].map((kind) => tables.find((table) => table.kind === kind));
  if (main && extended) main.right = extended.left;
  for (const table of tables) {
    table.columns.sort((a, b) => a.left - b.left);
    table.columns.forEach((column, index) => { column.right = table.columns[index + 1]?.left ?? table.right; });
  }
  return tables;
}

function pageNotes(text: string) {
  return text.replace(pageNumber, "").trim();
}

function formatLesson(title: string, topic: string, words: Word[], columns: Column[]) {
  const fields = new Map<Field, string[]>();
  for (const { left, right, field, label } of columns) {
    const value = visualLines(words.filter((word) => word.left >= left && word.left < right))
      .map((line) => textOf(line.words)).join(" ");
    if (!value) continue;
    const values = fields.get(field) ?? [];
    values.push(field === "Skills" && label !== field ? label + " — " + value : value);
    fields.set(field, values);
  }
  if (topic && !fields.has("Topics")) fields.set("Topics", [topic]);
  return [title, ...[...fields].map(([field, values]) => field + ": " + values.join(" · "))].join("\n");
}

function tableRows(words: Word[], table: Table, units: Map<string, Unit>) {
  const inside = words.filter((word) => word.left >= table.left && word.left < table.right
    && word.top + word.height / 2 > table.bottom);
  const titleEnd = table.columns[0].left;
  const left = visualLines(inside.filter((word) => word.left < titleEnd));
  const boundaries = left.flatMap((line) => {
    const text = textOf(line.words);
    const unit = unitNumber.exec(text);
    const separateBadge = table.kind === "main" && line.words[0].left < table.headingLeft;
    const lesson = lessonCode.exec(text) ?? (separateBadge ? badgeLookalike.exec(text) : null);
    if (!unit && !lesson && !publisherNote.test(text)) return [];

    let y = line.y;
    let title = "";
    if (lesson) {
      title = pageNotes(text.slice(lesson[0].length));
      if (!title && table.kind === "main") {
        // Some textbooks center the code badge alongside two lines for the title and page number.
        const height = line.words[0].height;
        const nearby = left.filter((candidate) => candidate !== line &&
          candidate.y >= y - height && candidate.y <= y + height / 2);
        const titleLine = nearby.find(({ words }) => {
          const candidate = textOf(words);
          return pageNotes(candidate) && !lessonCode.test(candidate) && !unitNumber.test(candidate);
        });
        if (titleLine) {
          title = pageNotes(textOf(titleLine.words));
          y = Math.min(y, titleLine.y);
        }
      }
    }
    return [{ ...line, y, text, unit, lesson, title }];
  });
  let currentUnit: string | undefined;
  let lessons = 0;
  for (const [index, row] of boundaries.entries()) {
    if (row.unit) {
      currentUnit = String(Number(row.unit[1]));
      const unit = units.get(currentUnit) ?? { title: "", main: [], extended: [] };
      unit.title = pageNotes(row.text);
      units.set(currentUnit, unit);
    }
    if (!row.lesson) continue;
    // The unit heading confirms digits that OCR can mistake for letters on the badge.
    const digits = row.lesson[1].replace(/[Il]/g, "1").replace(/O/g, "0").replace(/S/g, "5");
    const number = String(Number(digits));
    if (table.kind === "main" && number !== currentUnit) continue;
    const unit = units.get(number) ?? { title: "Unit " + number, main: [], extended: [] };
    const end = boundaries[index + 1]?.y ?? Infinity;
    const rowWords = inside.filter((word) => {
      const center = word.top + word.height / 2;
      return center >= row.y - word.height * 0.65 && center < end - word.height * 0.65;
    });
    if (!row.title || row.words[0].confidence < 35) continue;
    const letter = row.lesson[2].toUpperCase().replace("А", "A").replace("В", "B").replace("С", "C");
    const code = digits + letter;
    unit[table.kind].push(formatLesson(
      code + " " + row.title, table.kind === "main" ? row.title : "", rowWords, table.columns,
    ));
    units.set(number, unit);
    lessons += 1;
  }
  return lessons;
}

export function tableHasStudentRecords(source: string) {
  // Printed page references can look like a name followed by a bare score after OCR.
  return hasCourseOutlineStudentRecords(source.replace(/(?<![\p{L}\p{N}])[pр][aа][gд][eе] +\d+(?![\p{L}\p{N}/.,%])/gu, ""));
}

export function readCourseOutlineTable(words: Word[]): string | "studentRecords" | undefined {
  const lines = visualLines(words);
  const tables = findTables(lines);
  if (!tables.length) return undefined;

  // Check the full recognized page, including text outside the selected cells.
  const source = lines.map(({ words }) => words.reduce((line, word, index) => {
    const previous = words[index - 1];
    const gap = previous && word.left - previous.left - previous.width;
    return line + (gap > word.height ? "\t" : index ? " " : "") + word.text;
  }, "")).join("\n");
  if (tableHasStudentRecords(source) || tableHasStudentRecords(outlineWordLines(words))) return "studentRecords";

  const units = new Map<string, Unit>();
  for (const table of tables) {
    if (!tableRows(words, table, units)) return undefined;
  }
  const text = [...units.values()].map((unit) => [unit.title, ...unit.main, ...unit.extended].join("\n")).join("\n\n");
  return hasCourseOutlineStudentRecords(text) ? "studentRecords" : text;
}
