import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { homeworkFor } from "../src/lib/homework";
import { homeworkUrl } from "../src/lib/homework-progress";
import { currentDue } from "../src/lib/homework-notices";
import { outbox } from "../src/lib/mail";
import { deliverPending, notify } from "../src/lib/notify";
import { tgOutbox } from "../src/lib/notify/telegram";

const now = new Date("2026-12-21T22:15:00Z");
const hour = 3600000;
const calls = () => outbox.length + tgOutbox.length;
const reset = () => { outbox.length = 0; tgOutbox.length = 0; };

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/delivery_test" && !url.search);
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST && process.env.TELEGRAM_MOCK === "1" && process.env.AI_PROVIDER === "mock");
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
