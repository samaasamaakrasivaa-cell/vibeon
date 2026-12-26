import { lessonTranslateEnabled } from "@/lib/ai/gateway";
import { classTranslate } from "@/lib/ai/class-translate";
import { NextResponse, type NextRequest } from "next/server";
import { lookupLessonPhrase } from "@/lib/ai/context-dictionary";
import { getSessionUser } from "@/lib/auth/session";
import { classAccess } from "@/lib/live/access";
import { lessonDictionaryContext } from "@/lib/live/context-dictionary";

const errorStatus = { timeout: 504, input: 400, limit: 429, unavailable: 503 };

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "auth" }, { status: 401 });
  const { id } = await params;
  const access = await classAccess(id, user);
  const teacherId = access?.lesson.teacherId;
  if (!access || !teacherId) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (lessonTranslateEnabled()) {
    const result = await classTranslate(access, user.id, await req.json().catch(() => null), true);
    return NextResponse.json(result, { status: "error" in result ? errorStatus[result.error] : 200,
      headers: { "Cache-Control": "private, no-store" } });
  }
  const input = await lessonDictionaryContext(access, await req.json().catch(() => null));
  if (!input) return NextResponse.json({ error: "input" }, { status: 400 });

  const names = [user.name, user.lastName, ...access.slot.flatMap(({ student }) => [student?.name, student?.lastName])];
  const result = await lookupLessonPhrase(input, { userId: user.id, teacherId, names });
  return NextResponse.json(result, { status: "error" in result ? errorStatus[result.error] : 200 });
}
