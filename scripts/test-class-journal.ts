import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { actionSignal, decodeReport, range, signals } from "../src/lib/class/room-signals";
import { roomReport } from "../src/components/class/roomReport";

async function test() {
  const now = Date.parse("2026-12-27T07:00:00Z");
  const day = "2026-12-27";
  assert.deepEqual(range(day, "09:20", "09:30", now), {
    from: Date.parse(day + "T06:20Z"), until: Date.parse(day + "T06:30Z"),
  });
  assert.equal(range("2026-12-26", "23:59", "00:10", now)?.until, Date.parse("2026-12-26T21:10Z"));
  assert.equal(range(day, "09:20", "11:21", now), undefined);
  assert.equal(range("2026-12-01", "09:20", "09:30", now), undefined);
  assert.equal(range("2026-12-32", "09:20", "09:30", now), undefined);
  assert.equal(actionSignal("chat"), undefined);
  assert.equal(actionSignal("live", { rubricId: "sample" }), undefined);
  assert.equal(actionSignal("live", { spotlight: {} }), "show");
  const code = "abcdefabcdef";
  for (const bad of ["invalid", JSON.stringify([code, code, [[1, 200, 5, 0, "payload"]]]),
    JSON.stringify([code, code, Array(17).fill([0, 200, 0, 0])]),
    JSON.stringify([code, code, [[signals.length, 200, 0, 0]]]),
    JSON.stringify([code, code, [[1, -1, 0, 0]]]), "x".repeat(1700)]) assert.equal(decodeReport(bad), undefined);
  process.env.NEXT_PUBLIC_BUILD = code;
  const report = roomReport();
  report.mark("open");
  report.bind(code);
  const first = report.packet();
  assert.equal(decodeReport(first.header!)?.events[0].event, "open");
  report.mark("reopen");
  first.ack();
  assert.equal(decodeReport(report.packet().header!)?.events[0].event, "reopen");
  for (let i = 0; i < 100; i++) report.mark("online");
  assert.equal(decodeReport(report.packet().header!)?.events.length, 16);

  const root = await mkdtemp(path.join(tmpdir(), "room-only-"));
  process.env.UPLOAD_DIR = root;
  process.env.CLASS_JOURNAL = "on";
  const dir = path.join(root, ".room-journal");
  await mkdir(dir);
  try {
    const { journal, readJournal, sweepJournal, clientJournal } = await import("../src/lib/live/journal");
    const { readStored, readStoredWithinLimit, removeStored, saveFile } = await import("../src/lib/storage");
    const hour = Math.floor(Date.now() / 3600000);
    const old = path.join(dir, (hour - 337) + ".jsonl");
    await writeFile(old, "expired");
    await sweepJournal();
    await assert.rejects(access(old));
    const start = Date.now();
    for (let i = 0; i < 200; i++) journal("private-room", "private-user", "student", "answer", 20, 200);
    clientJournal("private-room", "private-user", "student", JSON.stringify([code, code, [[0, 200, 50, 0]]]));
    journal("other-room", "private-user", "teacher", "close");
    const read = (room?: string) => readJournal(start, start + 60000, room);
    for (let i = 0; i < 100 && (await read()).rows.length < 8; i++) await new Promise(resolve => setTimeout(resolve, 20));
    const { rows } = await read();
    assert.equal(rows.filter(r => r.event === "answer").length, 6);
    assert.equal((await read(rows.find(r => r.source === "browser")!.room)).rows.length, 7);
    assert.equal(new Set(rows.map(r => r.actor)).size, 2);
    const key = ".room-journal/" + (await readdir(dir))[0];
    assert.equal(await readStored(key), null);
    assert.equal(await readStoredWithinLimit(key, 65536), null);
    await removeStored(key);
    await assert.rejects(saveFile(Buffer.alloc(0), "image/png", ".room-journal"));
    assert.ok(!(await readFile(path.join(root, key), "utf8")).includes("private-"));
    process.env.CLASS_JOURNAL = "off";
    assert.equal((await read()).rows.length, 0);
    journal("other-room", "private-user", "teacher", "error");
    process.env.CLASS_JOURNAL = "on";
    assert.equal((await read()).rows.length, rows.length);
    console.log("Class journal: UTC/MSK, allowlist, queue, rate, expiry, file isolation, disabled mode passed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
void test();
