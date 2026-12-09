import "server-only";
import { execFile } from "node:child_process";
import sharp from "sharp";
import { outlineWordLines, readOutlineWords } from "./course-outline-table";
import { exerciseColumnDivider, exerciseImageText, separateExerciseTextColumns } from "./exercise-image-layout";
import { extractExerciseDocx } from "./extract";
import { EXERCISE_PREVIEW_LIMIT } from "../tasks/exercise-attachment";

type ImageWords = ReturnType<typeof readOutlineWords>;
type ReadResult = { text: string; ocr: boolean; uncertain: boolean; pagesRead: number; totalPages?: number; imageWords?: ImageWords } | { error: "type" | "exerciseRead" | "exercisePage" | "exerciseBusy" | "exercisePreviewSize" };
let activeReaders = 0;

function local(command: string, args: string[], input: Buffer, timeout: number, maxBuffer: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, {
      encoding: "buffer", timeout, maxBuffer, killSignal: "SIGKILL",
      env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV, LC_ALL: "C", OMP_THREAD_LIMIT: "1" },
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin?.end(input);
  });
}

function readable(text: string) {
  return (text.match(/[\p{L}\p{N}]{2,}/gu)?.length ?? 0) >= 3;
}

/** Isolate a white PDF page from the surrounding dark desktop when the margins are clear. */
async function desktopPage(png: Buffer, width: number, height: number) {
  const size = 96;
  const pixels = await sharp(png).resize(size, size, { fit: "fill" }).toColourspace("b-w").raw().toBuffer();
  const bright = (x: number, y: number) => pixels[y * size + x] > 215;
  const lightColumns = Array.from({ length: size }, (_, x) => {
    let light = 0;
    for (let y = 0; y < size; y++) if (bright(x, y)) light++;
    return light >= size * 0.6;
  });
  const first = lightColumns.indexOf(true), last = lightColumns.lastIndexOf(true);
  if (first < 3 || last >= size - 3 || last - first < size * 0.28 ||
    lightColumns.slice(first, last + 1).some((column) => !column)) return null;
  let top = size, bottom = -1;
  for (let y = 0; y < size; y++) {
    let light = 0;
    for (let x = first; x <= last; x++) if (bright(x, y)) light++;
    if (light >= (last - first + 1) * 0.8) { top = Math.min(top, y); bottom = y; }
  }
  if (bottom - top < size * 0.65) return null;
  const left = Math.floor((first - 2) * width / size);
  const right = Math.min(width, Math.ceil((last + 3) * width / size));
  const y = Math.floor(Math.max(0, top - 2) * height / size);
  const end = Math.min(height, Math.ceil((bottom + 3) * height / size));
  return sharp(png).extract({ left, top: y, width: right - left, height: end - y })
    .normalise().sharpen().png().toBuffer();
}

async function recognize(bitmap: Buffer, run: typeof local, deadline: number, imageLayout = false) {
  const image = sharp(bitmap, { limitInputPixels: 48_000_000, failOn: "error" });
  const { autoOrient, format, pages } = await image.metadata();
  if (!["png", "jpeg", "webp"].includes(format ?? "") || (pages ?? 1) !== 1) return null;
  const edge = Math.max(autoOrient.width, autoOrient.height);
  const target = Math.min(4200, Math.max(edge, Math.min(2200, edge * 2)));
  const prepared = await image.rotate().flatten({ background: "white" }).resize({
    width: target, height: target, fit: "inside",
  }).greyscale().png().toBuffer({ resolveWithObject: true });
  const crop = await desktopPage(prepared.data, prepared.info.width, prepared.info.height);
  const read = async (input: Buffer, mode: string) => {
    const args = ["stdin", "stdout", "-l", "eng+rus", "--psm", mode, "--dpi", "300", "tsv"];
    const words = readOutlineWords((await run("tesseract", args, input, 12_000, 2_000_000)).toString());
    const reliable = words.filter((word) => word.confidence >= 55).length;
    const text = imageLayout ? outlineWordLines(words) : await exerciseImageText(input, words, deadline);
    return { text, words, score: reliable, uncertain: !words.length || reliable / words.length < 0.85 };
  };
  const working = crop ?? prepared.data;
  const width = crop ? (await sharp(crop).metadata()).width : prepared.info.width;
  const height = crop ? (await sharp(crop).metadata()).height : prepared.info.height;
  const first = await read(working, "3");
  const divider = imageLayout ? null : exerciseColumnDivider(first.words, width);
  if (divider) {
    const left = await sharp(working).extract({ left: 0, top: 0, width: divider, height }).png().toBuffer();
    const right = await sharp(working).extract({ left: divider, top: 0, width: width - divider, height }).png().toBuffer();
    const a = await read(left, "6"), b = await read(right, "6");
    if (readable(a.text) && readable(b.text)) return { text: `${a.text}\n\n${b.text}`, uncertain: true };
  }
  if (readable(first.text) && first.score >= 12 && !first.uncertain) return first;
  const second = await read(await sharp(working).normalise().sharpen().png().toBuffer(), crop ? "6" : "11").catch(() => null);
  return second && second.score > first.score && readable(second.text) ? second : first;
}

