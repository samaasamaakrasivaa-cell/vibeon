import type { TaskOptions } from "../tasks/catalog";
import { builderRevision } from "../tasks/builder-revision";
import { videoEmbed } from "../tasks/parse";

export type Clip = { videoId: string; start: number; end?: number };
export type Playback = { position: number; playing: boolean; at: number };
export type VideoSnapshot = { version: string; now: number; playback: Playback | null };

function timestamp(value: string | null) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i.exec(value ?? "");
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

export function youtubeClip(options: TaskOptions): Clip | null {
  const url = options.src?.trim();
  if (!url) return null;
  const source = videoEmbed(url);
  if (source?.host !== "youtube") return null;
  const videoId = new URL(source.src).pathname.split("/").pop()!;
  const { searchParams: params, hash } = new URL(url);
  const explicit = options.clipStart != null || options.clipEnd != null;
  const start = explicit
    ? Math.round(options.clipStart ?? 0)
    : timestamp(params.get("start") ?? params.get("t") ?? new URLSearchParams(hash.slice(1)).get("t"));
  const end = explicit ? Math.round(options.clipEnd ?? 0) : timestamp(params.get("end"));
  return { videoId, start: Math.max(0, start), end: end > start ? end : undefined };
}

export function videoSlot(template: string, pin: number, id: string, options: TaskOptions) {
  const clip = youtubeClip(options);
  return clip && JSON.stringify([template, pin, id, builderRevision(options), clip.videoId, clip.start, clip.end]);
}

export function timeline(clip: Clip, state: Playback, now: number) {
  const elapsed = state.playing ? Math.max(0, now - state.at) / 1000 : 0;
  const position = Math.max(clip.start, state.position + elapsed);
  return clip.end !== undefined && position >= clip.end
    ? { position: clip.start, playing: false }
    : { position, playing: state.playing };
}
