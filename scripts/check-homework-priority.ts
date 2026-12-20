import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkFor } from "../src/lib/homework";
import { homeworkAttempt } from "../src/lib/homework-attempt";
import { changePriorities } from "../src/lib/homework-priority-server";
import { changes, lockedFormat } from "../src/lib/homework-priority";
import { describeHomework, homeworkUrl } from "../src/lib/homework-progress";
import { autoTarget, currentDue, dueNotices, sameAttempt } from "../src/lib/homework-notices";
import { sendHomeworkReminder } from "../src/lib/homework-reminder";
import { studyReminders } from "../src/lib/study/remind";
import { deadlines } from "../src/lib/homework-stats";

async function main(){
  assert.ok(["localhost","127.0.0.1"].includes(new URL(process.env.DATABASE_URL!).hostname));
  assert.equal(process.env.BILLING_SCHEDULER,"off");
  assert.ok(!process.env.SMTP_HOST && !process.env.TELEGRAM_BOT_TOKEN);
  assert.equal(await db.user.count(),0,"Use a fresh, isolated database for scheduler tests");
  const tag=randomUUID(), now=new Date();
  const person=(name:string,role:"TEACHER"|"STUDENT")=>db.user.create({data:{name,email:tag+name+"@example.invalid",role}});
  const teacher=await person("Teacher","TEACHER"), a=await person("First","STUDENT"), b=await person("Second","STUDENT");
  const other=await person("Other","TEACHER");
  try{
    const teacherId=teacher.id;
    await db.teacherProfile.create({data:{userId:teacherId}});
    const course=await db.course.create({data:{teacherId,title:"Synthetic"}});
    const unit=await db.unit.create({data:{courseId:course.id,title:"Unit"}});
    const template=await db.lessonTemplate.create({data:{unitId:unit.id,title:"Exam is only a title"}});
    const group=await db.group.create({data:{teacherId,title:"Group"}});
    const tasks=await Promise.all(["translate","gap","essay","record"].map((type,order)=>db.task.create({data:{
      templateId:template.id,type,title:type,section:"homework",order,
      content:[Array.from({length:20},(_,i)=>"Q"+i+" → A"+i).join("\n"),"It [is]","Write","Say"][order]}})));
    const ids=tasks.map(t=>t.id);
    const issue=async(userId:string)=>{
      const s=await db.student.create({data:{teacherId,userId,name:"Pupil",status:"ACTIVE"}});
      return db.lessonInstance.create({data:{teacherId,studentId:s.id,templateId:template.id,groupId:group.id,slotId:tag,
        startsAt:new Date(+now-86400000),status:"DONE",homework:{create:{manual:true,taskIds:ids,dueAt:new Date(+now-1000)}}}});
    };
    const x=await issue(a.id),y=await issue(b.id);
    const get=async(id=x.id)=>(await homeworkFor({teacherId},[id]))[0];
    const pick=(i:number,version=0)=>({id:ids[i],batch:"legacy",generation:0,version});
    const val=Object.fromEntries(ids.map((_,i)=>[i,"A"+i]));
    for(let i=4;i<20;i++) val[i]="A"+i;
    const data={studentId:x.studentId!,lessonInstanceId:x.id};
    const ans=await db.answer.create({data:{...data,taskId:ids[0],status:"NEEDS_REVIEW",payload:{val}}});
    const before=await get();
    assert.equal(before.readyToCheck,1);
    val[6]=" ";
    await db.answer.update({where:{id:ans.id},data:{payload:{val}}});
    assert.deepEqual((await get()).actions[0].missing,[7]);
    await db.answer.update({where:{id:ans.id},data:{payload:{val,checked:true}}});
    const checked=await get();
    assert.deepEqual([checked.skipped,checked.essential.done,checked.needs],[1,1,0]);
    assert.equal((await db.answer.findUniqueOrThrow({where:{id:ans.id}})).payload &&
      (checked.lesson.answers[0].payload as {val:string[]}).val[6]," ");
    const mixed={...tasks[0],content:"A → X\nB"};
    assert.equal(describeHomework(mixed,{val:{0:"X"},checked:true}).phase,"incomplete");
    await db.answer.create({data:{...data,taskId:ids[1],status:"AUTO_CHECKED",payload:{checked:true,val:{"0:1":"is"}}}});
    await sendHomeworkReminder(x.id,teacher,ids[2]);
    assert.equal(await changePriorities(x.id,other,[pick(2)],"extra"),false);
    assert.equal(await changePriorities(x.id,a,[pick(2)],"extra"),false);
    assert.equal(await changePriorities(x.id,teacher,[pick(2),{...pick(3),generation:1}],"extra"),false);
    assert.equal((await get()).essential.total,4);
    assert.equal(await changePriorities(x.id,teacher,[pick(2)],"recommended"),true);
    assert.equal(await changePriorities(x.id,teacher,[pick(2)],"recommended"),true);
    assert.equal(await changePriorities(x.id,teacher,[pick(2)],"extra"),false);
    assert.equal(await changePriorities(x.id,teacher,[pick(3)],"extra"),true);
    const result=await get(), second=await get(y.id);
    assert.deepEqual([result.essential.done,result.essential.total,result.optional.done,result.optional.total,result.essentialReady,result.remainingAll],[2,2,0,2,true,2]);
    assert.equal(second.essential.remaining,4);
    assert.equal(result.actions[0].priority,"recommended");
    assert.equal(autoTarget([result],[],now),undefined);
    assert.equal(autoTarget([second],[],now)?.row.lesson.id,y.id);
    assert.equal((await sendHomeworkReminder(x.id,teacher,ids[2])).status,409);
    assert.equal(await db.notification.count({where:{userId:a.id,kind:"homework_reminder"}}),0);
    const next=await db.lessonInstance.create({data:{teacherId,studentId:x.studentId,startsAt:new Date(+now+3600000)}});
    assert.equal(await currentDue(a.id,homeworkUrl(x.id,result.actions[0]),"hw:"+x.studentId+":"+next.id,now),undefined);
    await db.answer.create({data:{...data,taskId:ids[3],status:"DRAFT",payload:{hwDraft:true,recording:"test.webm"}}});
    assert.ok(await homeworkAttempt(x.id,a,{type:"hwSubmit",generation:0,taskId:ids[3],value:"test.webm"}));
    assert.equal((await get()).needs,1);
    assert.ok(await changePriorities(x.id,teacher,[pick(0),pick(1)],"extra"));
    const opt=await get();
    assert.equal(opt.essentialReady,false);assert.equal(opt.essential.total,0);
    assert.ok(await changePriorities(x.id,teacher,[pick(2,1)],"essential"));
    const promoted=await get();
    assert.equal(promoted.essential.remaining,1);
    assert.equal(promoted.actions[0].priorityDue,null);
    // Changing priority archives a notice, but must not reset the 24 h limit.
    const notices = (kind:string) => db.notification.count({where:{userId:a.id,kind}});
    const dueLink = homeworkUrl(x.id,promoted.actions[0]);
    const dueKey = "hw:"+x.studentId+":"+next.id;
    assert.equal(await notices("hw_retired"),1);
    assert.deepEqual(await sendHomeworkReminder(x.id,teacher,ids[2]),{status:200,alreadySent:true});
    assert.deepEqual(await sendHomeworkReminder(x.id,teacher,undefined,"legacy"),{status:200,alreadySent:true});
    assert.equal(await notices("homework_reminder"),0);
    await dueNotices(new Date());
    assert.equal(await notices("hw_due"),0);
    assert.equal(await currentDue(a.id,dueLink,dueKey,new Date()),undefined);
    // An expired manual notice no longer suppresses a due reminder.
    await db.notification.updateMany({where:{userId:a.id,kind:"hw_retired"},data:{createdAt:new Date(+now-25*3600e3)}});
    assert.ok(await currentDue(a.id,dueLink,dueKey,new Date()));
    // A general slot has no target version. Prefer it even if the scheduler
    // checks automatic notices first, across midnight in the learner's zone.
    const slotNow = new Date("2031-02-01T20:50:00Z");
    const start = new Date(+slotNow + 3600000);
    await db.user.update({where:{id:a.id},data:{lang:"EN",timezone:"Europe/Moscow"}});
    await db.lessonInstance.update({where:{id:next.id},data:{startsAt:start}});
    await db.lessonInstance.update({where:{id:x.id},data:{startsAt:new Date(+slotNow-86400000)}});
    const slot = await db.studySlot.create({data:{studentId:x.studentId!,kind:"homework",repeat:false,
      date:"2031-02-02",from:"2031-02-02",startMin:5,durMin:15,remind:true}});
    assert.equal(await currentDue(a.id,dueLink,dueKey,slotNow),undefined);
    await dueNotices(slotNow);
    assert.equal(await notices("hw_due"),0);
    await Promise.all([studyReminders(slotNow),studyReminders(slotNow)]);
    const personal = await db.notification.findUniqueOrThrow({where:{dedupe:"study:"+slot.id+":2031-02-02"}});
    assert.equal(personal.title,"Homework at 00:05 · 15 min");
    assert.equal(personal.link,dueLink);
    await db.notification.update({where:{id:personal.id},data:{createdAt:slotNow}});
    assert.equal(await currentDue(a.id,dueLink,dueKey,new Date(+slotNow+16*60000)),undefined);
    await db.notification.delete({where:{id:personal.id}});
    await db.studyLog.create({data:{slotId:slot.id,studentId:x.studentId!,status:"removed",day:"2031-02-02"}});
    assert.ok(await currentDue(a.id,dueLink,dueKey,slotNow));
    await db.lessonInstance.update({where:{id:next.id},data:{startsAt:next.startsAt}});
    await db.lessonInstance.update({where:{id:x.id},data:{startsAt:x.startsAt}});
    await dueNotices(new Date());
    assert.equal(await notices("hw_due"),1);
    // A new upcoming lesson cannot bypass the daily cap after retirement.
    assert.ok(await changePriorities(x.id,teacher,[pick(2,2)],"recommended"));
    assert.equal(await notices("hw_retired"),2);
    assert.ok(await changePriorities(x.id,teacher,[pick(2,3)],"essential"));
    const sooner=await db.lessonInstance.create({data:{teacherId,studentId:x.studentId,startsAt:new Date(+now+1800000)}});
    await dueNotices(new Date());
    assert.equal(await notices("hw_due"),0);
    const soonerKey = "hw:"+x.studentId+":"+sooner.id;
    assert.ok(await currentDue(a.id,dueLink,soonerKey,new Date()));
    assert.deepEqual(await sendHomeworkReminder(x.id,teacher,ids[2]),{status:200,alreadySent:false});
    assert.equal(await notices("homework_reminder"),1);
    assert.equal(await currentDue(a.id,dueLink,soonerKey,new Date()),undefined);
    assert.equal(deadlines([{issued:+now-5000,due:+now-1000,live:promoted.lesson.live,steps:promoted.steps}],+now).total,0);
    assert.equal(changes(promoted.lesson.live)[ids[2]+":0"].length,2);
    await db.homework.update({where:{lessonInstanceId:x.id},data:{removedTaskIds:[ids[0]]}});
    assert.equal(await changePriorities(x.id,teacher,[pick(0,1)],"essential"),false);
    await db.homework.update({where:{lessonInstanceId:x.id},data:{removedTaskIds:[]}});
    const prev=(await get()).steps.find(t=>t.id===ids[0])!;
    assert.equal(prev.priority,"extra");
    await db.lessonInstance.update({where:{id:x.id},data:{templateId:null}});
    assert.equal((await get()).steps.find(t=>t.id===ids[0])?.priority,"extra");
    await db.lessonInstance.update({where:{id:x.id},data:{templateId:template.id}});
    assert.ok(await homeworkAttempt(x.id,teacher,{type:"hwAgain",generation:0,taskId:ids[0],value:{val,checked:true},version:1,priority:"recommended"}));
    const fresh=(await get()).steps.find(t=>t.id===ids[0])!;
    assert.equal(fresh.priority,"recommended");
    assert.equal(sameAttempt(homeworkUrl(x.id,prev),x.id,fresh),false);
    assert.equal(await changePriorities(x.id,teacher,[pick(0,1)],"essential"),false);
    assert.equal(await changePriorities(y.id,teacher,[pick(0)],"typo"),false);
    assert.ok(lockedFormat({checkpointAudio:[]}));assert.ok(lockedFormat({placement:true}));
    await db.course.update({where:{id:course.id},data:{category:"ege_oge"}});
    assert.equal(await changePriorities(y.id,teacher,[pick(0)],"extra"),false);
    await db.course.update({where:{id:course.id},data:{category:null}});
    process.env.HOMEWORK_PRIORITY_READ_ONLY="1";
    assert.equal(await changePriorities(y.id,teacher,[pick(0)],"extra"),false);
    assert.equal((await get()).optional.total,3);
    assert.equal((await get(y.id)).essential.remaining,4);
    console.log("07-01 ... 07-10, protected priorities, separate attempts, optional review and read-only mode passed");
  } finally{
    delete process.env.HOMEWORK_PRIORITY_READ_ONLY;
    await db.user.deleteMany({where:{id:{in:[teacher.id,a.id,b.id,other.id]}}});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.$disconnect());
