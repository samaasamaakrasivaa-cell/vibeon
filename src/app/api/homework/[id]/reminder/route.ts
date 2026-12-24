import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { sendHomeworkReminder } from "@/lib/homework-reminder";
import { rateLimit } from "@/lib/rate-limit";

const reminder = z.object({ taskId: z.string().min(1).max(100).optional(), batchId: z.string().min(1).max(80).optional(), all: z.literal(true).optional() })
  .refine((value) => Number(!!value.taskId) + Number(!!value.batchId) + Number(!!value.all) === 1);
const reply = (status: number) => NextResponse.json({ ok: false }, { status });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return reply(401);
  if (user.role !== "TEACHER") return reply(403);
  if (!(await rateLimit(`hw-reminder:${user.id}`, 60, 60))) return reply(429);
  const input = reminder.safeParse(await request.json().catch(() => null));
  if (!input.success) return reply(400);
  const result = await sendHomeworkReminder((await params).id, user, input.data.taskId, input.data.batchId);
  return result.status === 200 ? NextResponse.json({ ok: true, alreadySent: result.alreadySent }) : reply(result.status);
}
