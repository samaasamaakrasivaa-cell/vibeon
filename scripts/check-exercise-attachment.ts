import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { readExerciseFile } from "../src/lib/ai/exercise-file";
import { choiceExerciseDraft, readExerciseChoices } from "../src/lib/tasks/exercise-choices";
import { SPECS } from "../src/lib/ai/tasks";
import { EXERCISE_TEXT_LIMIT, EXERCISE_UNREADABLE, parseAttachedJson } from "../src/lib/tasks/exercise-attachment";
import { safeExerciseSource } from "../src/lib/ai/exercise-privacy";
import { applyExerciseSourceKey, exerciseKeyIsValid, parseExerciseDrafts } from "../src/lib/tasks/exercise-attachment";
import { parse } from "../src/lib/tasks/parse";
import { cleanOpts, parseImport } from "../src/lib/tasks/import-json";
import { formattedMarkLines } from "../src/lib/tasks/rich-html";

const testLines = ["Choose the correct answer.", "1. Which city is in France?", "a) Paris", "b) Dublin", "c) Oslo", "Answer key: 1 a"];
const gapLines = ["Put the verbs in the past simple.", "1. We _____ (go) to the station yesterday.", "2. I _____ (see) a ship last week."];
const choiceLines = ["Choose the correct word.", "1. The train (arrive / arrives) at noon."];
const record = "Нина Учебная — 87/100";

