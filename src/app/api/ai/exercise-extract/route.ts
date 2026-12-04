import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { rateLimit } from "@/lib/rate-limit";
import { isExerciseImage, readExerciseFile } from "@/lib/ai/exercise-file";
import { EXERCISE_FILE_LIMIT, EXERCISE_PREVIEW_LIMIT } from "@/lib/tasks/exercise-attachment";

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
  const files = form?.getAll("file") ?? [];
  if (oversized || files.reduce((total, file) => total + (file instanceof File ? file.size : 0), 0) > EXERCISE_FILE_LIMIT) {
    return NextResponse.json({ error: "size" }, { status: 413 });
  }
  if (!files.length || files.length > 2 || !files.every((file) => file instanceof File)) {
    return NextResponse.json({ error: "type" }, { status: 415 });
  }
  const page = Number(form?.get("page") ?? 1);
  const count = Number(form?.get("count") ?? 1);
  const deadline = Date.now() + 45_000;
  const texts: string[] = [];
  let ocr = false, uncertain = false;
  for (const file of files) {
    const input = Buffer.from(await file.arrayBuffer());
    if (files.length === 2 && !isExerciseImage(input)) {
      return NextResponse.json({ error: "type" }, { status: 415 });
    }
    const result = await readExerciseFile(input, page, { count, name: file.name, deadline });
    if ("error" in result) {
      const status = result.error === "type" ? 415 : result.error === "exerciseBusy" ? 429 : 422;
      return NextResponse.json(result, { status });
    }
    if (files.length === 1) return NextResponse.json(result);
    texts.push(result.text);
    ocr ||= result.ocr;
    uncertain ||= result.uncertain;
  }
  const text = texts.join("\n\n");
  if (text.length > EXERCISE_PREVIEW_LIMIT) return NextResponse.json({ error: "exercisePreviewSize" }, { status: 422 });
  return NextResponse.json({ text, ocr, uncertain, pagesRead: texts.length });
}
