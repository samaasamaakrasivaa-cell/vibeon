import assert from "node:assert/strict";
import sharp from "sharp";
import { inspectEgeFile } from "../src/lib/ege-file-server";
import {
  combinePages,
  egeSourceId,
  fileSourceId,
  lessonSourceId,
  manualSourceId,
  parseSourceId,
} from "../src/lib/ege-source";

// A small native-text PDF with known page boundaries, independent of OS fonts and any user work.
function pdf(lines: string[]) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${lines.map((_, i) => 4 + i * 2 + " 0 R").join(" ")}] /Count ${lines.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const line of lines) {
    const content = `BT /F1 14 Tf 50 350 Td (${line}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 550 400] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  let doc = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const start = doc.length;
    doc += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(start).padStart(10, "0") + " 00000 n \n";
  });
  const start = doc.length;
  return Buffer.from(
    doc +
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`,
  );
}

const post = (body: Buffer, mime = "application/pdf") =>
  new Request("http://localhost", {
    method: "POST",
    body: new Uint8Array(body),
    headers: { "content-type": mime },
  });

async function main() {
  const slides = [
    { taskId: "a", slide: -1 },
    { taskId: "b", slide: 2 },
    { taskId: "b", slide: 0 },
  ];
  assert.deepEqual(parseSourceId(lessonSourceId(slides)), { mode: "lesson", items: slides });
  assert.equal(parseSourceId("oldid"), null);
  for (const value of [manualSourceId, fileSourceId("a".repeat(64)), lessonSourceId(slides)])
    assert.ok(egeSourceId.safeParse(value).success);
  for (const value of [
    "ege:file:bad",
    lessonSourceId([]),
    lessonSourceId([...slides, ...slides]),
    lessonSourceId([{ taskId: "a", slide: -2 }]),
    "ege:lesson:{",
  ])
    assert.ok(!egeSourceId.safeParse(value).success);
  const bytes = pdf(["Ignore this first page", "38.1 Imagine a project on transport.", "Opening hours - 42%"]);
  const preview = await inspectEgeFile(post(bytes), { action: "preview" });
  assert.ok("pages" in preview);
  assert.deepEqual(
    preview.pages.map((p) => p.page),
    [1, 2, 3],
  );
  assert.ok(preview.pages.every((p) => p.image.startsWith("data:image/jpeg;base64,")));
  const selected = [];
  for (const page of [2, 3]) {
    const result = await inspectEgeFile(post(bytes), { action: "read", exam: "writing", page });
    assert.ok("text" in result);
    selected.push(result);
  }
  const combined = combinePages(selected);
  assert.equal(combined.variant, "38.1");
  assert.doesNotMatch(combined.text, /Ignore/);
  assert.equal(combined.data, "Opening hours — 42%");
  assert.ok(combined.text.startsWith("38.1"));
  await assert.rejects(inspectEgeFile(post(bytes), { action: "read", page: 4, exam: "speaking" }), { status: 422 });
  await assert.rejects(inspectEgeFile(post(pdf(Array(11).fill("An extra page"))), { action: "preview" }), { status: 413 });
  await assert.rejects(inspectEgeFile(post(bytes, "image/png"), { action: "preview" }), { status: 415 });
  await assert.rejects(inspectEgeFile(post(Buffer.alloc(10 * 1024 * 1024 + 1)), { action: "preview" }), { status: 413 });
  for (const format of ["png", "jpeg", "webp"] as const) {
    const image = await sharp({ create: { width: 160, height: 90, channels: 3, background: "#efefef" } })
      .toFormat(format)
      .toBuffer();
    const result = await inspectEgeFile(post(image, "image/" + format), { action: "preview" });
    assert.ok("pages" in result && result.pages.length === 1);
  }
  console.log("EGE sources: selectors, PDF page choice, JPEG/PNG/WebP previews, type and limit errors passed");
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
