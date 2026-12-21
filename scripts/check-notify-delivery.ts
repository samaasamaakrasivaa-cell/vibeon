import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkFor } from "../src/lib/homework";
import { homeworkUrl } from "../src/lib/homework-progress";
import { currentDue } from "../src/lib/homework-notices";
import { outbox } from "../src/lib/mail";
import { deliverPending, notify } from "../src/lib/notify";
import { tgOutbox } from "../src/lib/notify/telegram";

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homeworkTarget } from "../src/lib/study/homework-target";
import { writePlans } from "../src/lib/study/plan-store";
import { queuePlanReminders } from "../src/lib/study/plan-reminders";
import { allowedAt } from "../src/lib/notify/routes";
import { deliverChecked, dueId, SENDING } from "../src/lib/notify/checked-delivery";

const minute = 60000;
const now = new Date("2026-12-21T22:15:00Z");
const hour = 3600000;
const calls = () => outbox.length + tgOutbox.length;
const reset = () => { outbox.length = 0; tgOutbox.length = 0; };

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/delivery_test" && !url.search);
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST && process.env.TELEGRAM_MOCK === "1" && process.env.AI_PROVIDER === "mock");
  if (process.argv[2] === "--worker") {
    console.log = () => {};
    await deliverPending(now);
    process.stdout.write(String(calls()));
    return;
  }
  assert.equal(await db.user.count(), 0);
  const teacher = await db.user.create({ data: { name: "Test", role: "TEACHER", email: randomUUID()+"@example.invalid", teacherProfile: {create:{}} } });
  const email = randomUUID()+"@example.invalid";
  const user = await db.user.create({ data: { name:"Test", email, timezone:"UTC", role:"STUDENT" } });
  const teacherId = teacher.id, userId = user.id;
  const settings = (enabled = true, quiet: number[] | null = null, telegram = true) => ({
    tg:{lessons:telegram,progress:telegram}, email:{lessons:enabled,progress:enabled}, quiet,
  });
  const log = console.log;
  console.log = () => {}; // the local SMTP outbox would otherwise log the full message
  try {
    const student = await db.student.create({data:{teacherId,userId,name:"Test",status:"ACTIVE"}});
    const studentId = student.id;
    const course = await db.course.create({data:{title:"Test",teacherId}});
    const unit = await db.unit.create({data:{title:"Test",courseId:course.id}});
    const template = await db.lessonTemplate.create({data:{title:"Test",unitId:unit.id}});
    const task = await db.task.create({data:{templateId:template.id,type:"transform",section:"homework",title:"Test",content:"A → X\nB → Y"}});
    const base = {studentId,teacherId,templateId:template.id};
    const hw = await db.lessonInstance.create({data:{...base,status:"DONE",startsAt:new Date(+now-86400000),
      homework:{create:{taskIds:[task.id],manual:true}}}});
    const next = await db.lessonInstance.create({data:{...base,status:"PLANNED",startsAt:new Date(+now+hour)}});
    const step = (await homeworkFor({studentId},[hw.id]))[0].actions[0];
    const link = homeworkUrl(hw.id,step);
    const dedupe = "hw:"+studentId+":"+next.id;
    assert.ok(await currentDue(userId,link,dedupe,now));
    const note = await db.notification.create({data:{userId,kind:"hw_due",link,dedupe,title:"Test",createdAt:now}});
    const where = {notificationId:note.id};
    const queue = async (channel="email",at=now) => {
      reset();
      await db.delivery.deleteMany({where});
      await db.user.update({where:{id:userId},data:{email,timezone:"UTC",telegramChatId:"mock",notify:settings(),lang:"RU"}});
      return db.delivery.create({data:{...where,userId,channel,to:channel==="email"?email:"mock",text:"Test",notBefore:at}});
    };
    const read = () => db.delivery.findFirstOrThrow({where});
    const results = [];
    for (const [enabled,quiet,closed] of [[false,null,false],[true,[22,8],false],[true,null,false],[true,null,true]] as const) {
      await queue();
      await db.user.update({where:{id:userId},data:{notify:settings(enabled,quiet ? [...quiet] : null)}});
      if (closed) await db.answer.create({data:{studentId,lessonInstanceId:hw.id,taskId:task.id,payload:{val:{0:"X"},checked:true}}});
      await deliverPending(now);
      results.push([calls(),(await read()).status]);
    }
    log("P01",JSON.stringify(results));
    await db.answer.deleteMany({where:{studentId,lessonInstanceId:hw.id}});
    reset();
    await notify({userId,kind:"award",title:"Test",link:"/student/progress?tab=awards",quiet:[22,9]});
    const legacy = await db.delivery.count({where:{userId,notification:{kind:"award"}}});
    log("P11 unrestricted deliveries",legacy);
    assert.deepEqual(results,[[0,"cancelled"],[0,"cancelled"],[1,"sent"],[0,"cancelled"]]);
    assert.equal(legacy,0);
    const change = (data: Parameters<typeof db.user.update>[0]["data"]) => db.user.update({where:{id:userId},data});
    const snapshot = () => db.delivery.findFirstOrThrow({where,include:{notification:true}});
    const run = async (at=now) => {
      await deliverPending(at);
      return (await read()).status;
    };
    for (const data of [{notify:settings(true,null,false)},{telegramChatId:null},{telegramChatId:"different"},
      {email:"changed@example.invalid"},{role:"TEACHER" as const}]) {
      await queue("email" in data || "role" in data ? "email" : "telegram");
      await change(data);
      assert.equal(await run(),"cancelled");
      assert.equal(calls(),0);
      await change({role:"STUDENT"});
    }
    log("P02 disabled, unlinked, changed Telegram/email and changed role passed");

    const visit = (startsAt:Date) => db.lessonInstance.update({where:{id:next.id},data:{startsAt}});
    await visit(new Date(+now+6*hour));
    await queue();
    await change({timezone:"Europe/Berlin",notify:settings(true,[23,2])});
    assert.equal(await run(),"pending");
    const release = new Date("2026-12-22T01:00:00Z");
    assert.equal(+(await read()).notBefore,+release);
    await deliverPending(new Date(+release-1));
    assert.equal(calls(),0);
    assert.equal(await run(release),"sent");
    await run(release);
    assert.equal(calls(),1);
    for (const [at,expected] of [
      ["2026-03-29T00:30Z","2026-03-29T01:00Z"],
      ["2026-10-25T00:30Z","2026-10-25T02:00Z"],
      ["2026-10-25T01:30Z","2026-10-25T02:00Z"],
    ]) assert.equal(+allowedAt(new Date(at),"Europe/Berlin",[22,3],false)!,+new Date(expected));
    await visit(new Date(+now+hour));
    log("P03 timezone, midnight, release before lesson and DST boundaries passed");

    const close = () => db.answer.create({data:{studentId,lessonInstanceId:hw.id,taskId:task.id,payload:{val:{0:"X"},checked:true}}});
    const clear = () => db.answer.deleteMany({where:{studentId,lessonInstanceId:hw.id}});
    const restore = async () => {
      await db.student.update({where:{id:studentId},data:{status:"ACTIVE"}});
      await db.lessonInstance.update({where:{id:next.id},data:{status:"PLANNED",startsAt:new Date(+now+hour)}});
      await db.homework.update({where:{lessonInstanceId:hw.id},data:{removedTaskIds:[]}});
      await db.notification.update({where:{id:note.id},data:{link}});
    };
    for (const mutate of [
      () => db.student.update({where:{id:studentId},data:{status:"ARCHIVED"}}),
      () => db.lessonInstance.update({where:{id:next.id},data:{status:"CANCELLED"}}),
      () => db.homework.update({where:{lessonInstanceId:hw.id},data:{removedTaskIds:[task.id]}}),
      () => db.notification.update({where:{id:note.id},data:{link:link.replace(/generation=\d+/,"generation=9")}}),
      () => visit(new Date(+now+48*hour)),
    ]) {
      await queue();
      await mutate();
      assert.equal(await run(),"cancelled");
      assert.equal(calls(),0);
      await restore();
    }
    // A pre-upgrade row has no timestamp fingerprint. A recorded move is ambiguous.
    await queue();
    const moved = new Date(+now+2*hour);
    await db.lessonInstance.update({where:{id:next.id},data:{startsAt:moved,movedFrom:next.startsAt}});
    assert.equal(await run(),"cancelled");
    assert.equal(calls(),0);
    // A reminder created after the move is allowed for the current time.
    const fresh = await queue();
    await db.delivery.update({where:{id:fresh.id},data:{id:dueId(note.id,"email",moved,teacherId)}});
    assert.equal(await run(),"sent");
    assert.equal(calls(),1);
    await db.lessonInstance.update({where:{id:next.id},data:{startsAt:next.startsAt,movedFrom:null}});
    const original = await queue();
    await db.delivery.update({where:{id:original.id},data:{id:dueId(note.id,"email",next.startsAt,teacherId)}});
    await visit(new Date(+now+2*hour));
    assert.equal(await run(),"cancelled");
    assert.equal(calls(),0);
    await restore();
    log("P04 archive, cancellation, removal, generation, same-ID move and horizon passed");

    await queue("telegram");
    await change({lang:"EN"});
    await db.answer.create({data:{studentId,lessonInstanceId:hw.id,taskId:task.id,payload:{val:{0:"X"}}}});
    assert.equal(await run(),"sent");
    const updated = (await homeworkFor({studentId},[hw.id]))[0].actions[0];
    const changed = homeworkUrl(hw.id,updated);
    assert.notEqual(changed,link);
    assert.ok(tgOutbox[0].url?.endsWith(changed) && tgOutbox[0].text.startsWith("Homework"));
    await clear();
    await queue();
    await close();
    assert.equal(await run(),"cancelled");
    assert.equal(calls(),0);
    await clear();
    log("P05 refreshed field, language and self-check with blanks passed");

    await queue();
    const worker = () => promisify(execFile)(process.execPath,[
      "--conditions=react-server","--import","tsx",process.argv[1],"--worker",
    ],{timeout:90000});
    const children = await Promise.all([worker(),worker()]);
    assert.equal(children.reduce((n,r)=>n+Number(r.stdout),0),1);
    assert.equal((await read()).status,"sent");
    await queue();
    const competing = await snapshot();
    let sends = 0;
    const dispatch = async () => { sends++; await new Promise(resolve=>setTimeout(resolve,30)); };
    await Promise.all([deliverChecked(competing,()=>now,dispatch),deliverChecked(competing,()=>now,dispatch)]);
    assert.equal(sends,1);
    assert.equal(await run(),"sent");
    assert.equal(calls(),0);
    await queue();
    const stale = await snapshot();
    await db.delivery.update({where:{id:stale.id},data:{status:"cancelled"}});
    await deliverChecked(stale,()=>now,dispatch);
    assert.equal(sends,1);
    assert.equal((await read()).status,"cancelled");
    await queue();
    const interrupted = await snapshot();
    await db.delivery.update({where:{id:interrupted.id},data:{status:SENDING}});
    assert.equal(await run(),"unknown");
    assert.equal(calls(),0);
    log("P06 two claims, stale cancellation and interrupted send passed");

    await queue();
    const outage = await snapshot();
    await deliverChecked(outage,()=>now,dispatch,async()=>{throw Error("synthetic read failure");});
    assert.equal((await read()).error,"read_failed");
    assert.equal(sends,1);
    assert.equal(await run(new Date(+now+minute)),"sent");
    await queue();
    await deliverChecked(await snapshot(),()=>now,async()=>{throw Object.assign(Error(),{responseCode:451});});
    assert.equal((await read()).status,"pending");
    await close();
    assert.equal(await run(new Date(+now+minute)),"cancelled");
    assert.equal(calls(),0);
    await clear();
    await queue("telegram");
    await deliverChecked(await snapshot(),()=>now,async()=>{throw Error("network timeout");});
    assert.equal(await run(new Date(+now+hour)),"unknown");
    assert.equal(calls(),0);
    log("P07 read failure, rejection followed by submission and unknown timeout passed");

    await queue();
    await db.notification.create({data:{userId,title:"Test",link,kind:"homework_reminder",createdAt:now}});
    assert.equal(await run(),"cancelled");
    assert.equal(calls(),0);
    assert.equal(await db.notification.count({where:{id:note.id,kind:"hw_due",readAt:null}}),1);
    log("P08 intervening manual reminder suppressed dispatch, unread inbox retained");
    const slot = await db.studySlot.create({data:{id:"hwp_"+randomUUID(),studentId,kind:"homework",date:"2026-12-21",
      from:"2026-12-21",repeat:false,remind:false,startMin:20*60,durMin:10}});
    const [targetRow] = await homeworkFor({studentId},[hw.id]);
    await writePlans(db,userId,{[slot.id]:{studentId,version:1,optIn:true,savedAt:+new Date("2026-12-21T18:45Z"),
      target:homeworkTarget(hw.id,targetRow.steps,targetRow.actions[0])}});
    await db.answer.create({data:{studentId,lessonInstanceId:hw.id,taskId:task.id,
      updatedAt:new Date("2026-12-21T19:30Z"),payload:{val:{0:"X"},checked:true}}});
    await queuePlanReminders(new Date("2026-12-21T19:45Z"));
    assert.equal(await db.notification.count({where:{userId,dedupe:{startsWith:"study:"}}}),0);
    log("P09 20:00 plan, submitted at 19:30, no notice at 19:45");
    reset();
    for (const kind of ["message","payment","words","lesson"]) {
      await db.notification.create({data:{kind,userId,title:"Test",deliveries:{create:{
        userId,channel:"telegram",to:"mock",text:"Test",notBefore:now,
      }}}});
    }
    await deliverPending(now);
    assert.equal(tgOutbox.length,4);
    assert.equal(outbox.length,0);
    log("P12 message, payment, vocabulary and lesson dispatch preserved");

  } finally {
    console.log = log;
    await db.user.deleteMany({where:{id:{in:[teacherId,userId]}}});
  }
}
main().catch(e => {
  console.error("Synthetic delivery failed",e instanceof Error ? e.name : "error",
    e instanceof Error ? e.stack?.match(/check-notify-delivery\.ts:\d+/)?.[0] : "");
  process.exitCode = 1;
}).finally(()=>db.$disconnect());
