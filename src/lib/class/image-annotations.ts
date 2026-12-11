import { z } from "zod";
import type { TaskOptions } from "@/lib/tasks/catalog";

export const IMAGE_COORDINATES = 10_000;
export const MAX_IMAGE_STROKE_POINTS = 192;
export const MAX_IMAGE_NOTE_LENGTH = 180;
export const IMAGE_STROKES = {
  pen: { min: 1, max: 12, defaultWidth: 3 },
  marker: { min: 5, max: 26, defaultWidth: 14 },
} as const;

const coordinate = z.number().int().min(0).max(IMAGE_COORDINATES);
const point = z.tuple([coordinate, coordinate]);
const id = z.string().uuid();
const points = z.array(point).min(1).max(MAX_IMAGE_STROKE_POINTS);
const strokeWidth = (tool: keyof typeof IMAGE_STROKES) =>
  z.number().int().min(IMAGE_STROKES[tool].min).max(IMAGE_STROKES[tool].max).optional();
const mark = z.discriminatedUnion("kind", [
  z.object({ id, kind: z.literal("pen"), points, width: strokeWidth("pen") }),
  z.object({ id, kind: z.literal("marker"), points, width: strokeWidth("marker") }),
  z.object({ id, kind: z.literal("ellipse"), start: point, end: point }),
  z.object({ id, kind: z.literal("rect"), start: point, end: point }),
  z.object({ id, kind: z.literal("text"), at: point, text: z.string().trim().min(1).max(MAX_IMAGE_NOTE_LENGTH) }),
]);

export const imageAnnotationRequest = z.object({
  taskId: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/),
  src: z.string().min(1).max(4096),
  edit: z.discriminatedUnion("op", [
    z.object({ op: z.literal("add"), mark }),
    z.object({ op: z.literal("remove"), id }),
    z.object({ op: z.literal("moveText"), id, at: point }),
  ]),
});

export type ImagePoint = z.infer<typeof point>;
export type ImageMark = z.infer<typeof mark> & { editable?: boolean };
export type ImageAnnotationEdit = z.infer<typeof imageAnnotationRequest>["edit"];
type Mark = z.infer<typeof mark>;
type StoredMark = Mark | (Extract<Mark, { kind: "rect" }> & { points: ImagePoint[] });
export type ImageLayer<T = ImageMark> = { src: string; revision: number; marks: T[] };
type StoredLayer = ImageLayer<StoredMark>;
type ImageAnnotations<T> = Record<string, ImageLayer<T>[]>;
type AnnotationOwners = Record<string, string>;
type AnnotationActor = { id: string; teacher: boolean };

type PhotoTask = { type: string; options: TaskOptions };
export function taskPhotos({ type, options }: PhotoTask) {
  if (type === "text") return options.images?.slice(0, 1) ?? [];
  if (type === "image" || type === "textorder") return options.images ?? [];
  return [];
}

function annotationState(board: unknown) {
  const stored = board as { imageAnnotations?: ImageAnnotations<StoredMark>; imageAnnotationOwners?: AnnotationOwners } | null;
  return { annotations: stored?.imageAnnotations ?? {}, owners: stored?.imageAnnotationOwners ?? {} };
}

const ownershipKey = (taskId: string, src: string, id: string) => JSON.stringify([taskId, src, id]);

export function visibleImageLayer(layer: StoredLayer, owners: AnnotationOwners, taskId: string, actor: AnnotationActor): ImageLayer {
  return {
    ...layer,
    marks: layer.marks.map((item) => ({
      ...item, editable: actor.teacher || owners[ownershipKey(taskId, layer.src, item.id)] === actor.id,
    })),
  };
}

export function projectImageAnnotations(board: unknown, tasks: (PhotoTask & { id: string })[], actor: AnnotationActor): ImageAnnotations<ImageMark> {
  const { annotations, owners } = annotationState(board);
  return Object.fromEntries(tasks.flatMap((task) => {
    if (!Object.hasOwn(annotations, task.id)) return [];
    const images = new Set(taskPhotos(task).map(({ src }) => src));
    return [[task.id, annotations[task.id].filter(({ src }) => images.has(src)).map((layer) => visibleImageLayer(layer, owners, task.id, actor))]];
  }));
}

/** The previous image renderer reads points for shapes it does not recognise. */
function storedMark(item: Mark): StoredMark {
  if (item.kind !== "rect") return item;
  const [x, y] = item.start, [endX, endY] = item.end;
  return { ...item, points: [[x, y], [endX, y], [endX, endY], [x, endY], [x, y]] };
}

export function changeImageAnnotations(board: unknown, taskId: string, src: string, edit: ImageAnnotationEdit, actor: AnnotationActor) {
  const { annotations, owners } = annotationState(board);
  const pictures = Object.hasOwn(annotations, taskId) ? annotations[taskId] : [];
  const previous = pictures.find((picture) => picture.src === src) ?? { src, revision: 0, marks: [] };
  const id = edit.op === "add" ? edit.mark.id : edit.id;
  const key = ownershipKey(taskId, src, id);
  const existing = previous.marks.find((item) => item.id === id);
  const unchanged = { annotations, owners, layer: previous, changed: false };
  if (existing && !actor.teacher && owners[key] !== actor.id) return null;
  const nextOwners = { ...owners };
  let marks: StoredMark[];
  switch (edit.op) {
    case "add":
      if (existing) return unchanged;
      if (previous.marks.length >= 100) return null;
      marks = [...previous.marks, storedMark(edit.mark)];
      nextOwners[key] = actor.id;
      break;
    case "remove":
      if (!existing) return unchanged;
      marks = previous.marks.filter((item) => item.id !== id);
      delete nextOwners[key];
      break;
    case "moveText": {
      if (existing?.kind !== "text") return null;
      const at = edit.at;
      if (at[0] === existing.at[0] && at[1] === existing.at[1]) return unchanged;
      marks = previous.marks.map((item) => item.id === id ? { ...existing, at } : item);
      break;
    }
  }
  const layer = { src, revision: previous.revision + 1, marks };
  const next = { ...annotations, [taskId]: [...pictures.filter((picture) => picture.src !== src), layer] };
  if (edit.op === "add" && JSON.stringify([next, nextOwners]).length > 512_000) return null;
  return { annotations: next, owners: nextOwners, layer, changed: true };
}
