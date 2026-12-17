import { z } from "zod";
import { normalizeWriting38Prompt } from "./ege-prompt-structure";

export type SourceCard = {
  taskId: string;
  slide: number;
  title: string;
  section: string;
  number: number;
  text: string;
  image?: string;
  priority: number;
  recommended?: boolean;
};

const item = z
  .object({
    taskId: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[\w-]+$/u),
    slide: z.number().int().min(-1).max(9999),
  })
  .strict();
type Item = z.infer<typeof item>;
const selection = z.array(item).min(1).max(6);
export const manualSourceId = "ege:manual";
export const fileSourceId = (hash: string) => "ege:file:" + hash;
export const lessonSourceId = (items: Item[]) =>
  "ege:lesson:" + JSON.stringify(items.map(({ taskId, slide }) => ({ taskId, slide })));

export function parseSourceId(
  id: string,
): null | { mode: "invalid" } | { mode: "manual" } | { mode: "file"; hash: string } | { mode: "lesson"; items: Item[] } {
  if (!id.startsWith("ege:")) return id.length <= 100 ? null : { mode: "invalid" };
  if (id === manualSourceId) return { mode: "manual" };
  if (/^ege:file:[a-f0-9]{64}$/u.test(id)) return { mode: "file", hash: id.slice(9) };
  if (id.startsWith("ege:lesson:") && id.length <= 1500) {
    try {
      const items = selection.parse(JSON.parse(id.slice(11)));
      if (lessonSourceId(items) === id && new Set(items.map((i) => i.taskId + ":" + i.slide)).size === items.length)
        return { mode: "lesson", items };
    } catch {
      /* An invalid selector must never fall back to another source. */
    }
  }
  return { mode: "invalid" };
}
export const egeSourceId = z
  .string()
  .min(1)
  .max(1500)
  .refine((id) => parseSourceId(id)?.mode !== "invalid");

export type SourcePage = { image: string; page: number; file: File };
type PageReading = { text: string; data: string; variant?: "38.1" | "38.2" };
export type SourceUpload = PageReading & { hash: string; originalImages: string[] };

export function fileEndpoint(endpoint: string, task: string, batch: string | undefined, exam: "writing" | "speaking") {
  return (
    endpoint.replace(/\/(?:ege-condition|speaking4)$/u, "/ege-file") +
    "?" +
    new URLSearchParams({ task, ...(batch ? { batch } : {}), exam })
  );
}

function mimeForName(name: string) {
  const ext = name.split(".").at(-1)?.toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png" || ext === "webp") return "image/" + ext;
  return ext === "pdf" ? "application/pdf" : "application/octet-stream";
}

async function sendFile(endpoint: string, file: File, en: boolean, page?: number) {
  const tooBig = file.size > 10 * 1024 * 1024;
  const response = tooBig
    ? undefined
    : await fetch(endpoint + (page ? "&action=read&page=" + page : "&action=preview"), {
        method: "POST",
        headers: { "Content-Type": file.type || mimeForName(file.name) },
        body: file,
        cache: "no-store",
        redirect: "error",
        credentials: "same-origin",
      });
  if (!response?.ok) {
    const status = response?.status ?? 413;
    const reason = (await response?.json().catch(() => undefined))?.reason;
    const specific: Record<string, string[]> = {
      textSize: ["Слишком много текста. Выберите страницу только с условием.", "Too much text. Select just the prompt."],
      imageSize: ["Уменьшите разрешение до 12 мегапикселей.", "Reduce the image to 12 megapixels."],
      previewSize: ["Уменьшите размер изображений или разделите PDF.", "Reduce image size or split the PDF."],
      timeout: [
        "Файл обрабатывался слишком долго. Попробуйте уменьшить размер.",
        "Processing timed out. Try a smaller file.",
      ],
      busy: ["Распознавание занято. Повторите попытку через минуту.", "Recognition is busy. Try again in a minute."],
    };
    if (Object.hasOwn(specific, reason)) throw new Error(specific[reason][en ? 1 : 0]);
    const message =
      status === 413
        ? [
            "До 10 МБ на файл и до 10 страниц в PDF. Уменьшите файл или разделите PDF.",
            "Limit of 10 MB per file and 10 pages per PDF. Reduce the file size or split the PDF.",
          ]
        : status === 429
          ? ["Слишком много запросов. Попробуйте позже.", "Too many requests. Try again later."]
          : status === 415
            ? ["Выберите изображение JPG, PNG, WebP или PDF.", "Choose a JPG, PNG, WebP or PDF."]
            : status === 403 || status === 404
              ? ["Проверьте доступ к упражнению.", "Check your access to this exercise."]
              : [
                  "Не удалось прочитать файл. Проверьте, что он открывается без пароля.",
                  "Could not read the file. Check that it opens without a password.",
                ];
    throw new Error(message[en ? 1 : 0]);
  }
  return response.json();
}

export async function previewSourceFile(endpoint: string, file: File, en: boolean): Promise<SourcePage[]> {
  const { pages } = (await sendFile(endpoint, file, en)) as { pages: Omit<SourcePage, "file">[] };
  return pages.map(({ image, page }) => ({ image, page, file }));
}

export function combinePages(pages: PageReading[]): PageReading {
  const variants = new Set(pages.map((page) => page.variant).filter(Boolean));
  const rows = new Set(
    pages.flatMap(({ data }) =>
      data
        .split("\n")
        .map((row) => row.trim())
        .filter(Boolean),
    ),
  );
  return {
    text: normalizeWriting38Prompt(
      pages
        .map(({ text }) => text.trim())
        .filter(Boolean)
        .join("\n"),
    ),
    data: [...rows].join("\n"),
    variant: variants.size === 1 ? [...variants][0] : undefined,
  };
}

// Files stay outside the lesson. Only a digest of the ordered selection and the confirmed fields are reused.
export async function readSourcePages(endpoint: string, pages: SourcePage[], en: boolean): Promise<SourceUpload> {
  if (!pages.length || pages.length > 6) throw new Error(en ? "Select 1–6 pages." : "Выберите от 1 до 6 страниц.");
  const readings: PageReading[] = [];
  const digests = new Map<File, string>();
  const hash = async (bytes: ArrayBuffer) =>
    Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (n) => n.toString(16).padStart(2, "0")).join(
      "",
    );
  for (const { file, page } of pages) {
    if (!digests.has(file)) digests.set(file, await hash(await file.arrayBuffer()));
    readings.push(await sendFile(endpoint, file, en, page));
  }
  const key = pages.map(({ file, page }) => digests.get(file) + ":" + page).join("|");
  return {
    ...combinePages(readings),
    originalImages: pages.map((page) => page.image),
    hash: await hash(new TextEncoder().encode(key).buffer),
  };
}