const quiz = { type: "test", title: "Choose an article", content: "She is ___ chef.\r\nan\r\n* a\r\nthe\r\n—\r\n\r\nIt was ___ last train.\r\na\r\nB) the*\r\n—" };
const importedQuiz = parseAttachedJson(JSON.stringify({ tasks: [quiz] }))?.draft;
assert.ok(importedQuiz);
const parsedQuiz = parse(importedQuiz.type, importedQuiz.content);
assert.equal(parsedQuiz.kind, "test");
if (parsedQuiz.kind === "test") {
  assert.deepEqual(parsedQuiz.qs.map(({ correct }) => correct), [[1], [1]]);
  assert.deepEqual(parsedQuiz.qs[0].options, ["an", "a", "the", "—"]);
}
const jsonDraft = (content: string) => parseAttachedJson(JSON.stringify({ ...quiz, content }));
assert.equal(jsonDraft("*Read* and choose.\n*red\nblue")?.draft?.content, "*Read* and choose.\nred*\nblue");
assert.equal(jsonDraft("Pick a colour.\nred\nblue")?.draft, null);
assert.equal(jsonDraft("Pick a colour.\n*red\nblue*")?.draft, null);
assert.equal(jsonDraft("Pick a colour.\n* red\n* blue")?.draft, null);
assert.equal(jsonDraft("Pick a colour.\n**red**\nblue")?.draft, null);
assert.equal(jsonDraft("Pick a colour.\n*red*\nblue")?.draft, null);
assert.equal(exerciseKeyIsValid("test", "Pick a colour.\n*red*\nblue"), false);
assert.equal(exerciseKeyIsValid("test", "Pick a colour.\n*red\nblue*"), false);
assert.equal(exerciseKeyIsValid("test", "Pick a colour.\nA. *red\nB. blue*"), false);
assert.equal(exerciseKeyIsValid("test", "Pick a colour.\n* blue with *bold* accents\ngreen*"), false);
assert.equal(exerciseKeyIsValid("test", "Pick a colour.\nred\n**blue** *"), true);
assert.equal(exerciseKeyIsValid("test", "Pick a colour.\nred\n*blue**"), true);
assert.equal(exerciseKeyIsValid("test", "Pick a colour.\nred\nblue*"), true);
assert.equal(jsonDraft("Pick a colour.\nred*\nblue*\ngreen")?.draft?.content, "Pick a colour.\nred*\nblue*\ngreen");
assert.equal(jsonDraft("Pick a colour.\nred\nB) *blue")?.draft?.content, "Pick a colour.\nred\nB) blue*");
assert.equal(parseAttachedJson(JSON.stringify({ ...quiz, type: "toString" })), null);
const partial = parseAttachedJson(JSON.stringify({ tasks: [quiz, { type: "unknown", content: "noise" }] }));
assert.equal(partial?.skipped, 1);
assert.equal(partial?.draft, null);
assert.equal(parseAttachedJson(JSON.stringify([quiz, quiz]))?.draft, null);
const gap = parseAttachedJson(JSON.stringify({ type: "gap", content: "He [has] a ticket.", teacherOnly: true, teacherKey: "has" }))?.draft;
assert.equal(gap?.type, "gap");
assert.deepEqual(gap?.options, { teacherOnly: true, teacherKey: "has" });
const importedLesson = parseImport(JSON.stringify({ title: "Verb forms", tasks: [
  { type: "gap", content: "She [has] a ticket.", options: { mode: "drag" } },
  { type: "gap", content: "They [have] tickets." },
  { type: "gap", content: "We [have] tickets.", options: { mode: "invalid" } },
  { type: "gap", content: "He [has] a ticket.", options: { mode: "gap" } },
  { type: "text", content: "A ticket.", options: { mode: "drag" } },
] }));
assert.ok(importedLesson);
const importedTasks = importedLesson.units[0].lessons[0].tasks;
assert.deepEqual(importedTasks.map(task => [task.type, task.options?.mode]), [
  ["gap", "drag"], ["gap", undefined], ["gap", undefined], ["gap", undefined], ["text", undefined],
]);
assert.deepEqual(cleanOpts(importedTasks[0].options, "gap"), { mode: "drag" });
assert.deepEqual(cleanOpts({ mode: "drag" }, "text"), {});
const longPart = "A long section title that stays readable on a small screen. ".repeat(3).trim();
const partLesson = parseImport(JSON.stringify({ tasks: [{ type: "text", content: "Read the text.", part: longPart }] }));
assert.equal(partLesson?.units[0].lessons[0].tasks[0].part, longPart);
const authorText = "**Bold phrase**, (*italics*) and {blue}[two words]{/}.\r\n__underline__ ==marker== {red}a & b{/}";
const authorLines = formattedMarkLines(authorText);
const originalMarks = parse("mark", authorText);
assert.equal(originalMarks.kind, "mark");
if (originalMarks.kind === "mark") {
  const words = (lines: typeof authorLines) => lines.flat().flatMap(token => token.t === "w" ? [[token.i, token.v, token.target]] : []);
  assert.deepEqual(words(authorLines), words(originalMarks.lines));
}
assert.deepEqual(authorLines.flat().flatMap(({ html }) => html ?? []), [
  "<b>Bold</b>", "<b> </b>", "<b>phrase</b>", "<i>italics</i>",
  '<span class="tk-c-blue">two words</span>', "<u>underline</u>", '<mark class="tk-mark">marker</mark>',
  '<span class="tk-c-red">a</span>', '<span class="tk-c-red"> &amp; </span>', '<span class="tk-c-red">b</span>',
]);
assert.equal(formattedMarkLines("**<b>literal</b>**")[0][0].html, "<b>&lt;</b>");
assert.deepEqual(formattedMarkLines("[*Target*]")[0], [
  { t: "w", v: "Target", target: true, i: 0, html: "<i>Target</i>" },
]);
assert.equal(parseAttachedJson(JSON.stringify({ type: "gap", content: "He ____ a ticket." }))?.draft, null);
assert.equal(parseAttachedJson(JSON.stringify({ type: "text", content: "x".repeat(EXERCISE_TEXT_LIMIT + 1) }))?.draft, null);

