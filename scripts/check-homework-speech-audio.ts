import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const lessonId = "synthetic-speaking";
const namespace = `private/class-recordings/${lessonId}`;

function audio(format: string, options: string[] = [], seconds = 0.2, destination = "pipe:1", source = "anullsrc=r=48000:cl=stereo") {
  return execFileSync("ffmpeg", [
    "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", source,
    "-t", String(seconds), ...options, "-f", format, destination,
  ], { timeout: 10_000, maxBuffer: 1024 * 1024 });
}

async function main() {
  const directory = await mkdtemp(path.join(tmpdir(), "vibeon-homework-speech-"));
  process.env.UPLOAD_DIR = directory;
  try {
    const { saveFile } = await import("../src/lib/storage");
    const { readHomeworkSpeechWav } = await import("../src/lib/ai/homework-speech-audio");
    const url = (key: string) => `/api/class/${lessonId}/recording/${path.basename(key)}`;
    let webm: Buffer | undefined;
    let recording = "";
    for (const [format, options] of [
      ["wav", []], ["webm", ["-c:a", "libopus"]], ["ogg", ["-c:a", "libopus"]],
      ["mp4", ["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov"]],
    ] satisfies [string, string[]][]) {
      const fixture = path.join(directory, `${format}-fixture`);
      // FFmpeg must be able to seek to write the length in the WAV header.
      if (format === "wav") audio(format, options, 0.2, fixture);
      const input = format === "wav" ? await readFile(fixture) : audio(format, options);
      const current = url(await saveFile(input, `audio/${format}`, namespace));
      const wav = await readHomeworkSpeechWav(lessonId, current);
      assert.ok(wav, format);
      assert.equal(wav.toString("ascii", 0, 4), "RIFF");
      assert.equal(wav.readUInt32LE(4), wav.length - 8);
      assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
      assert.equal(wav.readUInt16LE(20), 1);
      assert.equal(wav.readUInt16LE(22), 1);
      assert.equal(wav.readUInt32LE(24), 16_000);
      assert.equal(wav.readUInt16LE(34), 16);
      assert.equal(wav.toString("ascii", 36, 40), "data");
      assert.equal(wav.readUInt32LE(40), wav.length - 44);
      assert.ok(wav.length >= 5_000 && wav.length <= 8_000);
      if (format === "webm") { webm = input; recording = current; }
    }
    const mp4Fixture = path.join(directory, "aac-index-at-end.mp4");
    audio("mp4", ["-c:a", "aac"], 14, mp4Fixture, "sine=frequency=440:sample_rate=48000");
    const mp4 = await readFile(mp4Fixture);
    const mediaStart = mp4.indexOf("mdat"), indexStart = mp4.indexOf("moov");
    assert.ok(mediaStart > 0 && indexStart - mediaStart > 64_000, "the MP4 index follows audio larger than the pipe buffer");
    const mp4Wav = await readHomeworkSpeechWav(lessonId, url(await saveFile(mp4, "audio/mp4", namespace)));
    assert.ok(mp4Wav);
    assert.equal(mp4Wav.readUInt32LE(40), mp4Wav.length - 44);
    assert.ok(mp4Wav.length >= 448_000 && mp4Wav.length < 452_000);

    assert.ok(webm);
    assert.equal(await readHomeworkSpeechWav("another-lesson", recording), null);
    assert.equal(await readHomeworkSpeechWav(lessonId, recording + "?raw=1"), null);
    assert.equal(await readHomeworkSpeechWav(lessonId, `https://example.test${recording}`), null);
    assert.equal(await readHomeworkSpeechWav(lessonId, url(await saveFile(webm, "audio/wav", namespace))), null);
    assert.equal(await readHomeworkSpeechWav(lessonId, url(await saveFile(Buffer.from("invalid"), "audio/webm", namespace))), null);

    const oversized = await saveFile(webm, "audio/webm", namespace);
    await truncate(path.join(directory, oversized), 10 * 1024 * 1024 + 1);
    assert.equal(await readHomeworkSpeechWav(lessonId, url(oversized)), null);
    const longFixture = path.join(directory, "long-fixture.wav");
    audio("wav", ["-ar", "8000", "-ac", "1"], 301, longFixture);
    const tooLong = await readFile(longFixture);
    assert.ok(tooLong.length < 10 * 1024 * 1024);
    assert.equal(await readHomeworkSpeechWav(lessonId, url(await saveFile(tooLong, "audio/wav", namespace))), null);

    console.log("Homework speech audio: local WAV, WebM, Ogg, ordinary and fragmented MP4, and input limits passed.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
