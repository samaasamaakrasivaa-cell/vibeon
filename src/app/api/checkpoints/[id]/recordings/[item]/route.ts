import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { checkpointCards, checkpointKind, checkpointStatus } from "@/lib/checkpoints/definition";
import { syncRevisionNotice } from "@/lib/checkpoints/review-queue";
import { improvementTarget, refreshRevision, submitImprovement } from "@/lib/checkpoints/revision-server";
import { activeRevision } from "@/lib/checkpoints/revisions";
import { frozenCheckpoint } from "@/lib/assessment-profiles";
import { progress, snapshot } from "@/lib/checkpoints/data";
import { recordingRange } from "@/lib/placement/recording-range";
import { rateLimit } from "@/lib/rate-limit";
import { MAX_UPLOAD, readStored, removeStored, saveFile } from "@/lib/storage";

type Route = { params: Promise<{ id: string; item: string }> };
type CheckpointData = { results: unknown; answers: unknown };
const idPattern = /^[\w-]{1,100}$/;
const itemPattern = /^\d+:\d+:0$/;
const filePattern = /^[\w-]{24}\.(webm|ogg|mp4|wav)$/;
const mime = { webm: "audio/webm", ogg: "audio/ogg", mp4: "audio/mp4", wav: "audio/wav" } as const;
const directory = (id: string) => `private/checkpoint-recordings/${id}`;
const failure = (status: number) => NextResponse.json({ ok: false }, { status });
const selection = { status: true, results: true, answers: true } as const;

function isRecordingItem(checkpoint: CheckpointData, item: string, current: boolean) {
  const data = snapshot(checkpoint.results);
  if (!data) return false;
  const cards = checkpointCards(data.definition);
  const card = current ? cards[progress(checkpoint.answers).cursor] : cards.find(card => card.items.some(answer => answer.id === item));
  return card?.type === "record" && card.items[0]?.id === item;
}

function formatMatches(buf: Buffer, type: string) {
  if (type === mime.webm) return buf.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (type === mime.ogg) return buf.subarray(0, 4).toString() === "OggS";
  if (type === mime.mp4) return buf.subarray(4, 8).toString() === "ftyp";
  return buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WAVE";
}

