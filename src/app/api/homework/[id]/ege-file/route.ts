import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { EGE_FILE_PAGE_LIMIT, EgeFileError, inspectEgeFile } from "@/lib/ege-file-server";
import { speaking4Scope } from "@/lib/ege-speaking-4-server";
import { loadWritingHomework, writingEgeConditionScope } from "@/lib/homework-writing-server";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };
const reply = (status: number, reason: string) => NextResponse.json({ ok: false, reason }, { status, headers });

export async function POST(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return reply(403, "teacher");
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const taskId = query.get("task");
  const batchId = query.get("batch") ?? undefined;
  const exam = query.get("exam");
  const action = query.get("action");
  if (!taskId || taskId.length > 100 || (batchId !== undefined && (!batchId || batchId.length > 100)) ||
      (exam !== "writing" && exam !== "speaking") || (action !== "preview" && action !== "read")) {
    return reply(422, "selection");
  }
  const rawPage = query.get("page") ?? "";
  const page = Number(rawPage);
  if (action === "read" && (!/^[1-9]\d*$/u.test(rawPage) || !Number.isSafeInteger(page) || page > EGE_FILE_PAGE_LIMIT)) {
    return reply(422, "page");
  }
  if (!await rateLimit(`ege-file:${action}:${user.id}`, action === "preview" ? 8 : 18)) return reply(429, "rateLimit");

  const selection = { taskId, batchId };
  const valid = async () => {
    if (exam === "speaking") return !!await speaking4Scope(db, id, user.id, selection);
    const homework = await loadWritingHomework(db, id, user, selection);
    return !!(homework && await writingEgeConditionScope(db, homework, taskId));
  };
  if (!await valid()) return reply(404, "assignment");
  try {
    const result = await inspectEgeFile(request, action === "preview" ? { action } : { action, exam, page });
    if (!await valid()) return reply(404, "assignment");
    return NextResponse.json(result, { headers });
  } catch (error) {
    if (error instanceof EgeFileError) return reply(error.status, error.reason);
    throw error;
  }
}
