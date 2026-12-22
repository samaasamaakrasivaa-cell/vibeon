import { syncHomeworkSeries } from "./homework-evidence";
import "server-only";
import type { Prisma, User } from "@prisma/client";
import { db } from "./db";
import { loadWritingHomework } from "./homework-writing-server";
import { homeworkTaskDone } from "./homework-review";
import { appendPriority, isPriority, lockedFormat, priorityKey, priorityState } from "./homework-priority";
import { readWritingWork } from "./homework-writing";
import { taskHasCriteriaWork } from "./homework-writing-publication";

export const priorityEnabled = () => process.env.HOMEWORK_PRIORITY_READ_ONLY !== "1";

export async function lockedAssignments(tx:Prisma.TransactionClient, ids:string[]) {
  if (!ids.length) return new Set<string>();
  const rows=await tx.task.findMany({where:{id:{in:ids}},select:{id:true,options:true,
    template:{select:{unit:{select:{course:{select:{category:true}}}}}}}});
  return new Set(rows.filter(r=>lockedFormat(r.options,r.template.unit.course.category)).map(t=>t.id));
}
export function examInProgress(live:unknown,id:string) {
  const work=readWritingWork(live);
  return taskHasCriteriaWork(work, id);
}

type Choice = {id:string; generation:number; batch:string; version:number};
export async function changePriorities(lessonId:string,user:User,selection:unknown,value:unknown) {
  if (!priorityEnabled() || user.role!=="TEACHER" || !isPriority(value) ||
      !Array.isArray(selection) || !selection.length || selection.length>300 ||
      selection.some(s=>!s || typeof s.id!=="string" || typeof s.batch!=="string" ||
        !Number.isSafeInteger(s.generation) || !Number.isSafeInteger(s.version)) ||
      new Set(selection.map(s=>s.id)).size!==selection.length) return false;
  return db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${lessonId} AND "teacherId" = ${user.id} FOR UPDATE`;
    const data=await loadWritingHomework(tx,lessonId,user);
    if (!data) return false;
    const {lesson,assigned,batches,work}=data;
    const picked=selection as Choice[];
    if (picked.some(s=>!assigned.some(t=>t.id===s.id))) return false;
    const locked=await lockedAssignments(tx,picked.map(s=>s.id));
    const live={...(lesson.live as Prisma.JsonObject ?? {})};
    const now=Date.now();
    const changed:string[]=[];
    for (const {id,generation,batch,version} of picked) {
      const t=assigned.find(t=>t.id===id)!;
      if (locked.has(id) || examInProgress(live,id) || homeworkTaskDone(t,{})===null ||
          (work.history?.[id]?.length??0)!==generation ||
          !batches.some(b=>b.id===batch && b.taskIds.includes(id))) return false;
      const prev=priorityState(live,id,generation);
      if (prev.priority===value && (prev.version===version || prev.version===version+1)) continue;
      if (prev.version!==version) return false;
      live[priorityKey]=appendPriority(live,id,generation,batch,value,lesson.homework!.dueAt,now);
      changed.push(id);
    }
    if (!changed.length) return true;
    await tx.lessonInstance.update({where:{id:lessonId},data:{live}});
    await syncHomeworkSeries(tx, lessonId);
    const uid=lesson.student?.user?.id;
    if (uid && value!=="essential") {
      const where={userId:uid,kind:{in:["hw_due","homework_reminder"]},link:{startsWith:"/class/"+lessonId+"?"},
        OR:changed.map(id=>({link:{endsWith:"#task-"+id}}))};
      await tx.delivery.updateMany({where:{userId:uid,status:"pending",notification:{is:where}},data:{status:"cancelled"}});
      await tx.notification.updateMany({where,data:{kind:"hw_retired",readAt:new Date(now)}});
    }
    return true;
  });
}
