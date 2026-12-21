import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { deliverPending, notifyAward } from "../src/lib/notify";
import { tgOutbox } from "../src/lib/notify/telegram";
import { outbox } from "../src/lib/mail";

async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost","127.0.0.1"].includes(url.hostname) && url.pathname === "/delivery_test" && !url.search);
  assert.equal(process.env.BILLING_SCHEDULER,"off");
  assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST && process.env.TELEGRAM_MOCK === "1" && process.env.AI_PROVIDER === "mock");
  assert.equal(await db.user.count(),0);
  const teacher = await db.user.create({data:{email:randomUUID()+"@example.invalid",name:"Test",role:"TEACHER",teacherProfile:{create:{}}}});
  const user = await db.user.create({data:{email:randomUUID()+"@example.invalid",name:"Test",role:"STUDENT",timezone:"UTC"}});
  const teacherId = teacher.id, userId = user.id;
  const noon = new Date();
  noon.setUTCDate(noon.getUTCDate()+2);
  noon.setUTCHours(12,0,0,0);
  const log = console.log;
  console.log = () => {};
  try {
    const {id:studentId} = await db.student.create({data:{teacherId,userId,name:"Test",status:"ACTIVE"}});
    const configure = (telegramChatId:string|null, progress=true, email=true) => db.user.update({
      where:{id:userId},data:{telegramChatId,notify:{tg:{progress},email:{progress:email},quiet:null}},
    });
    const issue = async (choice:boolean, kind="title") => {
      const awardId = randomUUID();
      const request = {awardId,telegramRequested:choice};
      const result = await db.$transaction(async tx => {
        await tx.award.create({data:{id:awardId,teacherId,studentId,kind,name:"Test",icon:"heart",color:"rose"}});
        return notifyAward(request,tx);
      });
      const read = () => db.notification.findUniqueOrThrow({where:{dedupe:"ordinary-award:"+awardId},include:{deliveries:true}});
      const note = await read();
      assert.equal(note.userId,userId);
      assert.equal(note.kind,"award");
      assert.equal(result.inApp,true);
      assert.equal(result.telegramQueued,note.deliveries.length === 1);
      const replay = await Promise.all([notifyAward(request),notifyAward({...request,telegramRequested:true})]);
      assert.deepEqual(replay,[result,result]);
      assert.equal((await read()).deliveries.length,note.deliveries.length);
      return { result, read, note };
    };
    for (const choice of [false,true]) for (const available of [false,true]) for (const email of [false,true]) {
      await configure(available ? "fixture" : null,true,email);
      const {note,result,read} = await issue(choice,email?"cheer":"title");
      const expected = choice && available;
      assert.equal(result.telegramQueued,expected);
      assert.deepEqual(note.deliveries.map(d=>d.channel),expected?["telegram"]:[]);
      tgOutbox.length=0;
      await deliverPending(noon);
      assert.equal(tgOutbox.length,Number(expected));
      if (expected) assert.equal((await read()).deliveries[0].status,"sent");
      assert.equal(outbox.length,0);
    }
    assert.equal(await db.notification.count({where:{userId}}),8);
    assert.equal(await db.award.count({where:{studentId}}),8);
    log("P10 eight combinations, concurrent replay and first decision passed");
    await configure("fixture",false);
    assert.equal((await issue(true)).result.telegramQueued,false);
    tgOutbox.length=0;
    for (const mode of ["disabled","unlinked","replaced"]) {
      await configure("fixture");
      const {read} = await issue(true);
      await configure(mode==="unlinked"?null:mode==="replaced"?"new":"fixture",mode!=="disabled");
      await deliverPending(noon);
      assert.equal((await read()).deliveries[0].status,"cancelled");
    }
    await configure("fixture");
    const {read,note} = await issue(true);
    const night = new Date(+noon+11*3600000);
    await deliverPending(night);
    const delayed = (await read()).deliveries[0];
    assert.equal(delayed.status,"award_pending");
    assert.equal(+delayed.notBefore,+night+10*3600000);
    assert.equal(tgOutbox.length+outbox.length,0);
    await deliverPending(delayed.notBefore);
    assert.equal(tgOutbox.length,1);
    assert.equal((await read()).id,note.id);
    // Historical records have no proof of choice. They must remain intact and unsent.
    const old = await db.notification.create({data:{kind:"award",userId,title:"Test"}});
    await db.delivery.create({data:{userId,notificationId:old.id,channel:"email",text:"Test",to:user.email,notBefore:noon}});
    await deliverPending(noon);
    assert.equal(outbox.length,0);
    assert.equal(await db.delivery.count({where:{notificationId:old.id,status:"pending",attempts:0}}),1);
    log("P11 revoke, unlink, change, quiet window and legacy hold passed");
  } finally {
    console.log = log;
    await db.user.deleteMany({where:{id:{in:[teacherId,userId]}}});
  }
}
main().catch(e=>{
  console.error("Synthetic award failed",e instanceof Error ? e.name : "error",
    e instanceof Error ? e.stack?.match(/check-award-delivery\.ts:\d+/)?.[0] : "");
  process.exitCode=1;
}).finally(()=>db.$disconnect());
