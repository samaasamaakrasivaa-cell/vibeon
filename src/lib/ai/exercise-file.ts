import "server-only";
import { execFile } from "node:child_process";
import sharp from "sharp";
import { outlineWordLines, readOutlineWords } from "./course-outline-table";
import { EXERCISE_TEXT_LIMIT } from "../tasks/exercise-attachment";

type ReadResult = { text: string; ocr: boolean; uncertain: boolean } | { error: "type" | "exerciseRead" | "exercisePage" | "exerciseBusy" | "exerciseTextSize" };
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

async function recognize(bitmap: Buffer) {
  const image = sharp(bitmap, { limitInputPixels: 48_000_000, failOn: "error" });
  const { autoOrient, format, pages } = await image.metadata();
  if (!["png", "jpeg", "webp"].includes(format ?? "") || (pages ?? 1) !== 1) return null;
  const edge = Math.max(autoOrient.width, autoOrient.height);
  const target = Math.min(4200, Math.max(edge, Math.min(2200, edge * 2)));
  const prepared = image.rotate().flatten({ background: "white" }).resize({
    width: target, height: target, fit: "inside",
  }).greyscale();
  const read = async (input: Buffer, mode: string) => {
    const args = ["stdin", "stdout", "-l", "eng+rus", "--psm", mode, "--dpi", "300", "tsv"];
    const words = readOutlineWords((await local("tesseract", args, input, 14_000, 2_000_000)).toString());
    const reliable = words.filter((word) => word.confidence >= 55).length;
    return { text: outlineWordLines(words), score: reliable, uncertain: !words.length || reliable / words.length < 0.85 };
  };
  const first = await read(await prepared.clone().png().toBuffer(), "3");
  if (readable(first.text) && first.score >= 12 && !first.uncertain) return first;
  const second = await read(await prepared.normalise().sharpen().png().toBuffer(), "11").catch(() => null);
  return second && second.score > first.score && readable(second.text) ? second : first;
}

export async function readExerciseFile(input: Buffer, page: number): Promise<ReadResult> {
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) return { error: "exercisePage" };
  const pdf = input.subarray(0, 1024).includes("%PDF-");
  const image = input.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || (input[0] === 255 && input[1] === 216 && input[2] === 255)
    || (input.toString("ascii", 0, 4) === "RIFF" && input.toString("ascii", 8, 12) === "WEBP");
  if (!pdf && !image) return { error: "type" };
  if (activeReaders >= 2) return { error: "exerciseBusy" };
  activeReaders++;
  try {
    let source = "", ocr = true, uncertain = false;
    let bitmap = input;
    if (pdf) {
      const info = await local("pdfinfo", ["-"], input, 5_000, 64_000);
      const pages = Number(/^Pages:\s+(\d+)/m.exec(info.toString())?.[1]);
      if (page > pages) return { error: "exercisePage" };
      const range = ["-f", String(page), "-l", String(page)];
      source = (await local("pdftotext", [...range, "-layout", "-", "-"], input, 6_000, 512_000)).toString().trim();
      const images = await local("pdfimages", [...range, "-list", "-"], input, 5_000, 128_000);
      const raster = images.toString().split("\n").some((line) => /^\s*\d+\s+\d+\s+image\s+(\d+)\s+(\d+)/.test(line) &&
        Number(line.trim().split(/\s+/)[3]) * Number(line.trim().split(/\s+/)[4]) >= 250_000);
      if (readable(source) && !raster) ocr = false;
      else bitmap = await local("pdftoppm", [...range, "-scale-to", "3000", "-gray", "-singlefile", "-png", "-"], input, 10_000, 30_000_000);
    }
    if (ocr) {
      const scan = await recognize(bitmap).catch(() => null);
      if (scan && readable(scan.text) && (!readable(source) || scan.text.length >= source.length * 0.8)) {
        source = scan.text;
        uncertain = scan.uncertain;
      } else {
        uncertain = true;
        ocr = false;
      }
    }
    if (!readable(source)) return { error: "exerciseRead" };
    const text = source.trim();
    if (text.length > EXERCISE_TEXT_LIMIT) return { error: "exerciseTextSize" };
    return { text, ocr, uncertain };
  } catch {
    return { error: "exerciseRead" };
  } finally {
    activeReaders--;
  }
}
