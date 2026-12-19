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
      assert.ok(Buffer.isBuffer(wav), format);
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
    assert.ok(Buffer.isBuffer(mp4Wav));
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
    // A real WebM like a saved browser answer, silent except for the last 13 seconds.
    const longWebm = audio("webm", ["-c:a", "libopus", "-b:a", "24k"], 313, "pipe:1",
      "sine=frequency=440:sample_rate=16000:duration=13,adelay=300000");
    const saved = url(await saveFile(longWebm, "audio/webm", namespace));
    const full = await readHomeworkSpeechWav(lessonId, saved);
    assert.ok(Buffer.isBuffer(full), "a saved 5:13 answer must be decoded");
    const pcm = full.subarray(44);
    assert.ok(Math.abs(pcm.length - 313 * 32_000) < 640);
    assert.ok(pcm.subarray(-3200).some(byte => byte !== 0), "the final tone must survive");

    // Exercise the real provider's chunking against a local stub, including the 5 s remainder.
    const { yandexStt } = await import("../src/lib/ai/providers");
    const originalFetch = globalThis.fetch;
    try {
      let bytes = 0, calls = 0;
      globalThis.fetch = async (_, init) => {
        assert.ok(init?.body instanceof Uint8Array);
        assert.ok(init.body.length <= 28 * 32_000);
        assert.deepEqual(init.body, new Uint8Array(pcm.subarray(bytes, bytes + init.body.length)));
        bytes += init.body.length;
        return Response.json({ result: String(++calls) });
      };
      assert.equal(await yandexStt(pcm, "en-US"), "1 2 3 4 5 6 7 8 9 10 11 12");
      assert.equal(bytes, pcm.length);
      calls = 0;
      globalThis.fetch = async () => ++calls === 12 ? new Response("", { status: 503 }) : Response.json({ result: "partial" });
      await assert.rejects(yandexStt(pcm, "en-US"), /503/);
    } finally {
      globalThis.fetch = originalFetch;
    }


    const { yandexPlacementStt } = await import("../src/lib/ai/providers");
    let uploads = 0, polls = 0;
    try {
      globalThis.fetch = async (input, options) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("recognizeFileAsync")) {
          uploads++;
          const request = JSON.parse(String(options?.body));
          assert.ok(pcm.equals(Buffer.from(request.content,"base64")));
          return Response.json({ id:"homework-test" });
        }
        if (path.endsWith("/operations/homework-test")) {
          if (++polls === 1) throw new Error("temporary poll failure");
          return Response.json({done:true});
        }
        assert.equal(path,"/stt/v3/getRecognition");
        return Response.json([{result:{final:{alternatives:[{text:"ending",words:[
          {text:"ending",startTimeMs:"312000",endTimeMs:"312900"},
        ]}]}}}]);
      };
      await assert.rejects(yandexPlacementStt(pcm,"homework-test"), /temporary poll failure/);
      const again = await yandexPlacementStt(pcm,"homework-test");
      assert.equal(again.words[0].toMs,312900);
      assert.equal(uploads,1);
    } finally { globalThis.fetch = originalFetch; }

    // Input stays below 10 MiB even when decoded PCM is considerably larger.
    const { MAX_TASK_TIMER_SECONDS } = await import("../src/lib/tasks/catalog");
    for (const seconds of [300, MAX_TASK_TIMER_SECONDS, MAX_TASK_TIMER_SECONDS + 2, MAX_TASK_TIMER_SECONDS + 2 + 1 / 8000]) {
      const fixture = path.join(directory, `long-${seconds}.wav`);
      audio("wav", [], seconds, fixture, "anullsrc=r=8000:cl=mono");
      const input = await readFile(fixture);
      assert.ok(input.length < 10 * 1024 * 1024);
      const result = await readHomeworkSpeechWav(lessonId, url(await saveFile(input, "audio/wav", namespace)));
      if (seconds > MAX_TASK_TIMER_SECONDS + 2) {
        assert.equal(result, "too-long");
      } else {
        assert.ok(Buffer.isBuffer(result));
        assert.equal(result.readUInt32LE(40), seconds * 32_000);
      }
    }

    const concurrent = await Promise.all([1, 2, 3].map(() => readHomeworkSpeechWav(lessonId, recording)));
    assert.equal(concurrent[2], "busy");
    assert.ok(Buffer.isBuffer(await readHomeworkSpeechWav(lessonId, recording)));

    console.log("Homework audio: WAV, WebM, Ogg, MP4, 5:13 tail, STT failure, duration, file and concurrency limits passed.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
