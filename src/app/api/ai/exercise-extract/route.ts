import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { rateLimit } from "@/lib/rate-limit";
import { readExerciseFile } from "@/lib/ai/exercise-file";
import { EXERCISE_FILE_LIMIT } from "@/lib/tasks/exercise-attachment";

const maxBody = EXERCISE_FILE_LIMIT + 64 * 1024;

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user || user.role !== "TEACHER") return NextResponse.json({ error: "auth" }, { status: 401 });
  if (!(await rateLimit("exercise-extract:" + user.id, 12))) return NextResponse.json({ error: "exerciseBusy" }, { status: 429 });
  const contentType = req.headers.get("content-type");
  if (!req.body || !contentType?.startsWith("multipart/form-data;")) {
    return NextResponse.json({ error: "type" }, { status: 415 });
  }
  if (Number(req.headers.get("content-length")) > maxBody) return NextResponse.json({ error: "size" }, { status: 413 });

  let bytes = 0;
  let oversized = false;
  const bounded = req.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBody) {
        oversized = true;
        controller.error(new Error("Exercise upload exceeds limit"));
      } else {
        controller.enqueue(chunk);
      }
    },
  }));
  const form = await new Response(bounded, { headers: { "content-type": contentType } }).formData().catch(() => null);
  const file = form?.get("file");
  if (oversized || (file instanceof File && file.size > EXERCISE_FILE_LIMIT)) {
    return NextResponse.json({ error: "size" }, { status: 413 });
  }
  if (!(file instanceof File)) return NextResponse.json({ error: "type" }, { status: 415 });
  const result = await readExerciseFile(Buffer.from(await file.arrayBuffer()), Number(form?.get("page") ?? 1));
  if ("error" in result) {
    const status = result.error === "type" ? 415 : result.error === "exerciseBusy" ? 429 : 422;
    return NextResponse.json(result, { status });
  }
  return NextResponse.json(result);
}
