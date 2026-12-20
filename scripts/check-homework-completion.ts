import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkFor } from "../src/lib/homework";
import { homeworkAttempt } from "../src/lib/homework-attempt";
import { currentDue } from "../src/lib/homework-notices";
import { sendHomeworkReminder } from "../src/lib/homework-reminder";
import { homeworkUrl } from "../src/lib/homework-progress";
import { activity } from "../src/lib/homework-milestones";

async function main() {
  assert.ok(["localhost","127.0.0.1"].includes(new URL(process.env.DATABASE_URL!).hostname));
  const tag=randomUUID();
  const teacher = await db.user.create({data:{name:"Teacher",email:tag+"@example.invalid",role:"TEACHER",teacherProfile:{create:{}}}});
  const user = await db.user.create({data:{name:"Student",email:tag+"-s@example.invalid",role:"STUDENT"}});
  try {
    const student = await db.student.create({data:{userId:user.id,teacherId:teacher.id,name:"Test",status:"ACTIVE"}});
    const course = await db.course.create({data:{title:"Synthetic",teacherId:teacher.id}});
    const unit = await db.unit.create({data:{courseId:course.id,title:"Unit"}});
    const lesson = await db.lessonTemplate.create({data:{title:"Homework",unitId:unit.id}});
    const tasks = await Promise.all(["text","errors","speak","transform","mark"].map((type,order)=> db.task.create({data:{
      order,type,title:type,templateId:lesson.id,section:"homework",content:["Read me","Unmarked","Say hi","A → X\nB → Y","Mark me"][order],
      options: type==="text"?{markable:true}:type==="speak"?{aiTalk:true}:{},
    }})));
    const [text,errors,talk,transform,mark]=tasks;
    const base={teacherId:teacher.id,studentId:student.id,templateId:lesson.id};
    const now=new Date();
    const hw=await db.lessonInstance.create({data:{...base,status:"DONE",startsAt:new Date(+now-86400000),
      homework:{create:{taskIds:tasks.map(t=>t.id),wordTraining:["new"],manual:true}}}});
    const next=await db.lessonInstance.create({data:{...base,status:"PLANNED",startsAt:new Date(+now+3600000)}});
    const get=async()=> (await homeworkFor({teacherId:teacher.id},[hw.id]))[0];
    const answer={studentId:student.id,lessonInstanceId:hw.id};
    const turns=[{role:"user",text:"A full reply."}];
    await db.answer.create({data:{...answer,taskId:talk.id,payload:{talk:turns}}});
    const translation=await db.answer.create({data:{...answer,taskId:transform.id,status:"NEEDS_REVIEW",payload:{val:{0:"X"}}}});
    const r=await get();
    assert.deepEqual([r.total,r.remaining,r.needs,r.words,r.blocked.length],[3,3,0,1,1]);
    assert.equal(r.actions[0].action,"finish");
    for (const id of [text.id,errors.id]) assert.equal((await sendHomeworkReminder(hw.id,teacher,id)).status,409);
    const submit={type:"hwSubmit",generation:0,taskId:talk.id,value:turns} as const;
    assert.equal(await homeworkAttempt(hw.id,user,{...submit,value:[]}),false);
    assert.equal(await homeworkAttempt(hw.id,user,submit),true);
    const first=await get();
    assert.equal(await homeworkAttempt(hw.id,user,submit),true);
    const after=await get();
    assert.equal(after.remaining,2);
    assert.equal(after.needs,0);
    assert.ok(activity(first.lesson.live,talk.id,0).completed);
    assert.equal(activity(after.lesson.live,talk.id,0).completed,activity(first.lesson.live,talk.id,0).completed);
    const dedupe="hw:"+student.id+":"+next.id;
    const url=homeworkUrl(hw.id,after.actions[0]);
    assert.ok(await currentDue(user.id,url,dedupe,now));
    await db.answer.update({where:{id:translation.id},data:{payload:{val:{0:"X"},checked:true}}});
    assert.equal(await currentDue(user.id,url,dedupe,now),undefined);
    const link=homeworkUrl(hw.id,(await get()).actions[0]);
    assert.ok(link.endsWith(mark.id));
    const projected = await get();
    assert.ok(projected.projectedStatusIds.includes(transform.id));
    assert.equal((await db.answer.findUniqueOrThrow({ where: { id: translation.id } })).status, "NEEDS_REVIEW");
    await db.answer.update({ where: { id: translation.id }, data: { status: "AUTO_CHECKED" } });
    assert.ok(!(await get()).projectedStatusIds.includes(transform.id));
    await db.lessonInstance.update({where:{id:next.id},data:{startsAt:new Date(+now+3*86400000)}});
    assert.equal(await currentDue(user.id,link,dedupe,now),undefined);
    console.log("Historical dialogue, malformed exercise, optional text, practice, review and delivery checks passed");
  } finally { await db.user.deleteMany({where:{id:{in:[teacher.id,user.id]}}}); }
}
main().catch(e=>{ console.error(e);process.exitCode=1; }).finally(()=>db.$disconnect());
