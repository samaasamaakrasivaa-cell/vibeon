import { getSessionUser } from "@/lib/auth/session";
import { subscribe } from "@/lib/live/bus";

// Forward only the private classroom entry point, never a class subscription.
export async function GET(req:Request) {
  const user = await getSessionUser();
  if (user?.role !== "STUDENT" || process.env.SESSION_PRACTICE === "off") return new Response(null,{status:204});
  let stop = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      const push = (value:string) => controller.enqueue(enc.encode(value));
      const remove = subscribe("practice:"+user.id,(event,data) => {
        if (event === "door") {
          push("event: door\ndata: "+JSON.stringify({ id:(data as {id:string}).id })+"\n\n");
          return;
        }
        if (event !== "meeting") return;
        const {readyId,endedId} = data as {readyId?:string;endedId?:string};
        push("data: " + JSON.stringify({readyId,endedId}) + "\n\n");
      });
      const ping = setInterval(()=>{try{push(": ping\n\n");} catch {stop();}},20000);
      stop = () => {clearInterval(ping);remove();};
      const abort = () => {stop();try{controller.close();}catch{}};
      req.signal.addEventListener("abort",abort,{once:true});
      if (req.signal.aborted) abort();
      else push(": connected\n\n");
    },
    cancel(){stop();},
  });
  return new Response(stream,{headers:{"Content-Type":"text/event-stream","Cache-Control":"no-cache, no-transform","X-Accel-Buffering":"no"}});
}
