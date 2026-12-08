import { NextResponse } from "next/server";
import { aiCtx } from "@/lib/ai/ctx";
import { tts } from "@/lib/ai/gateway";
import { getSessionUser } from "@/lib/auth/session";
import { checkpointCards, checkpointKind, checkpointStatus } from "@/lib/checkpoints/definition";
import { checkpointStarted, progress, snapshot } from "@/lib/checkpoints/data";
import { db } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; item: string }> }) {
  const user = await getSessionUser();
  if (user?.role !== "STUDENT") return new NextResponse(null, { status: 401 });
  const { id, item } = await params;
  const attempt = await db.checkpoint.findFirst({
    where: { id, kind: checkpointKind, status: checkpointStatus.assigned, student: { userId: user.id } },
    select: { results: true, answers: true },
  });
  const data = snapshot(attempt?.results);
  if (!data || !checkpointStarted(attempt?.answers)) return new NextResponse(null, { status: 404 });
  const card = checkpointCards(data.definition)[progress(attempt?.answers).cursor];
  const index = card?.type === "dictation" ? card.items.findIndex(row => row.id === item) : -1;
  const text = index >= 0 && !card.media?.urls[index] && card.items[index].accepted?.[0];
  if (!text || text.length > 1500) return new NextResponse(null, { status: 404 });
  if (!(await rateLimit(`checkpoint-dictation:${user.id}`, 60))) return new NextResponse(null, { status: 429 });
  const audio = await tts(text, "en-US", await aiCtx(user)).catch(() => null);
  if (!audio) return new NextResponse(null, { status: 503 });
  return new NextResponse(new Uint8Array(audio), { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "private, no-store" } });
}
