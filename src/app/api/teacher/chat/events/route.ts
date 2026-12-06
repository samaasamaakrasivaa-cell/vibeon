import { getSessionUser } from "@/lib/auth/session";
import { teacherChatChannel } from "@/lib/chat/teacher-notices";
import { subscribe } from "@/lib/live/bus";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return new Response(null, { status: 403 });
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(": connected\n\n"));
      const send = (payload: string) => {
        try { controller.enqueue(encoder.encode(payload)); } catch { cleanup(); }
      };
      const unsubscribe = subscribe(teacherChatChannel(user.id), (event, data) => send(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      const ping = setInterval(() => send(": ping\n\n"), 20_000);
      const abort = () => { cleanup(); try { controller.close(); } catch { /* disconnected */ } };
      cleanup = () => {
        unsubscribe();
        clearInterval(ping);
        request.signal.removeEventListener("abort", abort);
      };
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) abort();
    },
    cancel() { cleanup(); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  } });
}
