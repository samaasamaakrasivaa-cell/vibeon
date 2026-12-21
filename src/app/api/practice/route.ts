import { isHomeworkTarget, type HomeworkTarget } from "@/lib/study/homework-target";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { rateLimit } from "@/lib/rate-limit";
import { practiceRequest } from "@/lib/study/practice-service";

const id = z.string().regex(/^[\w-]{1,100}$/).optional();
const request = z.object({
  action:z.enum(["discover","refresh","later","another","open","help","return","startNotice","join"]),
  occurrence:z.string().max(300).optional(),
  target:z.custom<HomeworkTarget>(isHomeworkTarget).optional(),
  lessonId:id, returnId:id, token:id, receipt:id, waiting:z.boolean().optional(),
}).strict();

export async function POST(req: Request) {
  if (!req.headers.get("content-type")?.startsWith("application/json") || req.headers.get("sec-fetch-site") === "cross-site")
    return new Response(null,{status:403});
  const user = await getSessionUser();
  if (user?.role !== "STUDENT") return new Response(null,{status:403});
  if (!await rateLimit("practice:"+user.id,60,60)) return new Response(null,{status:429});
  const body = request.safeParse(await req.json().catch(() => null));
  if (!body.success) return new Response(null,{status:400});
  try {
    return Response.json(await practiceRequest(user.id,body.data),{headers:{"Cache-Control":"no-store"}});
  } catch {
    return new Response(null,{status:503});
  }
}
