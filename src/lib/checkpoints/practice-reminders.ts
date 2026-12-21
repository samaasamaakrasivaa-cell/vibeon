import "server-only";
import type { Prisma, User } from "@prisma/client";
import { db } from "../db";
import { practiceMode } from "../study/practice-frequency";
import { publish } from "../live/bus";
import { checkpointKind, checkpointStatus } from "./definition";
import { checkpointStarted, snapshot } from "./data";

type Reminder = {id:string; at:number; shown?:number};
const day = 86400000;
export function checkpointRequests(notify:unknown,now:number) {
  const values = (notify as { checkpointRequestsV1?:Reminder[] })?.checkpointRequestsV1;
  return Array.isArray(values) ? values.filter(v => typeof v?.id === "string" && v.at <= now && now-v.at < 7*day).slice(-20) : [];
}
export async function saveCheckpointRequests(tx:Prisma.TransactionClient,userId:string,requests:Reminder[]) {
  await tx.$executeRaw`UPDATE "User" SET notify=jsonb_set(notify,'{checkpointRequestsV1}',${JSON.stringify(requests)}::jsonb) WHERE id=${userId}`;
}

export async function requestCheckpointReminder(teacher:Pick<User,"role"|"id">,id:string) {
  if (teacher.role !== "TEACHER" || process.env.SESSION_PRACTICE === "off") return false;
  const result = await db.$transaction(async tx => {
    const [row] = await tx.$queryRaw<{userId:string; studentId:string; notify:unknown}[]>`
      SELECT u.id AS "userId", s.id AS "studentId", u.notify FROM "Checkpoint" c
      JOIN "Student" s ON c."studentId" = s.id JOIN "User" u ON s."userId" = u.id
      WHERE s."teacherId"=${teacher.id} AND s.status='ACTIVE' AND u.role='STUDENT'
        AND c.id=${id} AND c.kind=${checkpointKind} AND c.status=${checkpointStatus.assigned}
      FOR UPDATE OF u,c`;
    if (!row || practiceMode(row.notify,teacher.id,row.studentId)==="off") return null;
    const now = Date.now();
    const requests = checkpointRequests(row.notify,now);
    if (requests.some(r=>r.id===id && (!r.shown || now-r.shown<day))) return {duplicate:true};
    const pending = requests.filter(r=>!r.shown && r.id!==id);
    if (pending.length>=20) return null;
    const next = [...requests.filter(r=>r.shown && r.id!==id).slice(-(19-pending.length)),...pending,{id,at:now}];
    await saveCheckpointRequests(tx,row.userId,next.slice(-20));
    return {userId:row.userId};
  });
  if (result?.userId) publish("practice:"+result.userId,"meeting",{});
  return !!result;
}

export async function assignedCheckpoint(tx:Prisma.TransactionClient, studentId:string, id:string) {
  const cp = await tx.checkpoint.findFirst({where:{id,studentId,kind:checkpointKind,status:checkpointStatus.assigned},
    select:{results:true,answers:true}});
  const data = cp && snapshot(cp.results);
  if (!data) return null;
  return {topic:data.topic,started:checkpointStarted(cp.answers)};
}
