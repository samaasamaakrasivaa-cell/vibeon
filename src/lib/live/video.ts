import "server-only";
import type { Playback } from "../class/video";

// Same lifetime and room boundary as the live bus. Never persist an autoplay
// command in a lesson, an answer, the course template or a learner profile.
type Entry = { slot: string; version: string; at: number; playback: Playback | null };
const globalVideo = globalThis as typeof globalThis & { videoRooms?: Map<string, Entry> };
const rooms = (globalVideo.videoRooms ??= new Map<string, Entry>());
export function videoState(room: string) {
  const state = rooms.get(room);
  if (state && Date.now() - state.at < 2 * 60 * 60 * 1000) return state;
  rooms.delete(room);
}

export function changeVideo(room: string, slot: string, expected: string, playback: Playback | null) {
  const prior = videoState(room);
  if ((prior?.version ?? "") !== expected || (!playback && prior?.slot !== slot)) return false;
  rooms.delete(room);
  if (rooms.size >= 2000) rooms.delete(rooms.keys().next().value!);
  rooms.set(room, { slot, playback, at: Date.now(), version: crypto.randomUUID() });
  return true;
}
