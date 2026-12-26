const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { PrismaClient } = require("@prisma/client");
const { randomUUID, createHash } = require("node:crypto");
const db = new PrismaClient();
const base = "http://127.0.0.1:3394", now = new Date();
const wait = ms => new Promise(r=>setTimeout(r,ms));
async function until(fn,label,ms=12000) {
  const end=Date.now()+ms; while(Date.now()<end) { if(await fn())return; await wait(100); }
  throw new Error(label);
}
async function run(){
 const url=new URL(process.env.DATABASE_URL);
 assert.equal(url.hostname,"127.0.0.1"); assert.equal(url.pathname,"/student_audit");
 assert.equal(process.env.AI_PROVIDER,"mock"); assert.equal(process.env.BILLING_SCHEDULER,"off");
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,headless:true,args:["--no-sandbox","--disable-background-networking"]});
 let teacherId;
 try{
  async function user(name, teacher=false){
   const token=randomUUID();
   const record=await db.user.create({data:{name,email:randomUUID()+"@example.test",lang:"EN",role:teacher?"TEACHER":"STUDENT",sessions:{create:{tokenHash:createHash("sha256").update(token).digest("hex"),expiresAt:new Date(Date.now()+86400000)}},...(teacher?{teacherProfile:{create:{trialUntil:new Date(Date.now()+86400000)}}}:{})}});
   if(teacher)teacherId=record.id;
   const ctx=await browser.newContext({baseURL:base,viewport:{width:1366,height:900}});
   await ctx.addCookies([{name:"vo_session",value:token,url:base},{name:"lang",value:"en",url:base}]);
   await ctx.route("**/*",r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
   const page=await ctx.newPage(); page.on("pageerror",e=>console.log("browser error",e.message));
   if(teacher)await page.addInitScript(()=>{
      window.dropAnswer=false; window.dropTraffic=false;window.liveStreams=0;window.clockOffset=0;
      const realNow=Date.now.bind(Date);Date.now=()=>realNow()+window.clockOffset;
      const Native=EventSource,orig=Native.prototype.addEventListener;
      Native.prototype.addEventListener=function(type,listener,opts){return orig.call(this,type,e=>{if(!window.dropTraffic&&(type!=="answer"||!window.dropAnswer))listener(e)},opts)};
      window.EventSource=class extends Native {constructor(...args){super(...args);window.liveStreams++;if(window.recoverSilentStream){window.recoverSilentStream=false;window.dropTraffic=false;}}};
   });
   return {page,id:record.id,ctx};
  }
  const teacher=await user("Teacher",true), a=await user("Alice"), b=await user("Bob"), outsider=await user("Outsider",true); // restore main teacher reference
  teacherId=teacher.id;
  const group=await db.group.create({data:{teacherId,title:"Synthetic group"}});
  const student=async(u,name)=>db.student.create({data:{teacherId,userId:u.id,name,status:"ACTIVE",groups:{create:{groupId:group.id}}}});
  const A=await student(a,"Alice"),B=await student(b,"Bob");
  const course=await db.course.create({data:{teacherId,title:"Synthetic only"}}), unit=await db.unit.create({data:{courseId:course.id,title:"Unit"}}), template=await db.lessonTemplate.create({data:{unitId:unit.id,title:"Sync"}});
  const test=await db.task.create({data:{templateId:template.id,title:"Test",type:"test",content:"Choose\nA. red*\nB. blue",order:0,section:"lesson"}});
  const gap=await db.task.create({data:{templateId:template.id,title:"Gap",type:"gap",content:"Write [correct].",order:1,section:"lesson",options:{builderRevision:randomUUID()}}});
  const other=await db.task.create({data:{templateId:template.id,title:"Other gap",type:"gap",content:"Write [other].",order:2,section:"lesson",options:{builderRevision:randomUUID()}}});
  async function lesson(s, slotId){return db.lessonInstance.create({data:{teacherId,studentId:s.id,templateId:template.id,status:"PLANNED",startsAt:now,...slotId?{slotId,groupId:group.id}:{}}});}
  const solo=await lesson(A),slot=randomUUID(),ga=await lesson(A,slot),gb=await lesson(B,slot);
  const old=await db.answer.create({data:{lessonInstanceId:solo.id,studentId:A.id,taskId:test.id,payload:{ans:{0:[1]},checked:true},status:"AUTO_CHECKED"}});
  const t=teacher.page, p=a.page, q=b.page;
  const open=async(page,id)=>{const response=await page.goto("/class/"+id+"?tab=lesson&err=0",{waitUntil:"domcontentloaded"});assert.equal(response.status(),200);await page.locator("#task-"+gap.id).waitFor({timeout:60000});};
  const field=page=>page.locator("#task-"+gap.id+" input").first();
  const choice=(page,index)=>page.locator("#task-"+test.id+" .tk-opt input").nth(index);
  const submit=async(page,action)=>{const response=page.waitForResponse(r=>r.url().endsWith("/act")&&r.request().method()==="POST"&&r.request().postDataJSON().type==="answer");await action();const got=await response;assert.equal(got.status(),200,JSON.stringify(await got.json()));};
  const snapshotPattern=/\/api\/class\/[^/]+\/answers\?/;
  await t.route(snapshotPattern,r=>r.abort());
  await open(t,solo.id);await open(p,solo.id);
  await wait(2000); // hydrated and event connection established
  await submit(p,()=>field(p).fill("live alpha"));
  await until(async()=>await field(t).inputValue()==="live alpha","normal SSE text missing");
  console.log("PASS normal live typed response (fallback blocked)");
  await t.unroute(snapshotPattern);
  await t.evaluate(()=>window.dropAnswer=true);
  await submit(p,()=>field(p).fill("live beta"));
  await until(async()=>{let row=await db.answer.findUnique({where:{lessonInstanceId_taskId_studentId:{lessonInstanceId:solo.id,studentId:A.id,taskId:gap.id}}});return JSON.stringify(row?.payload).includes("live beta")},"not saved");
  if(process.env.BASELINE==="1"){
   await wait(6000);assert.equal(await field(t).inputValue(),"live alpha");console.log("REPRODUCED: learner answer committed; teacher remains stale while stream stays open");return;
  }
  await until(async()=>await field(t).inputValue()==="live beta","lost event not recovered");
  console.log("PASS lost SSE answer recovered without page reload");
  // A release can leave an outstanding request on an already-open teacher tab.
  // The missing SSE answer must still recover for another exercise while that request is stalled.
  let releaseTeacherWrite, teacherWriteStarted;
  const teacherWriteGate=new Promise(r=>releaseTeacherWrite=r), teacherWriteSeen=new Promise(r=>teacherWriteStarted=r);
  const actPattern=/\/api\/class\/[^/]+\/act$/;
  await t.route(actPattern,async route=>{ const body=route.request().postDataJSON(); if(body.type==="answer"&&body.taskId===other.id){teacherWriteStarted(); await teacherWriteGate;} await route.continue(); });
  const otherField=t.locator("#task-"+other.id+" input").first();
  await otherField.fill("teacher local draft");await otherField.blur();
  await Promise.race([teacherWriteSeen,wait(5000).then(()=>{throw Error("teacher write not started")})]);
  try { await submit(p,()=>field(p).fill("live during unrelated stalled request"));
    await until(async()=>await field(t).inputValue()==="live during unrelated stalled request","unrelated stalled teacher request suppressed answer recovery",6000);
    assert.equal(await otherField.inputValue(),"teacher local draft");
    console.log("PASS lost-event recovery continues during stalled unrelated teacher write");
  } finally {releaseTeacherWrite();await wait(300);await t.unroute(actPattern);}
  // Simulate a proxy keeping the pre-release stream nominally open but silent.
  // No manual navigation: the watchdog reopens it and new SSE updates arrive.
  await t.route(snapshotPattern,r=>r.abort());
  const streams=await t.evaluate(()=>{window.dropAnswer=false;window.dropTraffic=true;window.recoverSilentStream=true;window.clockOffset=31_000;return window.liveStreams;});
  await until(async()=>await t.evaluate(()=>window.liveStreams)>streams,"silent stream did not reconnect",8500);
  await wait(1200);
  await submit(p,()=>field(p).fill("after silent stream reconnect"));
  await until(async()=>await field(t).inputValue()==="after silent stream reconnect","new SSE answer missing after silent reconnect");
  assert.equal(await t.evaluate(()=>location.pathname),"/class/"+solo.id);
  await t.unroute(snapshotPattern);await t.evaluate(()=>{window.dropAnswer=true;window.clockOffset=0;});
  console.log("PASS silent stream reconnect after release without page navigation");
  // A continuous typing sequence must be visible to the teacher before the
  // learner stops typing, even when individual answer events are dropped.
  await submit(p,()=>field(p).fill(""));
  const expected="typing a sentence live";
  const typing=field(p).pressSequentially(expected,{delay:170});
  await until(async()=>{const v=await field(t).inputValue();return v.length>0&&v.length<expected.length&&expected.startsWith(v)},"partial typing not displayed",3500);
  await typing;
  await until(async()=>await field(t).inputValue()===expected,"last typed characters missing");
  console.log("PASS teacher sees partial response while learner is typing");
  // A read begun before the next event must not overwrite that newer event.
  let captured, resume;
  const snapshotStarted=new Promise(r=>captured=r), allowResponse=new Promise(r=>resume=r);
  await t.route(snapshotPattern,async route=>{const response=await route.fetch();captured();await allowResponse;await route.fulfill({response});},{times:1});
  await Promise.race([snapshotStarted,wait(5000).then(()=>{throw Error("snapshot not started")})]);
  await t.evaluate(()=>window.dropAnswer=false);
  await submit(p,()=>field(p).fill("newer event"));
  await until(async()=>await field(t).inputValue()==="newer event","new SSE answer missing");
  resume();await wait(700);
  assert.equal(await field(t).inputValue(),"newer event","stale snapshot overwrote newer event");
  await t.evaluate(()=>window.dropAnswer=true);
  console.log("PASS delayed older snapshot cannot overwrite newer live event");
  await submit(p,()=>field(p).fill(""));
  await until(async()=>await field(t).inputValue()==="","cleared reply not recovered");
  console.log("PASS cleared response reflected");
  assert.deepEqual(await db.answer.findUnique({where:{id:old.id}}),old);
  console.log("PASS old checked result unchanged");
  await open(t,ga.id);await open(p,ga.id);await open(q,gb.id);await wait(1800);
  await t.evaluate(()=>window.dropAnswer=true);
  await submit(p,()=>field(p).fill("group Alice"));await submit(q,()=>field(q).fill("group Bob"));
  await until(async()=>await field(t).inputValue()==="group Alice","Alice group missing");
  await t.locator("#task-"+gap.id+" .schips").getByRole("button",{name:/Bob/}).click();
  await until(async()=>await field(t).inputValue()==="group Bob","Bob group missing");
  // Single-selection and checked state are recovered, without allowing the
  // committed choice to be overwritten.
  await submit(q,()=>choice(q,1).check());
  await t.locator("#task-"+test.id+" .schips").getByRole("button",{name:/Bob/}).click();
  await until(async()=>await choice(t,1).isChecked(),"Bob selected option missing");
  await submit(q,()=>q.locator("#task-"+test.id).getByRole("button",{name:"Check",exact:true}).click());
  await until(async()=>await choice(t,1).isDisabled(),"checked state missing");
  assert.equal(await t.locator("#task-"+test.id+" .tk-opt.bad").count(),1);
  assert.equal(await t.locator("#task-"+test.id+" .tk-opt.ok").count(),1);
  console.log("PASS missed selections and checked wrong answer preserved");
  const snapshot="/api/class/"+ga.id+"/answers?templateId="+template.id;
  assert.equal((await p.request.get(snapshot)).status(),403);
  assert.equal((await outsider.page.request.get(snapshot)).status(),403);
  const response=await t.request.get(snapshot);assert.equal(response.status(),200);let data=await response.json();assert.equal(Object.keys(data).length,2);
  assert.equal((await t.request.get("/api/class/"+ga.id+"/answers?templateId=stale")).status(),409);
  console.log("PASS group distinct replies, teacher-only snapshot, wrong template rejected");
 }finally{await browser.close();await db.$disconnect();}
}
run().catch(e=>{console.error(e.stack);process.exitCode=1;});
