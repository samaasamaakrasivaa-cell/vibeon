import { getSessionUser } from "@/lib/auth/session";
import { classAccess, type LiveState } from "@/lib/live/access";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  const user = await getSessionUser();
  if (!user) return new Response(null, { status: 401, headers });
  const { id } = await params;
  const access = await classAccess(id, user);
  if (!access) return new Response(null, { status: 403, headers });
  const live = access.host.live as LiveState | null;
  return Response.json({ templateId: access.host.templateId, pinnedAt: live?.templatePinnedAt ?? 0 }, { headers });
}
