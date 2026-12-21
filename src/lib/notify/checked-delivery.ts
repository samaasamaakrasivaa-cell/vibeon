import "server-only";
import { createHash } from "node:crypto";
import type { Delivery, Prisma } from "@prisma/client";
import { db } from "../db";
import { currentDue } from "../homework-notices";
import { env } from "../env";
import { mailNotice } from "../mail";
import { isInternalEmail } from "../auth/cabinet";
import { supportPrefix } from "../teacher/homework-support-rules";
import { AWARD_PENDING, awardKey, awardLink, awardTitle } from "./award";
import { allowedAt, deliveryRoutes } from "./routes";
import { settingsOf } from "./settings";
import { tgSend } from "./telegram";

type Notice = { kind:string; dedupe:string|null; link:string|null; userId:string };
type Row = Delivery & { notification: Notice | null };
type Message = { text:string; link:string; en:boolean };
export const SENDING = "notice_sending";
const minute = 60_000;

// Keep the P1 notification key stable. Bind new delivery IDs to the original
// lesson time so a move of the same lesson ID invalidates a queued reminder.
export function dueId(notificationId:string, channel:string, startsAt:Date, teacherId:string) {
  return "due-" + createHash("sha256").update(JSON.stringify([notificationId,channel,+startsAt,teacherId])).digest("hex");
}

export async function dueLesson(dedupe:string|null|undefined, userId:string) {
  const match = /^hw:([^:]+):([^:]+)$/.exec(dedupe ?? "");
  if (!match) return;
  return db.lessonInstance.findFirst({where:{id:match[2],studentId:match[1],status:"PLANNED",
    student:{userId,status:"ACTIVE"}},select:{id:true,startsAt:true,movedFrom:true,teacherId:true,studentId:true}});
}

async function resolve(d:Row, now:Date) {
  const n = d.notification;
  if (!n || !d.notificationId || n.userId !== d.userId) return;
  const award = d.status === AWARD_PENDING;
  let title: (en: boolean) => string;
  let link: string;
  let scope: Prisma.StudentWhereInput;
  let deadline: Date | undefined;
  let studentId: string;
  let teacherId: string;
  if (award) {
    if (n.kind !== "award" || d.channel !== "telegram" || !n.dedupe?.startsWith(awardKey)) return;
    const id = n.dedupe.slice(awardKey.length);
    if (!id || id.startsWith(supportPrefix)) return;
    const found = await db.award.findUnique({where:{id},select:{name:true,kind:true,until:true,studentId:true,teacherId:true}});
    if (!found) return;
    scope = { awards:{ some:{id,teacherId:found.teacherId} } };
    studentId = found.studentId;
    teacherId = found.teacherId;
    deadline = found.until ?? undefined;
    title = en => awardTitle(found,en);
    link = awardLink;
  } else {
    if (n.kind !== "hw_due" || d.status !== "pending") return;
    const visit = await dueLesson(n.dedupe,d.userId);
    if (!visit?.studentId || !visit.teacherId) return;
    // A legacy delivery cannot prove it was created after a recorded move.
    if (d.id.startsWith("due-")) {
      if (d.id !== dueId(d.notificationId,d.channel,visit.startsAt,visit.teacherId)) return;
    } else if (visit.movedFrom) return;
    studentId = visit.studentId;
    teacherId = visit.teacherId;
    deadline = visit.startsAt;
    const active = await currentDue(d.userId,n.link,n.dedupe,now);
    if (!active) return;
    title = () => active.title;
    link = active.link;
    scope = { AND:[
      {lessons:{some:{id:visit.id, teacherId, status:"PLANNED", startsAt:deadline, movedFrom:visit.movedFrom}}},
      {lessons:{some:{id:link.split("?")[0].split("/")[2], teacherId, status:{in:["PLANNED","DONE"]}}}},
    ] };
  }
  const user = await db.user.findFirst({where:{id:d.userId,role:"STUDENT",studentRecord:{...scope,id:studentId,teacherId,status:"ACTIVE"}},
    select:{role:true,notify:true,lang:true,timezone:true,telegramChatId:true,email:true}});
  if (!user || (d.channel === "email" && isInternalEmail(user.email))) return;
  const route = deliveryRoutes(user,n.kind,now).find(r=>r.channel === d.channel && r.to === d.to);
  if (!route) return;
  const en = user.lang === "EN";
  const quiet = settingsOf(user.role,user.notify).quiet;

  const guard: Prisma.DeliveryWhereInput = { notification:{ is:{
    kind:n.kind, userId:d.userId, dedupe:n.dedupe, link:n.link,
    user:{role:"STUDENT",lang:user.lang,timezone:user.timezone,notify:{equals:user.notify as Prisma.InputJsonValue},
      ...(d.channel === "telegram" ? {telegramChatId:d.to} : {email:d.to}),
      studentRecord:{...scope,id:studentId,status:"ACTIVE",teacherId}},
  }}};
  return { deadline, guard, quiet, timezone:user.timezone, award,
    message:{text:title(en),link:env.appUrl+link,en} };
}

