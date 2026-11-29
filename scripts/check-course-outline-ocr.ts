import assert from "node:assert/strict";
import sharp from "sharp";
import { readCourseOutlineImage, readCourseOutlinePdf } from "../src/lib/ai/course-outline-ocr";
import { mockCourseOutline } from "../src/lib/ai/course-outline";
import { verifyCourseOutlineSource } from "../src/lib/ai/course-outline-privacy";

const syllabus = ["Unit 1: Travel", "Lesson 1: Railway stations", "Topics: Directions and timetables"];
const studentRecord = "Нина Учебная (B1) - 87/100";

function image(lines: string[]) {
  const text = lines.map((line, index) => `<text x="50" y="${70 + index * 68}">${line}</text>`).join("");
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="${100 + lines.length * 68}">
    <rect width="100%" height="100%" fill="white"/>
    <g font-family="DejaVu Sans" font-size="44" fill="black">${text}</g>
  </svg>`));
}

function spread(extraText = "") {
  const text = (x: number, y: number, value: string, fill = "#182530") =>
    `<text x="${x}" y="${y}" fill="${fill}">${value}</text>`;
  const cells = (y: number, x: number, values: string[]) =>
    values.map((value, index) => text(x + index * 145, y, value)).join("");
  const main = (y: number, code: string, values: string[]) =>
    `<rect x="40" y="${y - 13}" width="37" height="20" fill="#295f99"/>` +
    text(43, y + 5, code, "white") + cells(y, 86, values);
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1550" height="380">
    <rect width="100%" height="100%" fill="white"/>
    <rect x="40" y="61" width="740" height="279" fill="#ccdce6"/>
    <rect x="850" y="61" width="645" height="279" fill="#ccdce6"/>
    <g font-family="DejaVu Sans" font-size="14">
      ${text(40, 24, "Contents")}
      ${cells(57, 86, ["MAIN LESSON", "LANGUAGE FOCUS", "VOCABULARY", "PRONUNCIATION", "SPEAKING GOAL"])}
      ${text(850, 57, "MASTER YOUR SKILLS LESSON")} ${text(1120, 57, "GOAL")} ${text(1300, 57, "FOCUS")}
      ${text(86, 91, "UNIT 5")} ${text(179, 91, "page 50")}
      ${main(128, "SA", ["City life", "the passive", "urban spaces", "word stress", "discuss city life"])}
      ${text(86, 144, "page 50")} ${text(666, 144, "with a partner")}
      ${main(177, "5B", ["Getting around", "comparatives", "transport", "connected speech", "plan a route"])}
      ${text(86, 193, "page 52")}
      ${text(40, 219, "Check and reflect: Units 5 and 6 page 58")}
      ${text(86, 247, "UNIT 7")} ${text(179, 247, "page 60")}
      ${main(280, "7A", ["Journeys", "determiners", "exploration", "weak forms", "plan a journey"])}
      ${text(850, 128, "5A Master your writing")} ${text(1120, 128, "write a summary")} ${text(1300, 128, "neutral tone")}
      ${text(850, 143, "page 136")}
      ${text(850, 177, "5B Master your reading")} ${text(1120, 177, "read an article")} ${text(1300, 177, "word meaning")}
      ${text(850, 280, "7A Master your listening")} ${text(1120, 280, "follow a debate")} ${text(1300, 280, "recognise digression")}
      ${text(850, 365, extraText)}
    </g>
  </svg>`));
}

