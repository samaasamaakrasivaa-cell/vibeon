import "server-only";
import { constants } from "node:fs";
import { mkdir, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomToken } from "./auth/crypto";

// Хранилище файлов. Сейчас — локальная папка (в Docker это том `uploads`).
// S3 (TimeWeb / Yandex Object Storage) подключается на этапе 11 через STORAGE_DRIVER=s3.
const ROOT = path.resolve(process.env.UPLOAD_DIR || "./uploads");

// Diagnostics share the durable volume only. Never serve them as media.
function mediaPath(full: string) {
  const relative = path.relative(ROOT, full);
  return full.startsWith(ROOT + path.sep) && relative.split(path.sep)[0] !== ".room-journal";
}

export const MAX_UPLOAD = 50 * 1024 * 1024; // 50 МБ — совпадает с client_max_body_size в nginx
const ALLOWED = /^(image\/(png|jpe?g|gif|webp|svg\+xml|heic)|audio\/(mpeg|mp3|mp4|ogg|wav|webm|x-m4a|aac)|video\/(mp4|webm|quicktime)|application\/pdf)$/;

export const allowedMime = (m: string) => ALLOWED.test(m);

export async function saveFile(buf: Buffer, mime: string, directory?: string) {
  const ext = mime.split("/")[1].replace("svg+xml", "svg").replace("jpeg", "jpg").replace("quicktime", "mov").replace("mpeg", "mp3").replace("x-m4a", "m4a");
  const d = new Date();
  const folder = directory ?? `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const key = `${folder}/${randomToken(18)}.${ext}`;
  const full = path.join(ROOT, key);
  if (!mediaPath(full)) throw new Error("Invalid storage directory");
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, buf);
  return key;
}

export async function readStored(key: string) {
  const full = path.resolve(ROOT, key);
  if (!mediaPath(full)) return null; // защита от ../
  try {
    const st = await stat(full);
    return { buf: await readFile(full), size: st.size };
  } catch {
    return null;
  }
}

/** Read at most maxBytes from a regular stored file, even if its size changes during the read. */
export async function readStoredWithinLimit(key: string, maxBytes: number): Promise<Buffer | null> {
  const full = path.resolve(ROOT, key);
  if (!mediaPath(full) || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) return null;
  try {
    const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || !info.size || info.size > maxBytes) return null;
      const bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) return null;
        offset += bytesRead;
      }
      return (await file.stat()).size === info.size ? bytes : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

export async function removeStored(key: string) {
  const full = path.resolve(ROOT, key);
  if (mediaPath(full)) await rm(full, { force: true });
}

export const fileUrl = (key: string) => `/api/files/${key}`;
