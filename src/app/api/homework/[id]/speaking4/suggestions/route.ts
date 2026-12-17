import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { suggestionCommand } from "@/lib/ege-speaking-4";
import { suggestSpeaking4 } from "@/lib/speaking4-suggestions";
import { boundedBody } from "@/lib/homework-condition-body";
import { rateLimit } from "@/lib/rate-limit";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const reply = (status: number, data?: unknown) =>
    NextResponse.json(data ?? { ok: false }, { status, headers: { "Cache-Control": "private, no-store" } });
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return reply(403);
  const parsed = suggestionCommand.safeParse(await boundedBody(request));
  if (!parsed.success) return reply(400);
  if (!await rateLimit("speaking4-suggestions:" + user.id, 8)) return reply(429);
  const result = await suggestSpeaking4((await params).id, user.id, parsed.data);
  return reply(result.status, result.data);
}
