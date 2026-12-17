import { NextResponse } from "next/server";
import { AiError, describeSpeaking4Photos } from "@/lib/ai/gateway";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { speaking4Scope } from "@/lib/ege-speaking-4-server";
import { rateLimit } from "@/lib/rate-limit";
import { preparePhotoDraftImages, readPhotoDraftBody } from "@/lib/speaking4-photo-server";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };
const reply = (status: number, reason: string) => NextResponse.json({ ok: false, reason }, { status, headers });

export async function POST(request: Request, { params }: Context) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return reply(403, "teacher");
  if (!(await rateLimit(`speaking4-photo:${user.id}`, 5))) return reply(429, "rateLimit");
  const input = await readPhotoDraftBody(request);
  if (!input) return reply(422, "invalidRequest");

  const { id } = await params;
  const authorized = () => speaking4Scope(db, id, user.id, { taskId: input.taskId, batchId: input.batchId });
  if (!(await authorized())) return reply(404, "assignment");
  const images = await preparePhotoDraftImages(input.images);
  if (!images) return reply(422, "invalidImage");
  if (!(await authorized())) return reply(404, "assignment");

  try {
    const result = await describeSpeaking4Photos(images, { teacherId: user.id, userId: user.id });
    if (!(await authorized())) return reply(404, "assignment");
    return NextResponse.json(result, { headers });
  } catch (error) {
    if (error instanceof AiError) {
      if (error.code === "limit") return reply(429, "photoLimit");
      if (error.code === "tariff") return reply(403, "tariff");
      if (error.code === "off") return reply(503, "providerUnavailable");
      if (error.code === "fail") return reply(502, "descriptionFailed");
    }
    throw error;
  }
}
