import { getSessionUser } from "@/lib/auth/session";
import { rateLimit } from "@/lib/rate-limit";
import { resolveInvitation } from "@/lib/live/delivery";

export async function POST(req: Request) {
  const user = await getSessionUser();
  if (user?.role !== "STUDENT") return new Response(null, { status: 403 });
  if (!(await rateLimit("invite:" + user.id, 120, 60))) return new Response(null, { status: 429 });
  if (req.headers.get("content-type") !== "application/json") return new Response(null, { status: 400 });
  const body = await req.json().catch(() => null);
  if (typeof body?.id !== "string" || !["delivered", "waiting", "applied"].includes(body.stage))
    return new Response(null, { status: 400 });
  const invitation = await resolveInvitation(user, body.id, body.stage, body.from);
  return Response.json({ invitation }, { headers: { "Cache-Control": "private, no-store" } });
}
