import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { checkpointKind,checkpointStatus } from "../src/lib/checkpoints/definition";
import { checkpointRequests, requestCheckpointReminder } from "../src/lib/checkpoints/practice-reminders";
import { db } from "../src/lib/db";
import { homeworkBatchKey } from "../src/lib/class/homework-batches";
import { readPracticeChoices } from "../src/lib/study/session-practice-candidates";
import { practiceRequest } from "../src/lib/study/practice-service";
import { savePracticeFrequency } from "../src/lib/teacher/practice-frequency";
import { readMeeting, transitionMeeting } from "../src/lib/live/meeting-server";
import { savedPracticeStep } from "../src/lib/study/practice-completion";
import { subscribe } from "../src/lib/live/bus";
import { milestonesKey, markActivity } from "../src/lib/homework-milestones";

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.hostname,"127.0.0.1");
  assert.match(url.pathname,/^\/[a-z_]+test$/);
  assert.equal(url.search,"");
  assert.equal(process.env.BILLING_SCHEDULER,"off");
  assert.equal(process.env.TELEGRAM_MOCK,"1");
  const suffix = randomUUID()+"@example.invalid";
  const teacher = await db.user.create({data:{name:"Test",role:"TEACHER",email:"t"+suffix,teacherProfile:{create:{}}}});
  const realNow = Date.now;
  const start = Date.parse("2026-12-21T12:00:00Z");
  let time = start;
  Date.now = () => time;
  try {
    const student = await db.user.create({data:{name:"Test",role:"STUDENT",email:"s"+suffix,notify:{untouched:42}}});
    const learner = await db.student.create({data:{name:"Test",teacherId:teacher.id,userId:student.id,status:"ACTIVE"}});
    const course = await db.course.create({data:{teacherId:teacher.id,title:"Practice"}});
    const unit = await db.unit.create({data:{courseId:course.id,title:"Practice"}});
    const template = await db.lessonTemplate.create({data:{unitId:unit.id,title:"Synthetic"}});
    const ids:string[] = [];
    for (let i=0;i<5;i++) {
      const task = await db.task.create({data:{templateId:template.id,section:"homework",type:"gap",title:"Articles "+i,
        content:"I saw [a] cat.\nLook at [the] dog.\nShe has [an] orange.",options:{checkMode:"instant",unused:"private-test-key"}}});
      ids.push(task.id);
    }
    const issuedAt = new Date(start-86400000).toISOString();
    const owner = {teacherId:teacher.id,studentId:learner.id};
    const old = await db.lessonInstance.create({data:{...owner,templateId:template.id,startsAt:new Date(issuedAt),status:"DONE",
      homework:{create:{taskIds:ids}},live:{[homeworkBatchKey]:[{id:issuedAt,issuedAt,taskIds:ids}]}}});
    for (const taskId of ids) await db.answer.create({data:{studentId:learner.id,lessonInstanceId:old.id,taskId,payload:{val:{"0:1":"private-example"}}}});
    const meeting = await db.lessonInstance.create({data:{...owner,startsAt:new Date(start+420000)}});
    const discover = () => practiceRequest(student.id,{action:"discover",waiting:true});
    const notify = async () => (await db.user.findUniqueOrThrow({where:{id:student.id}})).notify as {
      untouched:number;practiceOffersV1:{history:Record<string,{days:number[]}>;impressions:unknown[]}};
    assert.equal(await savePracticeFrequency(student,learner.id,"often"),false);
    assert.equal(await savePracticeFrequency({...teacher,id:"foreign"},learner.id,"often"),false);
    assert.equal(await savePracticeFrequency(teacher,learner.id,"bad"),false);
    assert.equal(await savePracticeFrequency(teacher,learner.id,"off"),true);
    assert.equal((await discover()).card,undefined);
    assert.equal(await savePracticeFrequency(teacher,learner.id,"often"),true);
    const results = await Promise.all([discover(),discover(),practiceRequest(student.id,{action:"discover",lessonId:meeting.id,waiting:true})]);
    const cards = results.flatMap(r=>r.card?[r.card]:[]);
    assert.equal(cards.length,1);
    const first = cards[0];
    assert.equal(first.copy.minutes,7);
    assert.equal(first.copy.missing,2);
    assert.equal(first.copy.completesHomework,false);
    assert.ok(!JSON.stringify(first).includes("private-"));
    const replace = (token:string) => practiceRequest(student.id,{action:"another",token,waiting:true});
    const second = (await Promise.all([replace(first.token),replace(first.token)])).flatMap(r=>r.card?[r.card]:[]);
    assert.equal(second.length,1);
    const third = (await replace(second[0].token)).card!;
    assert.equal(new Set([first.copy.topic,second[0].copy.topic,third.copy.topic]).size,3);
    assert.equal(third.another,false);
    assert.equal((await replace(third.token)).card,undefined);
    const state = await notify();
    assert.equal(state.untouched,42);
    assert.ok(!JSON.stringify(state).includes("private-"));
    assert.equal(Object.keys(state.practiceOffersV1.history).length,2);
    assert.equal(state.practiceOffersV1.impressions.length,1);
    const open = await practiceRequest(student.id,{action:"open",token:third.token,waiting:true});
    assert.ok(open.url?.includes("item=2"));
    assert.equal(open.back?.id,meeting.id);
    assert.equal((await discover()).card,undefined);
    const notice = () => practiceRequest(student.id,{action:"startNotice",returnId:meeting.id,lessonId:old.id});
    assert.equal((await notice()).back?.notice,false);
    assert.equal((await practiceRequest(student.id,{action:"startNotice",returnId:meeting.id,lessonId:"other"})).back?.notice,false);
    await savePracticeFrequency(teacher,learner.id,"gentle");
    time+=540000;
    // Two minutes late: crossing the scheduled boundary must not interrupt work.
    assert.equal((await notice()).back?.notice,false);
    assert.equal((await notice()).back?.started,false);
    const started = await transitionMeeting(teacher,meeting,readMeeting(meeting),"start");
    assert.equal(started?.startedAt,time);
    const notices = await Promise.all([notice(),notice()]);
    assert.equal(notices.filter(r=>r.back?.notice).length,1);
    assert.equal(notices.filter(r=>r.back?.continuing).length,1);
    assert.equal((await notice()).back?.notice,false);
    const interruptedId = ids.find(id=>open.url?.includes(id))!;
    assert.ok(interruptedId);
    await db.answer.updateMany({where:{lessonInstanceId:old.id,taskId:interruptedId},
      data:{payload:{val:{"0:1":"a","1:1":"the"}}}});
    time+=3180000;
    assert.equal((await practiceRequest(student.id,{action:"discover",lessonId:meeting.id})).card,undefined);
    await transitionMeeting(teacher,meeting,readMeeting(meeting),"end");
    const after = () => practiceRequest(student.id,{action:"discover",lessonId:meeting.id});
    assert.equal((await notice()).back,undefined);
    await savePracticeFrequency(teacher,learner.id,"off");
    assert.equal((await after()).card,undefined);
    await savePracticeFrequency(teacher,learner.id,"gentle");
    const ended = (await Promise.all([after(),after()])).flatMap(r=>r.card?[r.card]:[]);
    assert.equal(ended.length,1);
    assert.equal(ended[0].copy.moment,"resume");
    assert.equal(ended[0].copy.topic,third.copy.topic);
    assert.equal(ended[0].copy.missing,1);
    assert.equal(ended[0].another,false);
    assert.equal((await practiceRequest(student.id,{action:"another",lessonId:meeting.id,token:ended[0].token})).card,undefined);
    const resume=await practiceRequest(student.id,{action:"open",lessonId:meeting.id,token:ended[0].token});
    assert.ok(resume.url?.includes("item=3") && resume.url.includes(interruptedId));
    assert.equal(resume.back,undefined);
    assert.equal((await after()).card,undefined);
    assert.equal((await notify()).practiceOffersV1.impressions.length,1);
    await savePracticeFrequency(teacher,learner.id,"often");
    assert.equal(Object.keys((await notify()).practiceOffersV1.history).length,2);
    time+=3600000;
    const taskId=ids[0];
    const current=await db.lessonInstance.create({data:{...owner,templateId:template.id,startsAt:new Date(start),status:"DONE",
      homework:{create:{taskIds:[taskId]}},live:{[milestonesKey]:markActivity({},[taskId],["started","completed","lastAction"])}}});
    await db.answer.create({data:{lessonInstanceId:current.id,studentId:learner.id,taskId,payload:{val:{"0:1":"a","1:1":"the","2:1":"an"}}}});
    let receipt="";
    const stop=subscribe("practice:"+student.id,(event,data)=>{if(event==="homeworkReady") receipt=(data as {receipt:string}).receipt;});
    savedPracticeStep(student.id,current.id,taskId,"autoSave");
    stop();
    assert.ok(receipt);
    const ready=await practiceRequest(student.id,{action:"discover",lessonId:current.id,receipt});
    assert.equal(ready.card?.copy.moment,"ready");
    assert.equal((await notify()).practiceOffersV1.impressions.length,2);
    const cp = await db.checkpoint.create({data:{studentId:learner.id,kind:checkpointKind,status:checkpointStatus.assigned,
      answers:{cursor:0,answers:{}},results:{topic:"Grammar",definition:{version:1,title:"Test",level:"A2",stages:[{
        title:"Quiz",graded:true,hints:false,tasks:[{type:"gap",title:"Articles",content:"I saw [a] cat."}],
      }]}}}});
    assert.equal(await requestCheckpointReminder(student,cp.id),false);
    assert.equal(await requestCheckpointReminder({...teacher,id:"foreign"},cp.id),false);
    assert.equal(await requestCheckpointReminder(teacher,cp.id),true);
    assert.equal(await requestCheckpointReminder(teacher,cp.id),true);
    const off = await savePracticeFrequency(teacher,learner.id,"daily");
    assert.ok(off);
    assert.equal((await discover()).card,undefined);
    time+=86400000;
    const checkpoint=await discover();
    assert.equal(checkpoint.card?.copy.moment,"checkpoint");
    assert.equal(checkpoint.card?.copy.filled,1);
    assert.equal(checkpoint.card?.another,false);
    assert.ok(!JSON.stringify(checkpoint).includes("I saw"));
    const dest=await practiceRequest(student.id,{action:"open",token:checkpoint.card?.token});
    assert.equal(dest.url,"/student/checkpoints/"+cp.id);
    assert.deepEqual(await db.checkpoint.findFirst({where:{id:cp.id}}),cp);
    time+=86400001;
    assert.equal(await requestCheckpointReminder(teacher,cp.id),true);
    const beforeSubmit=await discover();
    await db.checkpoint.update({where:{id:cp.id},data:{status:checkpointStatus.review}});
    assert.equal((await practiceRequest(student.id,{action:"open",token:beforeSubmit.card!.token})).url,undefined);
    assert.equal(await requestCheckpointReminder(teacher,cp.id),false);
    // A blocked teacher may still hold a session cookie. Check the persisted
    // profile on each write, even if a stale in-memory teacher is passed.
    const day = 86400000;
    time+=8*day;
    await db.checkpoint.update({where:{id:cp.id},data:{status:checkpointStatus.assigned}});
    const early = await db.lessonInstance.create({data:{...owner,startsAt:new Date(time+45*60000)}});
    const unchanged = await notify();
    await db.teacherProfile.update({where:{userId:teacher.id},data:{blockedAt:new Date(time)}});
    assert.equal(await transitionMeeting(teacher,early,readMeeting(early),"start"),null);
    assert.equal(await savePracticeFrequency(teacher,learner.id,"often"),false);
    assert.equal(await requestCheckpointReminder(teacher,cp.id),false);
    assert.deepEqual(await notify(),unchanged);
    assert.deepEqual(await db.lessonInstance.findUnique({where:{id:early.id}}),early);
    await db.teacherProfile.update({where:{userId:teacher.id},data:{blockedAt:null}});
    assert.equal(await requestCheckpointReminder(teacher,cp.id),true);
    const beforeEarly = await discover();
    assert.equal(beforeEarly.card?.copy.moment,"checkpoint");
    const entered = await transitionMeeting(teacher,early,readMeeting(early),"start");
    assert.ok(entered);
    assert.equal((await practiceRequest(student.id,{action:"open",token:beforeEarly.card!.token})).url,undefined);
    // A second tab with an eligible homework receipt or checkpoint must be
    // quiet even when the start is earlier than the 30-minute waiting window.
    await db.user.update({where:{id:student.id},data:{notify:{}}});
    assert.equal(await requestCheckpointReminder(teacher,cp.id),true);
    assert.equal((await discover()).card,undefined);
    await db.lessonInstance.update({where:{id:current.id},data:{live:{[milestonesKey]:markActivity({},[taskId],["started","completed","lastAction"])}}});
    const detach=subscribe("practice:"+student.id,(event,data)=>{if(event==="homeworkReady") receipt=(data as {receipt:string}).receipt;});
    savedPracticeStep(student.id,current.id,taskId,"autoSave");
    detach();
    const completion=()=>practiceRequest(student.id,{action:"discover",lessonId:current.id,receipt});
    assert.equal((await completion()).card,undefined);
    assert.ok(await transitionMeeting(teacher,early,entered,"end"));
    const free=await completion();
    assert.ok(free.card);
    assert.ok(await transitionMeeting(teacher,early,entered,"next"));
    assert.equal((await practiceRequest(student.id,{action:"refresh",lessonId:current.id,receipt,token:free.card.token})).valid,undefined);
    assert.equal((await practiceRequest(student.id,{action:"open",lessonId:current.id,receipt,token:free.card.token})).url,undefined);

    // Reminder requested almost seven days ago, actually shown just now.
    time+=7*day-5000;
    const delayed=await discover();
    assert.equal(delayed.card?.copy.moment,"checkpoint");
    await practiceRequest(student.id,{action:"later",token:delayed.card!.token});
    const whenShown=time;
    time+=18*3600000;
    assert.equal(await requestCheckpointReminder(teacher,cp.id),true);
    assert.equal(checkpointRequests(await notify(),time).find(r=>r.id===cp.id)?.shown,whenShown);
    for(let i=0;i<20;i++) {
      const queued=await db.checkpoint.create({data:{studentId:learner.id,kind:checkpointKind,status:checkpointStatus.assigned}});
      assert.equal(await requestCheckpointReminder(teacher,queued.id),i<19);
    }
    const full=checkpointRequests(await notify(),time);
    assert.equal(full.length,20);
    assert.equal(full.find(r=>r.id===cp.id)?.shown,whenShown);
    time=whenShown+day-1;
    assert.equal(checkpointRequests(await notify(),time).length,20);
    time++;
    assert.equal(checkpointRequests(await notify(),time).length,19);
    assert.equal(await requestCheckpointReminder(teacher,cp.id),true);
    assert.equal(checkpointRequests(await notify(),time).find(r=>r.id===cp.id)?.at,time);
    // A dashboard can claim the single notice before a student uses the
    // shortcut in a different tab. Only join may commit that tab's exact task.
    time+=8*day;
    await db.user.update({where:{id:student.id},data:{notify:{}}});
    const direct = await db.lessonInstance.create({data:{...owner,startsAt:new Date(time-120000)}});
    const [option,other] = await readPracticeChoices(db,{userId:student.id,now:time,earlierThan:new Date(time),
      sourceLessonId:direct.id,limit:4,excludedKeys:new Set()});
    assert.ok(option && other);
    const startDirect=await transitionMeeting(teacher,direct,readMeeting(direct),"start");
    assert.ok(startDirect);
    const home=await practiceRequest(student.id,{action:"startNotice",returnId:direct.id});
    assert.equal(home.back?.notice,true);
    const manual={returnId:direct.id,lessonId:option.target.lessonId,target:option.target,occurrence:home.back?.occurrence};
    const peek=await practiceRequest(student.id,{...manual,action:"return"});
    assert.equal(peek.back?.notice,false);
    assert.ok(!("resume" in (await notify()).practiceOffersV1));
    assert.equal((await practiceRequest(student.id,{...manual,action:"join",occurrence:"wrong"})).back,undefined);
    assert.equal((await practiceRequest(student.id,{...manual,action:"join",target:{...option.target,version:"wrong"}})).back?.continuing,false);
    assert.ok(!("resume" in (await notify()).practiceOffersV1));
    assert.equal((await practiceRequest(student.id,{...manual,action:"join"})).back?.continuing,true);
    const committed=await notify();
    await practiceRequest(student.id,{...manual,action:"return",target:other.target});
    assert.deepEqual(await notify(),committed);
    await transitionMeeting(teacher,direct,startDirect,"end");
    const directEnd=await practiceRequest(student.id,{action:"discover",lessonId:direct.id});
    assert.equal(directEnd.card?.copy.moment,"resume");
    assert.equal(directEnd.card?.copy.topic,option.title);
    const directOpen=await practiceRequest(student.id,{action:"open",lessonId:direct.id,token:directEnd.card!.token});
    assert.ok(directOpen.url?.includes(option.target.taskId!));
    assert.equal(await db.notification.count({where:{userId:student.id}}),0);
  } finally {
    Date.now=realNow;
    await db.lessonInstance.deleteMany({where:{teacherId:teacher.id}});
    await db.course.deleteMany({where:{teacherId:teacher.id}});
    await db.user.deleteMany({where:{email:{endsWith:suffix}}});
  }
}
main().then(()=>console.log("Practice service and frequency checks passed"))
  .catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>db.$disconnect());
