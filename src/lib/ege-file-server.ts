import "server-only";
import { execFile } from "node:child_process";
import sharp from "sharp";
import { readExerciseFile } from "./ai/exercise-file";
import { separateExerciseTextColumns } from "./ai/exercise-image-layout";
import { extractEgeConditionData, extractEgeImageTable, inferEgeConditionVariant } from "./ege-condition";
import { mergeEgeConditionTables } from "./ege-condition-server";
import { normalizeWriting38Prompt } from "./ege-prompt-structure";

const fileLimit = 10 * 1024 * 1024;
export const EGE_FILE_PAGE_LIMIT = 10;
const imagePixels = 12_000_000;
const previewEdge = 1300;
const previewSize = 8 * 1024 * 1024;
const ioDeadline = 10_000;
const processingDeadline = 30_000;
const imageTypes = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" } as const;
type ImageMime = keyof typeof imageTypes;
type Exam = "speaking" | "writing";
type FileAction = { action: "preview" } | { action: "read"; page: number; exam: Exam };
type PopplerTool = "pdfinfo" | "pdftoppm" | "pdftotext" | "pdfimages";
type FileErrorStatus = 413 | 415 | 422 | 429;
let active = 0;

export class EgeFileError extends Error {
  constructor(readonly status: FileErrorStatus, readonly reason: string) {
    super(reason);
  }
}

function isImageMime(mime: string): mime is ImageMime {
  return Object.hasOwn(imageTypes, mime);
}

async function fileBody(request: Request) {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > fileLimit) throw new EgeFileError(413, "fileSize");
  const reader = request.body?.getReader();
  if (!reader) throw new EgeFileError(422, "fileBody");
  const chunks: Buffer[] = [];
  let total = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, ioDeadline);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) throw new EgeFileError(422, "timeout");
      if (done) break;
      total += value.byteLength;
      if (total > fileLimit) {
        void reader.cancel().catch(() => undefined);
        throw new EgeFileError(413, "fileSize");
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  if (!total) throw new EgeFileError(422, "fileBody");
  return Buffer.concat(chunks, total);
}

function checkSignature(bytes: Buffer, mime: ImageMime | "application/pdf") {
  const signature = mime === "application/pdf" ? bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))
    : mime === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : mime === "image/jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : bytes.subarray(0, 4).equals(Buffer.from("RIFF")) && bytes.subarray(8, 12).equals(Buffer.from("WEBP"));
  if (!signature) throw new EgeFileError(415, "fileType");
}

function poppler(tool: PopplerTool, args: string[], input: Buffer, deadline: number, timeout: number, maxBuffer: number) {
  const remaining = Math.min(timeout, deadline - Date.now());
  if (remaining <= 0) throw new EgeFileError(422, "timeout");
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile("/usr/bin/prlimit", ["--as=402653184", "--cpu=10", "--nofile=64", "--", `/usr/bin/${tool}`, ...args], {
      encoding: "buffer", timeout: remaining, maxBuffer, killSignal: "SIGKILL",
      env: { PATH: "/usr/bin:/bin", NODE_ENV: process.env.NODE_ENV, LC_ALL: "C", OMP_THREAD_LIMIT: "1" },
    }, (error, output) => {
      if (error?.killed) reject(new EgeFileError(422, "timeout"));
      else if (error) reject(new EgeFileError(422, "fileRead"));
      else resolve(output);
    });
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin?.end(input);
  });
}

async function pdfPageCount(input: Buffer, deadline: number) {
  const info = (await poppler("pdfinfo", ["-"], input, deadline, 5_000, 64 * 1024)).toString();
  const pages = Number(/^Pages:\s+(\d+)/mu.exec(info)?.[1]);
  if (pages > EGE_FILE_PAGE_LIMIT) throw new EgeFileError(413, "pageCount");
  if (!Number.isSafeInteger(pages) || pages < 1 || /^Encrypted:\s+yes/mu.test(info)) throw new EgeFileError(422, "fileRead");
  return pages;
}

function animatedPng(bytes: Buffer) {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const kind = bytes.toString("ascii", offset + 4, offset + 8);
    if (kind === "acTL") return true;
    if (kind === "IEND") break;
    offset += 12 + length;
  }
  return false;
}

async function checkedImage(input: Buffer, mime: ImageMime) {
  const image = sharp(input, { limitInputPixels: imagePixels, failOn: "warning" }).timeout({ seconds: 5 });
  const metadata = await image.metadata().catch((error: unknown) => {
    if (error instanceof Error && /pixel limit/iu.test(error.message)) throw new EgeFileError(413, "imageSize");
    throw error;
  });
  if (metadata.width * metadata.height > imagePixels) throw new EgeFileError(413, "imageSize");
  if (metadata.format !== imageTypes[mime] || (metadata.pages ?? 1) !== 1 || (mime === "image/png" && animatedPng(input))) {
    throw new EgeFileError(415, "fileType");
  }
  return image;
}

function pdfRange(page: number) {
  return ["-f", String(page), "-l", String(page)];
}

