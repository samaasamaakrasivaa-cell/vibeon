import { confirmed, confirmStream } from "@/lib/live/bus";
import { receipt, invitationId } from "@/lib/live/delivery";
import { clientJournal } from "@/lib/live/journal";
import { getSessionUser } from "@/lib/auth/session";
import { classAccess } from "@/lib/live/access";
import { loadMaterialRevision } from "@/lib/class/load-material-revision";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  const user = await getSessionUser();
  if (!user) return new Response(null, { status: 401, headers });
  const { id } = await params;
  const access = await classAccess(id, user);
  if (!access) return new Response(null, { status: 403, headers });
  const preview = access.role === "teacher" && new URL(req.url).searchParams.get("preview") === "student";
  if (!preview) clientJournal(access.host.id, user.id, access.role, req.headers.get("X-Class-Diagnostics"));
  const state = await loadMaterialRevision(access, preview, preview ? null : req.headers.get("X-Class-State"));
  const ch = "class:" + access.host.id;
  if (state && !preview) confirmStream(ch, user.id, req.headers.get("X-Room-Trace"));
  const extra = preview ? {} : { presence: confirmed(ch),
    ...(access.role === "teacher" ? { delivery: receipt(access.host.id) } : { invite: invitationId(user.id) }) };
  return state ? Response.json({...state,...extra}, { headers }) : new Response(null, { status: 409, headers });
}
