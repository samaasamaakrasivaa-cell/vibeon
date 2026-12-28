import "server-only";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, lstat, open, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { roomChannel } from "./bus";
import { decodeReport, signals, type Signal } from "../class/room-signals";

const HOUR = 3600000, TTL = 14 * 24 * HOUR, CAP = 2 * 1024 * 1024;
const root = path.resolve(process.env.UPLOAD_DIR || "./uploads", ".room-journal");
const hour = (time: number) => Math.floor(time / HOUR);
const file = (n: number) => path.join(root, n + ".jsonl");
const disabled = () => process.env.CLASS_JOURNAL === "off";
const digest = (...values: string[]) => createHash("sha256").update(JSON.stringify(["room-v1", ...values])).digest("hex").slice(0, 12);
const instance = roomChannel("journal-instance").slice(0, 12);
const version = (process.env.APP_VERSION || process.env.NEXT_PUBLIC_BUILD || "").slice(0, 12);
const server = /^[0-9a-f]{12}$/.test(version) ? version : "";
type Role = "teacher" | "student";
type Entry = {
  at: number; room: string; actor: string; role: Role; connection: string;
  source: "browser" | "server"; event: Signal; delay: number; status: number;
  server: string; client: string; instance: string;
};
const globalJournal = globalThis as typeof globalThis & { __roomJournal?: ReturnType<typeof init> };
function init() {
  return { counts: new Map<string, number>(), minute: 0, pending: 0, resume: 0, full: 0, swept: -1, tail: Promise.resolve() };
}
const state = globalJournal.__roomJournal ??= init();

async function directory() {
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw Error("journal unavailable");
}

export async function sweepJournal(now = Date.now()) {
  if (state.swept === hour(now)) return;
  await directory();
  for (const name of await readdir(root)) {
    if (/^\d+\.jsonl$/.test(name) && Number.parseInt(name) < hour(now - TTL)) await unlink(path.join(root, name));
  }
  state.swept = hour(now);
}

async function append(row: Entry) {
  const n = hour(row.at);
  if (state.full === n) return;
  await sweepJournal();
  const handle = await open(file(n), constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY |
    constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const info = await handle.stat();
    const line = JSON.stringify(row) + "\n";
    if (!info.isFile() || info.size + Buffer.byteLength(line) > CAP) { state.full = n; return; }
    await handle.write(line);
  } finally { await handle.close(); }
}

// All writes are best effort. Preserve the stream/response even on ENOSPC.
export function journal(host: string, user: string, role: Role, event: Signal, delay = 0, status = 0,
  stream = "", browser?: { version: string; age: number }) {
  try {
    const now = Date.now();
    if (disabled() || state.pending >= 128 || now < state.resume) return;
    const at = now - (browser?.age ?? 0);
    const room = digest("class", host);
    const actor = digest("participant", host, user, String(Math.floor((at + 10800000) / 86400000)));
    const source = browser ? "browser" : "server";
    const minute = Math.floor(now / 60000);
    if (minute !== state.minute) { state.minute = minute; state.counts.clear(); }
    const sampled = (event === "answer" || event === "snote") && status >= 200 && status < 300 && delay < 1500;
    const key = actor + source + (sampled ? event : "");
    const count = state.counts.get(key) ?? 0;
    if (count >= (sampled ? 6 : 40) || state.counts.size >= 10000) return;
    state.counts.set(key, count + 1);
    const row: Entry = { at, room, actor, role, source, event, instance, server,
      connection: stream ? digest("connection", stream) : "", client: browser?.version ?? "",
      delay: Math.max(0, Math.min(300000, Math.round(delay))), status };
    state.pending++;
    state.tail = state.tail.then(() => append(row)).catch(() => { state.resume = Date.now() + 60000; })
      .finally(() => { state.pending--; });
  } catch { /* diagnostics must not affect the lesson */ }
}

export function clientJournal(host: string, user: string, role: Role, header: string | null) {
  if (disabled()) return;
  const packet = decodeReport(header);
  if (!packet) return;
  for (const { event, delay, status, age } of packet.events)
    journal(host, user, role, event, delay, status, packet.connection, { version: packet.version, age });
}

/** Only called from the protected admin page. Bounded even if the file is corrupt. */
export async function readJournal(from: number, until: number, room = "") {
  const rows: Entry[] = [];
  let partial = false;
  if (disabled() || until <= from || until - from > 2 * HOUR || !Number.isSafeInteger(from) || !Number.isSafeInteger(until))
    return { rows, partial: true };
  try {
    await directory();
    for (let n = hour(from); n <= hour(until - 1); n++) {
      const handle = await open(file(n), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        .catch(error => { if (error.code !== "ENOENT") throw error; });
      if (!handle) continue;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > CAP) { partial = true; continue; }
        if (stat.size + 512 >= CAP) partial = true;
        const buffer = Buffer.alloc(stat.size);
        const { bytesRead } = await handle.read(buffer, 0, stat.size, 0);
        for (const line of buffer.toString("utf8", 0, bytesRead).split("\n")) {
          if (!line) continue;
          try {
            const row = JSON.parse(line) as Entry;
            if (!signals.includes(row.event) || !Number.isSafeInteger(row.at) ||
                ![row.room, row.actor, row.instance, row.client, row.server, row.connection].every(c => typeof c === "string" && /^(?:[a-f0-9]{12})?$/.test(c)) ||
                !["browser","server"].includes(row.source) || !["teacher","student"].includes(row.role) ||
                !Number.isSafeInteger(row.delay) || !Number.isSafeInteger(row.status)) throw Error();
            if (row.at >= Math.max(from, Date.now() - TTL) && row.at < until && (!room || room === row.room)) rows.push(row);
          } catch { partial = true; }
        }
      } finally { await handle.close(); }
    }
  } catch { partial = true; }
  return { rows: rows.sort((a,b) => b.at - a.at).slice(0, 500), partial: partial || rows.length > 500 || state.resume > Date.now() };
}
