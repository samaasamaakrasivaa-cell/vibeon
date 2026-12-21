// Run only in a freshly migrated disposable local PostgreSQL with mock providers.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { demoEmail } from "../src/lib/auth/cabinet";
import { issueOrdinaryAward } from "../src/lib/awards/issue";

const request = () => ({
  operationId: randomUUID(), kind: "cheer" as const, key: "effort", name: "Synthetic", why: "",
  icon: "heart", color: "rose", term: "forever" as const, onMain: false, telegramRequested: false,
});
async function fixture(linked = true, telegram = true, email = true) {
  const teacher = await db.user.create({ data: {
    role: "TEACHER", name: "Test", email: randomUUID()+"@example.invalid", teacherProfile: { create: {} },
  } });
  const hour = new Date().getUTCHours();
  const user = await db.user.create({ data: {
    role: "STUDENT", name: "Demo", email: demoEmail(randomUUID()), linkedUserId: teacher.id, timezone: "UTC",
    telegramChatId: linked ? randomUUID() : null,
    notify: { email: { progress: email }, tg: { progress: telegram }, quiet: [hour, (hour+2)%24] },
  } });
  await db.user.update({where:{id:teacher.id},data:{linkedUserId:user.id}});
  const student = await db.student.create({ data: {
    userId: user.id, teacherId: teacher.id, name: "Demo", status: "ACTIVE", birthday: new Date("1990-04-04"),
  } });
  const give = (x: unknown) => issueOrdinaryAward(teacher.id, student.id, x);
  async function check(awards: number, notices: number, queued: number) {
    assert.equal(await db.award.count({where:{studentId: student.id}}), awards);
    assert.equal(await db.notification.count({where:{userId:user.id,kind:"award"}}), notices);
    const rows = await db.delivery.findMany({where:{userId:user.id}});
    assert.equal(rows.length, queued);
    for (const row of rows) {
      assert.equal(row.channel,"telegram");
      assert.equal(row.attempts,0);
      assert.ok(row.notBefore > new Date());
    }
  }
  return {teacher, student, user, give, check};
}

async function main(){
  const url=new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol==="postgresql:" && ["localhost","127.0.0.1"].includes(url.hostname) &&
    url.pathname==="/teacher_d4_test" && !url.search);
  assert.ok(process.env.TELEGRAM_MOCK==="1" && !process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST &&
    process.env.AI_PROVIDER==="mock" && process.env.BILLING_SCHEDULER==="off" && !process.env.HOMEWORK_CHEERS);
  for(let i=0;i<8;i++){
    const allowed=!!(i&4), telegramRequested=!!(i&2), email=!!(i&1);
    for(const linked of allowed ? [true] : [false,true]) {
      const f=await fixture(linked,allowed || !linked,email);
      const r=await f.give({...request(),telegramRequested});
      assert.ok(r.ok && !r.replayed && r.inApp && r.telegramQueued===(allowed && telegramRequested));
      assert.ok(r.id.length <= 60); // Classroom cheer event
      await f.check(1,1,Number(allowed && telegramRequested));
    }
  }
  console.log("T01–T08 incl. unlinked and opted out passed");
  const {operationId,telegramRequested,...legacy}=request();
  for(const payload of [{...legacy,tg:true},legacy,{...legacy,telegramRequested:true},
    {...request(),telegramRequested:"true"},{...request(),telegramRequested:1},
    {...request(),telegramRequested:true,channel:"email",to:"forged"}]){
    const f=await fixture();
    assert.ok((await f.give(payload)).ok);
    await f.check(1,1,0);
  }
  const title=await fixture();
  const first=await title.give({...request(),kind:"title",key:null,onMain:true,term:"week"});
  assert.ok(first.ok);
  const a=await db.award.findUniqueOrThrow({where:{id:first.id}});
  assert.ok(a.onMain && a.pinned && a.until && a.until>new Date());
  const tpl=await db.awardTemplate.findFirstOrThrow({where:{teacherId:title.teacher.id}});
  assert.ok((await title.give({...request(),key:null,tplId:tpl.id,kind:"title",term:"month",onMain:true})).ok);
  assert.equal(await db.award.count({where:{studentId:title.student.id,pinned:true}}),1);
  await title.check(2,2,0);
  const lost=await fixture();
  const stale={...request(),telegramRequested:true};
  await db.user.update({where:{id:lost.user.id},data:{telegramChatId:null}});
  const res=await lost.give(stale);
  assert.ok(res.ok && !res.replayed && res.inApp && !res.telegramQueued);
  await lost.check(1,1,0);
  // Failure while resolving the external route occurs after the internal write.
  const failed = await fixture();
  await db.user.update({where:{id:failed.user.id},data:{timezone:"Invalid/Zone"}});
  const confirmation = {...request(), telegramRequested:true};
  const internal = await failed.give(confirmation);
  assert.ok(internal.ok && !internal.replayed && internal.inApp && !internal.telegramQueued);
  await db.user.update({where:{id:failed.user.id},data:{timezone:"UTC"}});
  const replay = await failed.give(confirmation);
  assert.ok(replay.ok && replay.replayed);
  await failed.check(1,1,0);
  const retry=await fixture();
  const repeated={...request(),telegramRequested:true};
  const results=await Promise.all([retry.give(repeated),retry.give(repeated),retry.give(repeated)]);
  assert.ok(results.every(x=>x.ok));
  assert.equal(new Set(results.map(x=>x.ok && x.id)).size,1);
  await retry.give(repeated);
  await retry.check(1,1,1);
  const original=request();
  await retry.give(original);
  await retry.give({...original,telegramRequested:true});
  await retry.check(2,2,1);
  const denied=await fixture();
  for(const x of [{...request(),key:"missing"},{...request(),key:null,tplId:tpl.id},
    {...request(),kind:"title"},{...request(),supportId:"forged"}]) assert.ok(!(await denied.give(x)).ok);
  for(const id of [title.teacher.id,denied.user.id]) assert.ok(!(await issueOrdinaryAward(id,denied.student.id,request())).ok);
  await db.student.update({where:{id:denied.student.id},data:{status:"ARCHIVED"}});
  assert.ok(!(await denied.give(request())).ok);
  await db.student.update({where:{id:denied.student.id},data:{status:"ACTIVE"}});
  await db.teacherProfile.update({where:{userId:denied.teacher.id},data:{blockedAt:new Date()}});
  assert.ok(!(await denied.give(request())).ok);
  assert.equal(await db.awardTemplate.count({where:{teacherId:denied.teacher.id}}),0);
  await denied.check(0,0,0);
  const twice=await fixture();
  await twice.give(request());await twice.give(request());
  await twice.check(2,2,0);
  const offline=await fixture();
  await db.student.update({where:{id:offline.student.id},data:{userId:null}});
  const recorded=await offline.give({...request(),telegramRequested:true});
  assert.ok(recorded.ok && !recorded.replayed && !recorded.inApp && !recorded.telegramQueued);
  await offline.check(1,0,0);
  console.log("T09–T13 creation, replay, permissions, T15 and no account passed");
}
main().catch(e=>{console.error("Award delivery check failed",e.name,e.stack?.match(/check-teacher-award\.ts:\d+/)?.[0]);process.exitCode=1;}).finally(()=>db.$disconnect());
