import { z } from "zod";
import type { TaskOptions } from "@/lib/tasks/catalog";

export const IMAGE_COORDINATES = 10_000;
export const MAX_IMAGE_STROKE_POINTS = 192;
export const MAX_IMAGE_NOTE_LENGTH = 180;

const coordinate = z.number().int().min(0).max(IMAGE_COORDINATES);
const point = z.tuple([coordinate, coordinate]);
const id = z.string().uuid();
const mark = z.discriminatedUnion("kind", [
  z.object({ id, kind: z.literal("pen"), points: z.array(point).min(1).max(MAX_IMAGE_STROKE_POINTS) }),
  z.object({ id, kind: z.literal("marker"), points: z.array(point).min(1).max(MAX_IMAGE_STROKE_POINTS) }),
  z.object({ id, kind: z.literal("ellipse"), start: point, end: point }),
  z.object({ id, kind: z.literal("text"), at: point, text: z.string().trim().min(1).max(MAX_IMAGE_NOTE_LENGTH) }),
]);

export const imageAnnotationRequest = z.object({
  taskId: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/),
  src: z.string().min(1).max(4096),
  edit: z.discriminatedUnion("op", [
    z.object({ op: z.literal("add"), mark }),
    z.object({ op: z.literal("remove"), id }),
  ]),
});

export type ImagePoint = z.infer<typeof point>;
export type ImageMark = z.infer<typeof mark>;
export type ImageAnnotationEdit = z.infer<typeof imageAnnotationRequest>["edit"];
export type ImageLayer = { src: string; revision: number; marks: ImageMark[] };
type ImageAnnotations = Record<string, ImageLayer[]>;

type PhotoTask = { type: string; options: TaskOptions };
export function taskPhotos({ type, options }: PhotoTask) {
  if (type === "text") return options.images?.slice(0, 1) ?? [];
  if (type === "image" || type === "textorder") return options.images ?? [];
  return [];
}

export function readImageAnnotations(board: unknown): ImageAnnotations {
  return (board as { imageAnnotations?: ImageAnnotations } | null)?.imageAnnotations ?? {};
}

export function projectImageAnnotations(board: unknown, tasks: (PhotoTask & { id: string })[]): ImageAnnotations {
  const annotations = readImageAnnotations(board);
  return Object.fromEntries(tasks.flatMap((task) => {
    if (!Object.hasOwn(annotations, task.id)) return [];
    const layers = annotations[task.id];
    const images = new Set(taskPhotos(task).map(({ src }) => src));
    return [[task.id, layers.filter(({ src }) => images.has(src))]];
  }));
}

export function changeImageAnnotations(board: unknown, taskId: string, src: string, edit: ImageAnnotationEdit) {
  const annotations = readImageAnnotations(board);
  const pictures = Object.hasOwn(annotations, taskId) ? annotations[taskId] : [];
  const previous = pictures.find((picture) => picture.src === src) ?? { src, revision: 0, marks: [] };
  const duplicate = edit.op === "add" ? previous.marks.some((item) => item.id === edit.mark.id)
    : !previous.marks.some((item) => item.id === edit.id);
  if (duplicate) return { annotations, layer: previous, changed: false };
  if (edit.op === "add" && previous.marks.length >= 100) return null;
  const marks = edit.op === "add" ? [...previous.marks, edit.mark] : previous.marks.filter((item) => item.id !== edit.id);
  const layer = { src, revision: previous.revision + 1, marks };
  const next = { ...annotations, [taskId]: [...pictures.filter((picture) => picture.src !== src), layer] };
  if (edit.op === "add" && JSON.stringify(next).length > 512_000) return null;
  return { annotations: next, layer, changed: true };
}
