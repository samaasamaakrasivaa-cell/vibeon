import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { env } from "../env";
import { supportPrefix } from "../teacher/homework-support-rules";
import { allowedAt, deliveryRoutes } from "./routes";
import { settingsOf } from "./settings";

export const AWARD_PENDING = "award_pending";
export const awardKey = "ordinary-award:";
export const awardLink = "/student/progress?tab=awards";

export function awardTitle(award: { kind: string; name: string }, en: boolean) {
  const title = award.kind === "title";
  if (en) return (title ? "New title from your teacher: " : "Encouragement from your teacher: ") + award.name;
  return (title ? "Новый титул от преподавателя: " : "Поощрение от преподавателя: ") + "«" + award.name + "»";
}

type Request = { awardId: string; telegramRequested: boolean };
type Result = { inApp: boolean; telegramQueued: boolean };

// Caller supplies only the committed award (or its transaction), never an address.
// First issuance fixes the decision. Replaying a cabinet-only award cannot opt it in.
export async function notifyAward(request: Request, tx?: Prisma.TransactionClient): Promise<Result> {
  if (!tx) return db.$transaction(client => notifyAward(request, client));
  const { awardId, telegramRequested } = request;
  const none = { inApp:false, telegramQueued:false };
  if (!awardId || awardId.startsWith(supportPrefix)) return none;
  const award = await tx.award.findUnique({ where:{id:awardId}, select:{
    kind:true, name:true, teacherId:true, student:{ select:{
      status:true, teacherId:true, user:{select:{
        id:true, role:true, lang:true, telegramChatId:true, email:true, timezone:true, notify:true,
      }},
    }},
  }});
  const user = award?.student.user;
  if (!award || !user || user.role !== "STUDENT" || award.student.teacherId !== award.teacherId ||
    award.student.status !== "ACTIVE") return none;
  const key = awardKey + awardId;
  const id = randomUUID();
  const title = awardTitle(award, user.lang === "EN");
  const created = await tx.notification.createMany({ skipDuplicates:true, data:[{
    id, userId:user.id, kind:"award", dedupe:key, title, link:awardLink,
  }]});
  if (!created.count) {
    const original = await tx.notification.findUnique({where:{dedupe:key},select:{
      userId:true, deliveries:{where:{channel:"telegram",status:{in:[AWARD_PENDING,"notice_sending","sent"]}},select:{id:true}},
    }});
    return original?.userId === user.id ? {inApp:true, telegramQueued:original.deliveries.length > 0} : none;
  }
  const internal = {inApp:true, telegramQueued:false};
  if (telegramRequested !== true) return internal;
  await tx.$executeRaw`SAVEPOINT award_route`;
  try {
    const now = new Date();
    const route = deliveryRoutes(user, "award", now).find(row => row.channel === "telegram");
    const at = route && allowedAt(now, user.timezone, settingsOf(user.role,user.notify).quiet, true);
    if (route && at) {
      await tx.delivery.create({ data:{ ...route, status:AWARD_PENDING, notBefore:at,
        userId:user.id, notificationId:id, text:title, link:env.appUrl + awardLink } });
      internal.telegramQueued = true;
    }
  } catch {
    // A queue failure may abort the PostgreSQL transaction until rollback to the savepoint.
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT award_route`;
    console.error("[notify] award_route_failed");
  }
  await tx.$executeRaw`RELEASE SAVEPOINT award_route`;
  return internal;
}
