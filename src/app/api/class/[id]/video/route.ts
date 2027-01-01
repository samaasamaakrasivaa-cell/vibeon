import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { classAccess, type LiveState } from "@/lib/live/access";
import { publish } from "@/lib/live/bus";
import { changeVideo, videoState } from "@/lib/live/video";
import { videoSlot, youtubeClip } from "@/lib/class/video";
import type { TaskOptions } from "@/lib/tasks/catalog";

const command = z
  .object({
    taskId: z.string().min(1).max(128),
    slot: z.string().max(512),
    change: z
      .object({
        version: z.string().max(36),
        playback: z.object({ position: z.number().finite().nonnegative(), playing: z.boolean() }).strict().nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();
const reject = (status: number) => new Response(null, { status });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return reject(401);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reject(415);
  if (!(await rateLimit("class-video:" + user.id, 300))) return reject(429);
  const parsed = command.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reject(400);
  const { taskId, slot, change } = parsed.data;
  const access = await classAccess((await params).id, user);
  if (!access || (change && access.role !== "teacher")) return reject(403);
  const { host } = access;
  const live = host.live as LiveState | null;
  if (
    !host.templateId ||
    host.status === "CANCELLED" ||
    access.lesson.status === "CANCELLED" ||
    live?.hidden?.includes(taskId)
  )
    return reject(404);
  const task = await db.task.findFirst({
    where: {
      id: taskId,
      templateId: host.templateId,
      section: "lesson",
      type: "video",
      hidden: false,
      template: { unit: { course: { teacherId: host.teacherId! } } },
    },
    select: { options: true },
  });
  const options = task?.options as TaskOptions | undefined;
  if (!options || options.teacherOnly) return reject(404);
  const clip = youtubeClip(options);
  if (!clip || slot !== videoSlot(host.templateId, live?.templatePinnedAt ?? 0, taskId, options)) return reject(409);
  if (change) {
    const p = change.playback;
    if (p && (p.position < clip.start || p.position >= (clip.end ?? 86400))) return reject(422);
    if (!changeVideo(host.id, slot, change.version, p && { ...p, at: Date.now() })) return reject(409);
    publish("class:" + host.id, "videoChanged", { videoVersion: videoState(host.id)?.version });
  }
  const state = videoState(host.id);
  return Response.json(
    { version: state?.version ?? "", now: Date.now(), playback: state?.slot === slot ? state.playback : null },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
