import "server-only";
import { execFile } from "node:child_process";
import { MAX_TASK_TIMER_SECONDS } from "../tasks/catalog";
import { readStoredWithinLimit } from "../storage";

const MAX_INPUT_BYTES = 10 * 1024 * 1024;
// Allow MediaRecorder to finish the last packet when the task timer stops it.
const STOP_GRACE_SECONDS = 2;
const MAX_SECONDS = MAX_TASK_TIMER_SECONDS + STOP_GRACE_SECONDS;
const SAMPLE_RATE = 16_000;
const SAMPLE_BYTES = 2;
const MAX_PCM_BYTES = MAX_SECONDS * SAMPLE_RATE * SAMPLE_BYTES;
// Limit decoded output separately from the compressed upload, with a 1 ms overflow probe.
const PROBE_SAMPLES = SAMPLE_RATE / 1000;
const MAX_OUTPUT_BYTES = MAX_PCM_BYTES + PROBE_SAMPLES * SAMPLE_BYTES;
const DEADLINE_MS = 10_000;
const MAX_ACTIVE = 2;
const demuxers = new Map([["webm", "matroska"], ["ogg", "ogg"], ["mp4", "mov"], ["wav", "wav"]]);
let active = 0;

function decode(input: Buffer, format: string, timeout: number): Promise<Buffer | null> {
  // The MP4 index may follow the audio. Cache only the bounded stdin to allow seeking back.
  const mp4 = format === "mov";
  const args = [
    "-nostdin", "-loglevel", "quiet", "-xerror", "-max_alloc", "33554432", "-filter_threads", "1",
    "-protocol_whitelist", mp4 ? "pipe,cache" : "pipe", "-threads", "1",
    ...(mp4 ? ["-read_ahead_limit", "-1", "-enable_drefs", "0"] : []),
    "-f", format, "-i", mp4 ? "cache:pipe:0" : "pipe:0",
    "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", String(SAMPLE_RATE),
    "-af", "asetpts=N/SR/TB", "-t", String(MAX_SECONDS + PROBE_SAMPLES / SAMPLE_RATE), "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
  ];
  return new Promise((resolve) => {
    const child = execFile("ffmpeg", args, {
      timeout, killSignal: "SIGKILL", maxBuffer: MAX_OUTPUT_BYTES, encoding: "buffer",
      env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV, LC_ALL: "C" },
    }, (error, stdout) => resolve(error ? null : stdout));
    // FFmpeg can reject the input before reading it all and close its pipe.
    child.stdin?.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "EPIPE") child.kill("SIGKILL");
    });
    child.stdin?.end(input);
  });
}

function wavFromPcm(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * SAMPLE_BYTES, 28);
  header.writeUInt16LE(SAMPLE_BYTES, 32);
  header.writeUInt16LE(SAMPLE_BYTES * 8, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** The caller has already authorized this exact recording on the current answer. */
export async function readHomeworkSpeechWav(lessonId: string, recording: string): Promise<Buffer | "too-long" | "busy" | null> {
  const prefix = `/api/class/${lessonId}/recording/`;
  if (!/^[\w-]{1,60}$/.test(lessonId) || !recording.startsWith(prefix)) return null;
  const file = recording.slice(prefix.length);
  const match = /^[\w-]{24}\.(webm|ogg|mp4|wav)$/.exec(file);
  const format = match?.[0] === file ? demuxers.get(match[1]) : undefined;
  if (!format) return null;
  if (active >= MAX_ACTIVE) return "busy";

  const deadline = Date.now() + DEADLINE_MS;
  active++;
  try {
    const input = await readStoredWithinLimit(`private/class-recordings/${lessonId}/${file}`, MAX_INPUT_BYTES);
    const remaining = deadline - Date.now();
    if (!input || remaining <= 0) return null;
    const pcm = await decode(input, format, remaining);
    if (!pcm?.length || pcm.length % SAMPLE_BYTES) return null;
    if (pcm.length > MAX_PCM_BYTES) return "too-long";
    return wavFromPcm(pcm);
  } finally {
    active--;
  }
}
