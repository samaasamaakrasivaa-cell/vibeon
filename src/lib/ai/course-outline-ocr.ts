import "server-only";
import { execFile } from "node:child_process";
import { extractText } from "unpdf";
import { hasCourseOutlineStudentRecords, verifyCourseOutlineSource } from "./course-outline-privacy";
import sharp, { type Sharp } from "sharp";
import { outlineWordLines, readCourseOutlineTable, readOutlineWords, tableHasStudentRecords } from "./course-outline-table";

const maxImagePixels = 16_000_000;
const minWordConfidence = 55;
const maxScannedPages = 6;
let recognizing = false;

export const OUTLINE_IMAGE_MAX = 8 * 1024 * 1024;

type ReadResult = { text: string; ocr: boolean } | {
  error: "outlineImage" | "outlineBusy" | "outlineText" | "outlinePdfPages" | "studentRecords";
};

function runLocal(command: string, args: string[], input: Buffer, timeout: number, maxBuffer: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      encoding: "buffer",
      timeout,
      killSignal: "SIGKILL",
      maxBuffer,
      env: { ...process.env, LC_ALL: "C", OMP_THREAD_LIMIT: "1" },
    }, (error, stdout, stderr) => {
      if (error || /failed loading language|error opening data file|syntax error/i.test(stderr.toString())) {
        reject(new Error("Local outline extraction failed"));
      } else {
        resolve(stdout);
      }
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}

async function recognize(png: Buffer, mode: "6" | "11") {
  const args = ["stdin", "stdout", "-l", "eng+rus", "--psm", mode, "--dpi", "300", "-c", "tessedit_create_tsv=1"];
  return readOutlineWords((await runLocal("tesseract", args, png, 12_000, 1024 * 1024)).toString());
}

async function prepareTableImage(image: Sharp, width: number) {
  const { data, info } = await image.resize({ width }).toColourspace("srgb").removeAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  const grey = Buffer.alloc(info.width * info.height);
  const maxGap = Math.max(16, Math.round(info.width / 100));
  for (let row = 0; row < grey.length; row += info.width) {
    let start = row;
    let last = row - 1;
    let colored = 0;
    // Make light lettering on colored labels readable by the sparse OCR mode.
    const invertBadge = () => {
      if (colored < maxGap / 2 || colored < (last - start + 1) / 4) return;
      for (let pixel = start; pixel <= last; pixel++) grey[pixel] = grey[pixel] < 160 ? 255 : 255 - grey[pixel];
    };
    for (let pixel = row; pixel < row + info.width; pixel++) {
      const offset = pixel * 3;
      const red = data[offset], green = data[offset + 1], blue = data[offset + 2];
      const luminance = Math.round(0.299 * red + 0.587 * green + 0.114 * blue);
      grey[pixel] = luminance;
      if (luminance > 155 || Math.max(red, green, blue) - Math.min(red, green, blue) < 45) continue;
      if (pixel - last > maxGap) {
        invertBadge();
        start = pixel;
        colored = 0;
      }
      last = pixel;
      colored++;
    }
    invertBadge();
  }
  return sharp(grey, { raw: { width: info.width, height: info.height, channels: 1 } }).threshold(145).png().toBuffer();
}

async function readImage(buffer: Buffer): Promise<ReadResult> {
  const image = sharp(buffer, { limitInputPixels: maxImagePixels, failOn: "warning" });
  const { format, pages, autoOrient } = await image.metadata();
  if (!(format === "jpeg" || format === "png" || format === "webp") || (pages ?? 1) > 1) {
    return { error: "outlineImage" };
  }
  const prepared = image.rotate().flatten({ background: "white" });
  const png = await prepared.clone().greyscale().png().toBuffer();
  const words = await recognize(png, "6");
  const original = outlineWordLines(words);
  const plain = words.every(({ confidence }) => confidence >= minWordConfidence) ? original : "";
  if (plain && "text" in verifyCourseOutlineSource(plain)) return { text: plain, ocr: true };

  // Sparse layout preserves cells in dense screenshots. Bound the scaled area and execution time.
  const { width, height } = autoOrient;
  const scale = Math.max(1, Math.min(2, 3600 / Math.max(width, height), Math.sqrt(maxImagePixels / (width * height))));
  const enlarged = await prepareTableImage(prepared, Math.floor(width * scale));
  const table = readCourseOutlineTable(await recognize(enlarged, "11"));
  if (table === "studentRecords" || (table && tableHasStudentRecords(original))) {
    return { error: "studentRecords" };
  }
  if (table || plain) return { text: table || plain, ocr: true };
  return { error: "outlineImage" };
}

async function withLocalReader(read: () => Promise<ReadResult>, fallback: "outlineImage" | "outlineText"): Promise<ReadResult> {
  if (recognizing) return { error: "outlineBusy" };
  recognizing = true;
  try {
    return await read();
  } catch {
    return { error: fallback };
  } finally {
    recognizing = false;
  }
}

export function readCourseOutlineImage(buffer: Buffer): Promise<ReadResult> {
  return withLocalReader(() => readImage(buffer), "outlineImage");
}

export function readCourseOutlinePdf(buffer: Buffer): Promise<ReadResult> {
  return withLocalReader(async () => {
    const { text: layers } = await extractText(new Uint8Array(buffer), { mergePages: false });
    if (hasCourseOutlineStudentRecords(layers.join("\n\n"))) return { error: "studentRecords" };

    // Check raster content even when a page also has a text layer.
    const inventory = await runLocal("pdfimages", ["-list", "-"], buffer, 5_000, 512 * 1024);
    const imagePages = new Set([...inventory.toString().matchAll(/^\s*(\d+) +\d+ +\S+/gm)].map((row) => Number(row[1])));
    const scanCount = layers.filter((layer, index) => imagePages.has(index + 1) || !layer.trim()).length;
    if (scanCount > maxScannedPages) return { error: "outlinePdfPages" };

    const pages: string[] = [];
    for (const [index, layer] of layers.entries()) {
      const page = index + 1;
      if (!imagePages.has(page) && layer.trim()) {
        pages.push(layer);
        continue;
      }
      const args = ["-f", String(page), "-l", String(page), "-scale-to", "2400", "-gray", "-singlefile", "-png", "-"];
      const bitmap = await runLocal("pdftoppm", args, buffer, 8_000, 8 * 1024 * 1024);
      const result = await readImage(bitmap);
      if ("error" in result) return { error: result.error === "studentRecords" ? "studentRecords" : "outlineText" };
      pages.push(result.text);
    }
    return { text: pages.join("\n\n"), ocr: scanCount > 0 };
  }, "outlineText");
}