function renderPdf(input: Buffer, page: number, deadline: number, preview: boolean) {
  const options = preview ? ["-scale-to", String(previewEdge), "-jpeg", "-jpegopt", "quality=78,optimize=y"]
    : ["-scale-to", "3000", "-png"];
  return poppler("pdftoppm", [...pdfRange(page), ...options, "-singlefile", "-"], input, deadline,
    8_000, preview ? 2 * 1024 * 1024 : 20 * 1024 * 1024);
}

function readable(text: string) {
  return (text.match(/[\p{L}\p{N}]{2,}/gu)?.length ?? 0) >= 3;
}

async function readImage(input: Buffer, deadline: number, allowEmpty: boolean, verify?: () => Promise<unknown>) {
  const read = await readExerciseFile(input, 1, { deadline, imageLayout: true });
  if ("text" in read) return read;
  if (read.error === "exerciseBusy") throw new EgeFileError(429, "busy");
  if (read.error === "exercisePreviewSize") throw new EgeFileError(413, "textSize");
  if (allowEmpty && read.error === "exerciseRead" && Date.now() < deadline) {
    await verify?.();
    return { text: "", imageWords: undefined };
  }
  throw new EgeFileError(422, Date.now() >= deadline ? "timeout" : "fileRead");
}

async function readPdf(input: Buffer, page: number, deadline: number, allowEmpty: boolean) {
  const range = pdfRange(page);
  const rawText = (await poppler("pdftotext", [...range, "-layout", "-", "-"], input, deadline, 6_000, 512 * 1024)).toString().trim();
  const text = separateExerciseTextColumns(rawText);
  const images = (await poppler("pdfimages", [...range, "-list", "-"], input, deadline, 5_000, 128 * 1024)).toString();
  const raster = images.split("\n").some((line) => {
    const dimensions = /^\s*\d+\s+\d+\s+image\s+(\d+)\s+(\d+)/u.exec(line);
    return dimensions && Number(dimensions[1]) * Number(dimensions[2]) >= 250_000;
  });
  if (readable(text) && !raster) return { text, imageWords: undefined, nativeText: text };
  try {
    const scan = await readImage(await renderPdf(input, page, deadline, false), deadline, allowEmpty);
    return { ...scan, nativeText: text, text: readable(text) && scan.text.length < text.length * 0.8 ? text : scan.text };
  } catch (error) {
    if (!readable(text) || !(error instanceof EgeFileError) || error.status !== 422) throw error;
    return { text, imageWords: undefined, nativeText: text };
  }
}

export async function inspectEgeFile(request: Request, selection: FileAction) {
  const mime = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "";
  const encoding = request.headers.get("content-encoding");
  if ((!isImageMime(mime) && mime !== "application/pdf") || (encoding && encoding !== "identity")) {
    throw new EgeFileError(415, "fileType");
  }
  if (active >= 2) throw new EgeFileError(429, "busy");
  active++;
  try {
    const input = await fileBody(request);
    checkSignature(input, mime);
    const deadline = Date.now() + processingDeadline;
    const image = mime === "application/pdf" ? undefined : await checkedImage(input, mime);
    const pages = image ? 1 : await pdfPageCount(input, deadline);
    if (selection.action === "preview") {
      let total = 0;
      const previews = [];
      for (let page = 1; page <= pages; page++) {
        const jpeg = image ? await image.rotate().flatten({ background: "white" }).resize({
          width: previewEdge, height: previewEdge, fit: "inside", withoutEnlargement: true,
        }).jpeg({ quality: 78 }).toBuffer() : await renderPdf(input, page, deadline, true);
        total += jpeg.length;
        if (total > previewSize) throw new EgeFileError(413, "previewSize");
        previews.push({ page, image: `data:image/jpeg;base64,${jpeg.toString("base64")}` });
      }
      return { pages: previews };
    }
    if (!Number.isSafeInteger(selection.page) || selection.page < 1 || selection.page > pages) throw new EgeFileError(422, "page");
    const allowEmpty = selection.exam === "speaking";
    const output = image ? { ...await readImage(input, deadline, allowEmpty, () => image.stats()), nativeText: "" }
      : await readPdf(input, selection.page, deadline, allowEmpty);
    const text = allowEmpty ? output.text : normalizeWriting38Prompt(output.text);
    if (text.length > 6500) throw new EgeFileError(413, "textSize");
    if (allowEmpty) return { text, data: "" };
    const aligned = output.imageWords ? extractEgeImageTable(output.imageWords) : "";
    const data = aligned === null ? "" : mergeEgeConditionTables([
      aligned || extractEgeConditionData(text, false), extractEgeConditionData(output.nativeText),
    ]);
    if (data.length > 2500) throw new EgeFileError(413, "textSize");
    const variantEvidence = output.nativeText && output.nativeText !== text ? `${text}\n\n${output.nativeText}` : text;
    return { text, data, variant: inferEgeConditionVariant(variantEvidence, !!aligned && !!data) };
  } catch (error) {
    if (error instanceof EgeFileError) throw error;
    throw new EgeFileError(422, "fileRead");
  } finally {
    active--;
  }
}
