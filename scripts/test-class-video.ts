import assert from "node:assert/strict";
import { timeline, videoSlot, youtubeClip } from "../src/lib/class/video";
import { changeVideo, videoState } from "../src/lib/live/video";

const videoId = "0123456789A";
const clip = { videoId, start: 500, end: 560 };
for (const path of [
  "youtu.be/" + videoId,
  "www.youtube.com/watch?v=" + videoId,
  "youtube-nocookie.com/embed/" + videoId,
  "m.youtube.com/shorts/" + videoId,
  "youtube.com/live/" + videoId,
]) {
  const src = "https://" + path;
  assert.deepEqual(youtubeClip({ src, clipStart: 500, clipEnd: 560 }), clip);
  assert.deepEqual(youtubeClip({ src: src + (src.includes("?") ? "&" : "?") + "t=8m20s&end=560" }), clip);
}
assert.equal(youtubeClip({ src: "https://example.invalid/watch?v=" + videoId }), null);
const src = "https://youtu.be/" + videoId;
const slot = videoSlot("lesson", 2, "a", { src, clipStart: 500, clipEnd: 560 })!;
for (const changed of [
  videoSlot("lesson", 3, "a", { src, clipStart: 500, clipEnd: 560 }),
  videoSlot("lesson", 2, "b", { src, clipStart: 500, clipEnd: 560 }),
  videoSlot("lesson", 2, "a", { src, clipStart: 500, clipEnd: 561 }),
  videoSlot("lesson", 2, "a", { src, clipStart: 500, clipEnd: 560, builderRevision: crypto.randomUUID() }),
]) {
  assert.notEqual(changed, slot);
}
const playing = { at: 1000, position: 500, playing: true };
for (const [now, pos] of [
  [0, 500],
  [1000, 500],
  [36000, 535],
  [60999, 559.999],
  [61000, 500],
  [91000, 500],
]) {
  assert.deepEqual(timeline(clip, playing, now), { position: pos, playing: now < 61000 });
}
assert.equal(timeline(clip, { ...playing, position: 530, playing: false }, 95000).position, 530);
assert.equal(changeVideo("a", slot, "", playing), true);
const version = videoState("a")!.version;
assert.equal(changeVideo("a", slot, "", null), false);
assert.equal(changeVideo("a", "other", version, null), false);
assert.equal(videoState("b"), undefined);
assert.equal(changeVideo("a", slot, version, null), true);
assert.equal(videoState("a")!.playback, null);
assert.equal(changeVideo("a", slot, version, playing), false);
console.log("PASS clip URLs, boundaries, room, revision and command order");
