import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { writePrivateNote } from "@/lib/teacher/private-note-server";

export const dynamic = "force-dynamic";
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const site = request.headers.get("sec-fetch-site");
  if ((site && site !== "same-origin" && site !== "none") || !request.headers.get("content-type")?.startsWith("application/json"))
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body.expected !== "string") return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const result = await writePrivateNote(user.id, (await params).id, body.key, body.text, body.expected);
  const { status, ...payload } = result;
  return NextResponse.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}