export function isExerciseImage(input: Buffer) {
  return input.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || (input[0] === 255 && input[1] === 216 && input[2] === 255)
    || (input.toString("ascii", 0, 4) === "RIFF" && input.toString("ascii", 8, 12) === "WEBP");
}

export async function readExerciseFile(input: Buffer, page: number, options?: { count?: number; name?: string; deadline?: number; imageLayout?: boolean }): Promise<ReadResult> {
  const count = options?.count ?? 1;
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || (count !== 1 && count !== 2)) return { error: "exercisePage" };
  const pdf = input.subarray(0, 1024).includes("%PDF-");
  const image = isExerciseImage(input);
  const docx = /\.docx$/i.test(options?.name ?? "") && input.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]));
  const plain = /\.txt$/i.test(options?.name ?? "") && !pdf && !image && !docx;
  if (!pdf && !image && !docx && !plain) return { error: "type" };
  if (activeReaders >= 2) return { error: "exerciseBusy" };
  activeReaders++;
  const deadline = Math.min(Date.now() + 45_000, options?.deadline ?? Infinity);
  const run: typeof local = (command, args, data, timeout, maxBuffer) => {
    const remaining = Math.min(timeout, deadline - Date.now());
    if (remaining <= 0) return Promise.reject(new Error("Exercise extraction timed out"));
    return local(command, args, data, remaining, maxBuffer);
  };
  try {
    let source = "", ocr = false, uncertain = false, pagesRead = 1, totalPages: number | undefined;
    let imageWords: ImageWords | undefined;
    if (docx) source = extractExerciseDocx(input);
    else if (plain) {
      source = new TextDecoder("utf-8", { fatal: true }).decode(input);
      if (/[\u0000-\u0008\u000e-\u001f]/u.test(source)) return { error: "type" };
    } else if (image) {
      const scan = await recognize(input, run, deadline, options?.imageLayout);
      source = scan?.text ?? "";
      if (options?.imageLayout && scan && "words" in scan) imageWords = scan.words;
      ocr = true;
      uncertain = scan?.uncertain ?? true;
    } else {
      const info = await run("pdfinfo", ["-"], input, 5_000, 64_000);
      totalPages = Number(/^Pages:\s+(\d+)/m.exec(info.toString())?.[1]);
      if (!Number.isSafeInteger(totalPages) || page > totalPages) return { error: "exercisePage" };
      pagesRead = Math.min(count, totalPages - page + 1);
      const pages: string[] = [];
      for (let index = page; index < page + pagesRead; index++) {
        const range = ["-f", String(index), "-l", String(index)];
        let text = (await run("pdftotext", [...range, "-layout", "-", "-"], input, 6_000, 512_000)).toString().trim();
        const images = await run("pdfimages", [...range, "-list", "-"], input, 5_000, 128_000);
        const raster = images.toString().split("\n").some((line) => /^\s*\d+\s+\d+\s+image\s+/.test(line) &&
          Number(line.trim().split(/\s+/)[3]) * Number(line.trim().split(/\s+/)[4]) >= 250_000);
        if (readable(text) && !raster) text = separateExerciseTextColumns(text);
        else {
          const bitmap = await run("pdftoppm", [...range, "-scale-to", "3000", "-gray", "-singlefile", "-png", "-"], input, 10_000, 30_000_000);
          const scan = await recognize(bitmap, run, deadline).catch(() => null);
          if (scan && readable(scan.text) && (!readable(text) || scan.text.length >= text.length * 0.8)) {
            text = scan.text;
            ocr = true;
            uncertain ||= scan.uncertain;
          } else return { error: "exerciseRead" };
        }
        if (!readable(text)) return { error: "exerciseRead" };
        pages.push(text);
      }
      source = pages.join("\n\n");
    }
    if (!readable(source)) return { error: "exerciseRead" };
    const text = source.trim();
    if (text.length > EXERCISE_PREVIEW_LIMIT) return { error: "exercisePreviewSize" };
    return { text, ocr, uncertain, pagesRead, ...(totalPages !== undefined ? { totalPages } : {}), ...(imageWords ? { imageWords } : {}) };
  } catch {
    return { error: "exerciseRead" };
  } finally {
    activeReaders--;
  }
}