function page(lines: string[], width = 2880, height = 1800) {
  const block = lines.map((line, i) => `<text x="750" y="${260 + i * 58}">${line}</text>`).join("");
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#303541"/>
    <rect width="100%" height="80" fill="#222630"/>
    <rect x="650" y="126" width="1580" height="${height - 160}" fill="white"/>
    <text font-family="DejaVu Sans" x="85" y="54" font-size="24" fill="#f3f5ff">English workbook.pdf</text>
    <g font-family="DejaVu Sans" font-size="31" fill="#25324d">${block}</g>
  </svg>`));
}

function pdf(pages: { lines?: string[]; jpeg?: Buffer }[], padding = 0) {
  const objects: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 3} 0 R`).join(" ")}] >>`),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  for (const [index, input] of pages.entries()) {
    const n = 4 + index * 3;
    const commands = (input.jpeg ? "q 576 0 0 360 0 0 cm /I Do Q\n" : "") + (input.lines ?? []).map((line, i) =>
      `BT /F 14 Tf 40 ${325 - i * 22} Td (${line.replace(/[()\\]/g, "\\$&")}) Tj ET`).join("\n");
    objects.push(
      Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 576 360] /Resources << /Font << /F 3 0 R >> ${input.jpeg ? `/XObject << /I ${n + 2} 0 R >>` : ""} >> /Contents ${n + 1} 0 R >>`),
      Buffer.from(`<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`),
      input.jpeg ? Buffer.concat([
        Buffer.from(`<< /Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8 /Width 2880 /Height 1800 /Filter /DCTDecode /Length ${input.jpeg.length} >>\nstream\n`),
        input.jpeg, Buffer.from("\nendstream"),
      ]) : Buffer.from("null"),
    );
  }
  if (padding) objects.push(Buffer.from(`<< /Length ${padding} >>\nstream\n${" ".repeat(padding)}\nendstream`));
  let output = Buffer.from("%PDF-1.4\n");
  const xref = objects.map((object, i) => {
    const offset = output.length;
    output = Buffer.concat([output, Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from("\nendobj\n")]);
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return Buffer.concat([output, Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${output.length}\n%%EOF\n`)]);
}

function docx(xml: string) {
  const name = Buffer.from("word/document.xml");
  const content = Buffer.from(xml);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt32LE(content.length, 18);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(local.length + name.length + content.length, 16);
  return Buffer.concat([local, name, content, central, name, end]);
}

function choiceChecks() {
  const sample = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, index) =>
    `${first + index}. A: Do you go to ___ school?\nB: I go by ___ bus.\nA) the / a B) a / the\nC) * / * D) the / the`).join("\n\n");
  const text = `PRE-INTERMEDIATE TEST - 4\n\n${sample(1, 50)}\nAnswer key: 1 C\n\n${sample(51, 100)}`;
  assert.equal(safeExerciseSource(text, []), text);
  const choices = readExerciseChoices(text);
  assert.ok(choices && !choices.tooLarge && !choices.missing.length);
  assert.equal(choices.items.length, 100);
  assert.equal(choices.items[0].key, "C");
  assert.deepEqual(choices.items[0].options, ["the / a", "a / the", "(no article) / (no article)", "the / the"]);
  assert.match(choices.items[0].question, /school\? B: I go by ___ bus/u);
  const request = SPECS.exercise.user({ choices, text });
  const parsed = JSON.parse(request[0].text);
  assert.equal(parsed.items.length, 99);
  assert.equal(parsed.context, "PRE-INTERMEDIATE TEST - 4");
  const modeled = SPECS.exercise.parse(JSON.stringify({ answers: [{ number: 2, key: null }, { number: 3, key: "C" }] }), { choices, text });
  assert.equal(modeled.exercises.length, 1);
  assert.equal(modeled.exercises[0].answers, "review");
  assert.match(modeled.exercises[0].title, /PRE-INTERMEDIATE TEST - 4/u);
  assert.equal(exerciseKeyIsValid("test", modeled.exercises[0].content), false);
  const result = parse("test", modeled.exercises[0].content);
  assert.ok(result.kind === "test" && result.qs.length === 100 && result.qs[0].correct[0] === 2);
  assert.equal(result.qs.reduce((sum, q) => sum + (q.q.match(/___/gu)?.length ?? 0), 0), 200);
  assert.equal(readExerciseChoices(sample(1, 121))?.tooLarge, true);
  assert.equal(readExerciseChoices(sample(1, 4) + "\n\n" + sample(1, 4))?.items.length, 8);
  const shortened = SPECS.exercise.parse(JSON.stringify({ exercises: [{ type: "test", title: "Short",
    content: "Question?\nYes*\nNo", answers: "suggested" }] }), { text: sample(1, 4) });
  assert.deepEqual(shortened, { exercises: [], partial: true });
  const mixedDrafts = SPECS.exercise.parse(JSON.stringify({ exercises: [
    { type: "test", title: "Short", content: "Question?\nYes*\nNo", answers: "suggested" },
    { type: "text", title: "Notes", content: "An incomplete result", answers: "none" },
  ] }), { text: sample(1, 4) });
  assert.deepEqual(mixedDrafts, { exercises: [], partial: true });
  const lastWithoutChoices = "Choose the correct answer.\n" + sample(1, 2) + "\n3. Where did Anna go?";
  const retained = readExerciseChoices(lastWithoutChoices)!;
  assert.equal(retained.items.length, 3);
  assert.deepEqual(retained.missing, [3]);
  assert.ok(choiceExerciseDraft(retained, "Review me")!.content.includes(EXERCISE_UNREADABLE));
  const twoKeys = readExerciseChoices(sample(1, 1) + "\nAnswer key: 1 B\n\n" + sample(1, 1) + "\nAnswer key: 1 C")!;
  assert.deepEqual(twoKeys.items.map((item) => item.key), ["B", "C"]);
  assert.equal(choiceExerciseDraft(twoKeys, "Keyed")?.answers, "source");
  const ambiguous = readExerciseChoices(sample(1, 1) + "\n\n" + sample(1, 1) + "\nAnswer key: 1 C")!;
  assert.ok(ambiguous.items.every((item) => item.review && !item.key));
  const conflict = readExerciseChoices(sample(1, 1).replace("D) the / the", "D) the / the ✓") + "\nAnswer key: 1 C")!;
  assert.equal(conflict.items[0].review, true);
  assert.equal(choiceExerciseDraft(conflict, "Conflict", { answers: [{ number: 1, key: "C" }] })?.answers, "review");
  assert.equal(exerciseKeyIsValid("open", "Say what [?] means."), false);
  assert.equal(parseExerciseDrafts({ exercises: [{ type: "open", title: "Open", content: "Say what [?] means." }] }, true)[0].answers, "review");
  const limited = readExerciseChoices(sample(1, 4) + "\n\n" + sample(6, 8))!;
  const incomplete = choiceExerciseDraft(limited, "Review me")!;
  assert.equal(limited.items.length, 8);
  assert.ok(incomplete.content.includes(EXERCISE_UNREADABLE));
  assert.equal(exerciseKeyIsValid("test", incomplete.content), false);
  const malformed = readExerciseChoices(sample(1, 5).replace("D) the / the", ""))!;
  const malformedDraft = choiceExerciseDraft(malformed, "Review me")!;
  assert.ok(malformedDraft.content.includes(EXERCISE_UNREADABLE));
  assert.deepEqual(malformed.missing, [1]);
}

async function main() {
  const jpeg = await page([...testLines, ...gapLines]).jpeg({ quality: 63 }).toBuffer();
  const retina = await page([...testLines, ...gapLines], 4096, 2304).png().toBuffer();
  const png = await page(testLines).png().toBuffer();
  const rotated = await page(gapLines).rotate(90).withMetadata({ orientation: 8 }).jpeg({ quality: 80 }).toBuffer();
  const webp = await page(choiceLines).resize({ width: 1440 }).webp({ quality: 67 }).toBuffer();
  const scanned = pdf([{ jpeg }]);
  const mixed = pdf([{ jpeg, lines: ["Worksheet title only"] }]);
  const digital = pdf([{ lines: testLines }, { lines: choiceLines }]);
  for (const [name, input, number, expected, isOcr] of [
    ["desktop.png", png, 1, "Which city is in France?", true],
    ["retina.png", retina, 1, "a ship last week.", true],
    ["rotated.jpg", rotated, 1, "go) to the station", true],
    ["smaller.webp", webp, 1, "arrives", true],
    ["scan.pdf", scanned, 1, "Put the verbs in the past simple.", true],
    ["mixed.pdf", mixed, 1, "Which city is in France?", true],
    ["text.pdf", digital, 2, "arrives", false],
  ] as const) {
    const result = await readExerciseFile(input, number);
    assert.ok("text" in result, `${name}: ${JSON.stringify(result)}`);
    assert.ok(result.text.includes(expected), `${name}: ${result.text}`);
    assert.equal(result.ocr, isOcr, name);
    if (name === "retina.png") {
      for (const phrase of ["Which city is in France?", "a) Paris", "c) Oslo", "Answer key: 1 a", "We", "station yesterday"]) {
        const found = phrase === "Answer key: 1 a" ? /Answer key[:.;]?\s*1\s*a\b/i.test(result.text) : result.text.includes(phrase);
        assert.ok(found, `${name}: missing ${phrase} in ${result.text}`);
      }
    }
  }
  const two = await readExerciseFile(digital, 1, { count: 2 });
  assert.ok("text" in two && two.pagesRead === 2 && two.totalPages === 2 && !two.ocr);
  assert.ok(two.text.indexOf("Paris") >= 0 && two.text.indexOf("Paris") < two.text.indexOf("arrives"));
  const last = await readExerciseFile(digital, 2, { count: 2 });
  assert.ok("text" in last && last.pagesRead === 1 && last.totalPages === 2);
  assert.deepEqual(await readExerciseFile(digital, 1, { count: 3 }), { error: "exercisePage" });
  const textFile = await readExerciseFile(Buffer.from(testLines.join("\n")), 1, { name: "test.txt" });
  assert.ok("text" in textFile && textFile.text.includes("Answer key: 1 a"));
  const longer = "Keep all text. ".repeat(1700).trim();
  const longFile = await readExerciseFile(Buffer.from(longer), 1, { name: "long.txt" });
  assert.ok("text" in longFile && longFile.text === longer && safeExerciseSource(longFile.text, []) === null);
  const word = docx('<w:document><w:p><w:r><w:t>Fill the </w:t></w:r><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">    </w:t></w:r><w:r><w:t> with an article.</w:t></w:r></w:p></w:document>');
  const wordFile = await readExerciseFile(word, 1, { name: "test.docx" });
  assert.ok("text" in wordFile && wordFile.text === "Fill the ___ with an article.");
  assert.deepEqual(await readExerciseFile(Buffer.from("Choose the word. ".repeat(EXERCISE_TEXT_LIMIT)), 1, { name: "long.txt" }), { error: "exercisePreviewSize" });
  assert.deepEqual(await readExerciseFile(docx("<w:drawing/>"), 1, { name: "image.docx" }), { error: "exerciseRead" });
  choiceChecks();
  assert.deepEqual(await readExerciseFile(digital, 3), { error: "exercisePage" });
  assert.deepEqual(await readExerciseFile(Buffer.from("not a supported file"), 1), { error: "type" });
  assert.deepEqual(await readExerciseFile(Buffer.from("%PDF-1.4 damaged"), 1), { error: "exerciseRead" });
  assert.deepEqual(await readExerciseFile(await page([]).extract({ left: 700, top: 200, width: 800, height: 900 }).png().toBuffer(), 1), { error: "exerciseRead" });

  const withRecord = await page([...testLines, record]).png().toBuffer();
  const recognized = await readExerciseFile(withRecord, 1);
  assert.ok("text" in recognized && recognized.text.includes("87/100"), JSON.stringify(recognized));
  for (const privateText of [recognized.text, "Student name: Sample Person", "someone@example.org", "Sample Person | grade: 4", "Anna Example (B1) - 87/100", "anna example — score: 87/100", "Anna Example — 87/100 (retake planned)", "Анна Примерова | Grammar | 87/100", "Алексей — 5", "Student: Sample Person\nScore: 4"]) {
    assert.equal(safeExerciseSource(privateText, []), null, privateText);
  }
  assert.equal(safeExerciseSource("Exercise: Ask Nina Example about trains.", [{ name: "Nina", lastName: "Example", email: null, telegram: null }]), null);
  assert.equal(safeExerciseSource(testLines.join("\n"), []), testLines.join("\n"));
  assert.equal(safeExerciseSource("Choose the proportion:\na) 25%\nb) 50%", []), "Choose the proportion:\na) 25%\nb) 50%");

  const worksheet = { exercises: [
    { type: "test", title: testLines[0], content: "Which city is in France?\nParis*\nDublin\nOslo", answers: "source" },
    { type: "gap", title: gapLines[0], content: "We [went](go) to the station yesterday.\nI [saw](see) a ship last week.", answers: "suggested" },
    { type: "dropdown", title: choiceLines[0], content: "The train [arrive/arrives*] at noon.", answers: "suggested" },
    { type: "test", title: "Bad key", content: "What?\nFirst\nSecond", answers: "source" },
    { type: "dropdown", title: "Bad key", content: "The train [arrive/arrives] at noon.", answers: "source" },
    { type: "gap", title: "Missing key", content: "The train _____ (arrive) at noon.", answers: "source" },
  ] };
  const drafts = parseExerciseDrafts(worksheet);
  assert.deepEqual(drafts.map(({ type, answers }) => [type, answers]), [["test", "source"], ["gap", "suggested"], ["dropdown", "suggested"]]);
  const test = parse("test", drafts[0].content), gap = parse("gap", drafts[1].content), choice = parse("dropdown", drafts[2].content);
  assert.ok(test.kind === "test" && test.qs[0].correct[0] === 0);
  assert.ok(gap.kind === "gaps" && gap.bank.join(",") === "went,saw");
  assert.ok(choice.kind === "gaps" && choice.bank.join(",") === "arrives");
  const wrongKey = { ...drafts[0], content: "Which city is in France?\nParis\nDublin*\nOslo" };
  assert.deepEqual(applyExerciseSourceKey([wrongKey], testLines.join("\n")), [drafts[0]]);
  assert.equal(applyExerciseSourceKey([wrongKey], testLines.slice(0, -1).join("\n"))[0].answers, "review");
  assert.equal(applyExerciseSourceKey([wrongKey], [...testLines.slice(0, -1), "Answer key: 1 a,c"].join("\n"))[0].answers, "review");
  const repeated = [testLines[0], ...testLines.slice(1, -1), "2. Which city is in France?", "a) Lyon", "b) Berlin", "Answer key: 1 a, 2 a"].join("\n");
  assert.deepEqual(applyExerciseSourceKey([wrongKey], repeated), [drafts[0]]);
  assert.equal(exerciseKeyIsValid("test", "Which city is in France?\nParis\nDublin*\nOslo"), true);

  const dest = process.argv[2];
  if (dest) {
    await mkdir(dest, { recursive: true });
    await Promise.all(Object.entries({ "desktop.png": png, "scan.pdf": scanned, "text.pdf": digital, "private.png": withRecord,
      "large.pdf": pdf([{ lines: testLines }, { lines: choiceLines }], 12 * 1024 * 1024),
      "responses.json": JSON.stringify({ exercises: drafts }) }).map(([name, data]) => writeFile(join(dest, name), data)));
  }
  console.log("Exercise attachment: OCR, PDF pages, privacy rejection and interactive keys passed");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