async function send(row:Row, message:Message) {
  if (row.channel === "telegram") {
    await tgSend(row.to,message.text,message.link,message.en ? "Open VibeOn" : "Открыть в VibeOn");
  } else {
    await mailNotice(row.to,message.text,message.link,env.appUrl+"/student/profile#notify",message.en ? "en" : "ru");
  }
}

export async function deliverChecked(row:Row, clock:()=>Date, dispatch = send, read = resolve) {
  const pending = { id:row.id, notificationId:row.notificationId, userId:row.userId,
    attempts:row.attempts, status:row.status, notBefore:row.notBefore, channel:row.channel, to:row.to };
  const cancel = (reason:string) => db.delivery.updateMany({where:pending,data:{status:"cancelled",error:reason}});
  const now = clock();
  if (row.notBefore > now || row.attempts >= 5) return;
  let active;
  try {
    active = await read(row, now);
  } catch {
    // Nothing reached the provider. Never replace a concurrent cancellation.
    await db.delivery.updateMany({where:pending,data:{error:"read_failed",attempts:{increment:1},
      status:row.attempts >= 4 ? "failed" : row.status,notBefore:new Date(+clock()+minute)}});
    return;
  }
  if (!active) return cancel("unavailable");
  const ready = clock();
  const when = allowedAt(ready, active.timezone, active.quiet, active.award);
  if (!when || (active.deadline && when >= active.deadline)) return cancel("expired");
  const where = {...pending,...active.guard};
  if (when > ready) {
    await db.delivery.updateMany({where,data:{notBefore:when}});
    return;
  }
  const lease = new Date(+ready+5*minute);
  const claimed = await db.delivery.updateMany({where,data:{status:SENDING,attempts:{increment:1},notBefore:lease,
    text:active.message.text,link:active.message.link,error:null}});
  if (!claimed.count) return;
  const claim = {id:row.id,status:SENDING,notBefore:lease,attempts:row.attempts+1};
  const at = clock();
  const permitted = allowedAt(at,active.timezone,active.quiet,active.award);
  if (!permitted || at >= lease || (active.deadline && permitted >= active.deadline) || permitted > at) {
    await db.delivery.updateMany({where:claim,data:{status:"cancelled",error:"window_changed"}});
    return;
  }
  try {
    await dispatch(row,active.message);
  } catch (error) {
    const message = (error as Error)?.message ?? "";
    const code = Number((error as {responseCode?:number})?.responseCode);
    const rejected = row.channel === "telegram"
      ? /^Telegram sendMessage: (Bad Request|Forbidden|Too Many Requests)/i.test(message)
      : code >= 400 && code < 600;
    const blocked = rejected && row.channel === "telegram" && /blocked|chat not found|deactivated/i.test(message);
    const status = !rejected ? "unknown" : blocked || row.attempts >= 4 ? "failed" : row.status;
    await db.delivery.updateMany({where:claim,data:{status,error:rejected?"rejected":"unconfirmed",
      notBefore:new Date(+clock()+(row.attempts+1)**2*minute)}});
    if (blocked) await db.user.updateMany({where:{id:row.userId,telegramChatId:row.to},data:{telegramChatId:null}});
    return;
  }
  // An unavailable database after acceptance leaves SENDING for recovery as unknown.
  await db.delivery.updateMany({where:claim,data:{status:"sent",sentAt:clock()}});
}