async function update(req: NextRequest, { params }: Route, remove: boolean) {
  const user = await getSessionUser();
  if (!user || user.role !== "STUDENT") return failure(403);
  const { id, item } = await params;
  if (!idPattern.test(id) || !itemPattern.test(item)) return failure(404);
  const where = { id, kind: checkpointKind, status: { in: Object.values(checkpointStatus) }, student: { userId: user.id } };
  const initial = await db.checkpoint.findFirst({ where, select: selection });
  if (!initial) return failure(404);
  const revisionId = req.nextUrl.searchParams.get("revision");
  const improve = req.nextUrl.searchParams.get("improve");
  const mode = req.nextUrl.searchParams.get("mode") ?? "best";
  if (mode !== "best" && mode !== "latest") return failure(400);
  if (improve !== null && (remove || revisionId !== null)) return failure(400);
  function editable(row: CheckpointData & {status: string}) {
    if (frozenCheckpoint(snapshot(row.results))) return false;
    if (improve !== null) return Boolean(improvementTarget(row, item, improve, true));
    if (!revisionId) return row.status === checkpointStatus.assigned && isRecordingItem(row, item, true);
    const data = snapshot(row.results);
    const revision = data && activeRevision(data, item);
    return (row.status === checkpointStatus.done || row.status === checkpointStatus.review) &&
      revision?.phase === "open" && revision.id === revisionId && isRecordingItem(row, item, false) &&
      (revision.recording ?? "") === req.nextUrl.searchParams.get("v");
  }
  if (!editable(initial)) return failure(409);
  if (!(await rateLimit(`checkpoint-recording:${user.id}`, 30))) return failure(429);

  let recording: string | undefined;
  if (!remove) {
    if (Number(req.headers.get("content-length")) > MAX_UPLOAD) return failure(413);
    const upload = (await req.formData().catch(() => null))?.get("file");
    if (!(upload instanceof File) || !upload.size) return failure(400);
    if (upload.size > MAX_UPLOAD) return failure(413);
    const type = upload.type.split(";")[0].trim().toLowerCase();
    if (!(Object.values(mime) as string[]).includes(type)) return failure(415);
    const buffer = Buffer.from(await upload.arrayBuffer());
    if (!formatMatches(buffer, type)) return failure(415);
    recording = (await saveFile(buffer, type, directory(id))).split("/").at(-1)!;
  }

  let teacherId: string | undefined;
  let previous: string | undefined;
  let saved: boolean | undefined;
  try {
    saved = await db.$transaction(async tx => {
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT c.id FROM "Checkpoint" c JOIN "Student" s ON s.id = c."studentId"
        WHERE c.id = ${id} AND c.kind = ${checkpointKind} AND s."userId" = ${user.id} FOR UPDATE OF c`;
      if (!locked) return false;
      const checkpoint = await tx.checkpoint.findUniqueOrThrow({ where: { id }, select: selection });
      if (improve !== null) {
        const target = improvementTarget(checkpoint, item, improve, true);
        if (!target || !recording) return false;
        const data = submitImprovement(target, { value: "", recording, unknown: false }, mode);
        await tx.checkpoint.update({ where: { id }, data: { results: JSON.parse(JSON.stringify(data)) } });
        teacherId = await syncRevisionNotice(tx, id);
        return true;
      }
      if (!editable(checkpoint)) return false;
      if (revisionId) {
        const data = snapshot(checkpoint.results)!;
        const revision = activeRevision(data, item)!;
        previous = revision.recording;
        revision.recording = recording;
        await tx.checkpoint.update({ where: { id }, data: { results: JSON.parse(JSON.stringify(data)) } });
        return true;
      }
      const state = progress(checkpoint.answers);
      previous = state.answers[item]?.recording;
      if (recording) state.answers[item] = { value: "", unknown: false, recording };
      else delete state.answers[item];
      await tx.checkpoint.update({ where: { id }, data: { answers: JSON.parse(JSON.stringify(state)) } });
      return true;
    });
  } finally {
    // A connection failure can leave commit status unknown. Never remove a potentially submitted answer.
    const obsolete = saved ? previous : saved === false ? recording : undefined;
    if (obsolete && filePattern.test(obsolete)) await removeStored(`${directory(id)}/${obsolete}`).catch(() => undefined);
  }
  if (saved && improve !== null) refreshRevision(id, teacherId);
  return saved ? NextResponse.json({ ok: true, recording: recording ?? null }) : failure(409);
}

export function POST(req: NextRequest, route: Route) { return update(req, route, false); }
export function DELETE(req: NextRequest, route: Route) { return update(req, route, true); }

export async function GET(req: NextRequest, { params }: Route) {
  const user = await getSessionUser();
  if (!user) return failure(401);
  const { id, item } = await params;
  if (!idPattern.test(id) || !itemPattern.test(item)) return failure(404);
  const teacher = user.role === "TEACHER";
  const checkpoint = await db.checkpoint.findFirst({
    where: { id, kind: checkpointKind, ...(teacher ? {
      student: { teacherId: user.id }, status: { in: [checkpointStatus.review, checkpointStatus.done] },
    } : { student: { userId: user.id }, status: { in: Object.values(checkpointStatus) } }) },
    select: selection,
  });
  if (!checkpoint) return failure(404);
  const version = req.nextUrl.searchParams.get("v");
  const history = snapshot(checkpoint.results)?.revisions?.[item] ?? [];
  const allowed = history.flatMap(r => [r.answer?.recording, r.submission?.recording, teacher ? undefined : r.recording]);
  const value = version && allowed.includes(version) ? version : progress(checkpoint.answers).answers[item]?.recording;
  const match = value && filePattern.exec(value);
  if (!match || (version !== null && version !== value)) return failure(404);
  const stored = await readStored(`${directory(id)}/${value}`);
  if (!stored) return failure(404);
  const headers = {
    "Content-Type": mime[match[1] as keyof typeof mime],
    "Cache-Control": "private, no-store",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  };
  const range = recordingRange(req.headers.get("range"), stored.size);
  if (range === false) return new NextResponse(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${stored.size}` } });
  if (!range) return new NextResponse(new Uint8Array(stored.buf), {
    headers: { ...headers, "Content-Length": String(stored.size) },
  });
  const { start, end } = range;
  return new NextResponse(new Uint8Array(stored.buf.subarray(start, end + 1)), {
    status: 206, headers: { ...headers, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${stored.size}` },
  });
}