async function imagePdf(lines: string[], hiddenText = "") {
  const { data, info } = await image(lines).jpeg().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const contents = `q ${width} 0 0 ${height} 0 0 cm /I Do Q
BT /F 24 Tf 3 Tr 50 50 Td (${hiddenText}) Tj ET`;
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}]
      /Resources << /XObject << /I 4 0 R >> /Font << /F 6 0 R >> >> /Contents 5 0 R >>`),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8
      /Width ${width} /Height ${height} /Filter /DCTDecode /Length ${data.length} >>
stream
`), data, Buffer.from("\nendstream")]),
    Buffer.from(`<< /Length ${Buffer.byteLength(contents)} >>
stream
${contents}
endstream`),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  let file = Buffer.from("%PDF-1.4\n");
  const offsets = objects.map((object, index) => {
    const offset = file.length;
    file = Buffer.concat([file, Buffer.from(`${index + 1} 0 obj\n`), object, Buffer.from("\nendobj\n")]);
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return Buffer.concat([file, Buffer.from(
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`,
  )]);
}

async function main() {
  const expected = { text: "Unit 1 — Travel\nLesson 1 — Railway stations\nTopics: Directions and timetables" };
  for (const format of ["png", "jpeg", "webp"] as const) {
    const result = await readCourseOutlineImage(await image(syllabus).toFormat(format).toBuffer());
    assert.ok("text" in result, `Could not recognise a clean ${format} syllabus`);
    assert.deepEqual(verifyCourseOutlineSource(result.text), expected);
  }

  const table = await readCourseOutlineImage(await spread().png().toBuffer());
  assert.ok("text" in table, JSON.stringify(table));
  const verified = verifyCourseOutlineSource(table.text);
  assert.ok("text" in verified, table.text);
  assert.deepEqual(verified.text.split("\n"), [
    "UNIT 5", "5A — City life", "Grammar: the passive", "Vocabulary: urban spaces",
    "Skills: Pronunciation — word stress · Speaking Goal — discuss city life with a partner", "Topics: City life",
    "5B — Getting around", "Grammar: comparatives", "Vocabulary: transport",
    "Skills: Pronunciation — connected speech · Speaking Goal — plan a route", "Topics: Getting around",
    "5A — Master your writing", "Skills: Goal — write a summary · Focus — neutral tone",
    "5B — Master your reading", "Skills: Goal — read an article · Focus — word meaning",
    "UNIT 7", "7A — Journeys", "Grammar: determiners", "Vocabulary: exploration",
    "Skills: Pronunciation — weak forms · Speaking Goal — plan a journey", "Topics: Journeys",
    "7A — Master your listening", "Skills: Goal — follow a debate · Focus — recognise digression",
  ]);
  const outline = mockCourseOutline(verified.text);
  assert.equal(outline.units[0].lessons.length, 4);
  assert.equal(outline.units[0].lessons[0].grammar, "the passive");
  assert.equal(outline.units[0].lessons[0].topics, "City life");
  assert.equal(outline.units[0].lessons[2].skills, "Goal — write a summary · Focus — neutral tone");
  assert.deepEqual(await readCourseOutlineImage(await spread(studentRecord).png().toBuffer()), { error: "studentRecords" });
  assert.deepEqual(await readCourseOutlineImage(await spread("Alex Page 87").png().toBuffer()), { error: "studentRecords" });

  const mixed = await readCourseOutlineImage(await image([...syllabus, studentRecord]).png().toBuffer());
  assert.ok("text" in mixed && mixed.text.includes("Учебная") && mixed.text.includes("87/100"));
  assert.deepEqual(verifyCourseOutlineSource(mixed.text), { error: "studentRecords" });

  const scanned = await readCourseOutlinePdf(await imagePdf(syllabus));
  assert.ok("ocr" in scanned && scanned.ocr, JSON.stringify(scanned));
  assert.deepEqual(verifyCourseOutlineSource(scanned.text), expected);

  const hybrid = await readCourseOutlinePdf(await imagePdf([...syllabus, studentRecord], "Contents"));
  assert.ok("ocr" in hybrid && hybrid.ocr && hybrid.text.includes("87/100"));
  assert.deepEqual(verifyCourseOutlineSource(hybrid.text), { error: "studentRecords" });

  const embedded = await readCourseOutlinePdf(await imagePdf([
    ...syllabus.slice(0, 2), "Topics: Timetables - Анна Синтетическая 84/100",
  ], "Contents"));
  assert.ok("ocr" in embedded && embedded.ocr && embedded.text.includes("84/100"));
  assert.deepEqual(verifyCourseOutlineSource(embedded.text), { error: "studentRecords" });

  const hiddenRecord = await readCourseOutlinePdf(await imagePdf(syllabus, "Test Student - 88/100"));
  assert.deepEqual(hiddenRecord, { error: "studentRecords" });

  const invalid = { error: "outlineImage" };
  assert.deepEqual(await readCourseOutlineImage(await image([]).png().toBuffer()), invalid);
  assert.deepEqual(await readCourseOutlineImage(Buffer.from("Unreadable image")), invalid);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
