import { getSessionUser } from "@/lib/auth/session";
import { subscribe } from "@/lib/live/bus";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (process.env.EGE_WRITING_37 !== "1") return new Response(null, { status: 404 });
  const { id } = await params;
  const user = await getSessionUser();
  if (user?.role !== "STUDENT" || !/^[a-zA-Z0-9_-]{1,100}$/.test(id))
    return new Response(null, { status: 403 });
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(": connected\n\n"));
      const send = (payload: string) => {
        try {
          controller.enqueue(encoder.encode(payload));
        } catch {
          cleanup();
        }
      };
      const unsubscribe = subscribe(`ege37:${id}:${user.id}`, () => send("event: change\ndata: {}\n\n"));
      const ping = setInterval(() => send(": ping\n\n"), 20_000);
      const abort = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          /* disconnected */
        }
      };
      cleanup = () => {
        unsubscribe();
        clearInterval(ping);
        request.signal.removeEventListener("abort", abort);
      };
      if (request.signal.aborted) return abort();
      request.signal.addEventListener("abort", abort, { once: true });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
