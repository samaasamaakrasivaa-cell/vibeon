import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { readRoadmap } from "@/lib/integrations/roadmap";
import { addDaysIso } from "@/lib/time";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const date = z.string().refine(s => /^[1-9]\d{3}-\d{2}-\d{2}$/.test(s) && addDaysIso(s, 0) === s);
const grantSchema = z.object({
  teacherId: z.string().trim().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  scopes: z.tuple([z.literal("schedule:read"), z.literal("aggregates:read")]),
  expiresAt: z.string().datetime(),
  coverageFrom: date,
  coverageToExclusive: date,
}).strict();

function authorize(request: Request, now: Date) {
  const token = /^Bearer (rm1_[A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  const config = process.env.ROADMAP_READ_GRANT;
  if (!token || !config) return null;
  try {
    const grant = grantSchema.parse(JSON.parse(config));
    if (Date.parse(grant.expiresAt) <= now.getTime() || grant.coverageFrom >= grant.coverageToExclusive) return null;
    const digest = createHash("sha256").update(token).digest();
    return timingSafeEqual(digest, Buffer.from(grant.sha256, "hex")) ? grant : null;
  } catch {
    return null;
  }
}

function reply(status: number, data: unknown = null) {
  return Response.json(data, { status, headers: {
    "Cache-Control": "private, no-store", Vary: "Authorization", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  } });
}

export async function GET(request: Request) {
  const now = new Date();
  const grant = authorize(request, now);
  if (!grant) return reply(401);
  const params = new URL(request.url).searchParams;
  const from = date.safeParse(params.get("from")).data;
  const toExclusive = date.safeParse(params.get("toExclusive")).data;
  if (params.size !== 2 || !from || !toExclusive || from >= toExclusive || toExclusive > addDaysIso(from, 31)) {
    return reply(400);
  }
  if (from < grant.coverageFrom || toExclusive > grant.coverageToExclusive) return reply(403);
  try {
    const data = await readRoadmap(grant.teacherId, from, toExclusive, now);
    return data ? reply(200, data) : reply(403);
  } catch {
    return reply(503);
  }
}
