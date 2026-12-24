// Isolated live-classroom acceptance (#620); only local synthetic student_audit DB and mock providers.
const assert=require("node:assert/strict");const {chromium}=require("playwright");const {PrismaClient}=require("@prisma/client");const {randomUUID,createHash}=require("node:crypto");const db=new PrismaClient();
const base="http://127.0.0.1:3394",sleep=(n)=>new Promise(r=>setTimeout(r,n));
async function until(fn,label,ms=12000){const at=Date.now();while(Date.now()-at<ms){if(await fn())return Date.now()-at;await sleep(50);}throw Error(label);}
async function main(){
 assert.equal(new URL(process.env.DATABASE_URL).hostname,"127.0.0.1");assert.equal(new URL(process.env.DATABASE_URL).pathname,"/student_audit");assert.equal(process.env.AI_PROVIDER,"mock");assert.equal(process.env.BILLING_SCHEDULER,"off");assert(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN,headless:true,args:["--no-sandbox","--disable-background-networking"]});let results=[];
 const step=async(name,f)=>{try{const val=await f();results.push({name,status:"PASS",val});console.log("PASS",name,val??"");}catch(e){results.push({name,status:"FAIL",message:e.message});console.log("FAIL",name,e.message);}};
 try{
  async function user(name,teacher=false){
   const token=randomUUID();const u=await db.user.create({data:{name,email:randomUUID()+"@example.test",lang:"EN",role:teacher?"TEACHER":"STUDENT",sessions:{create:{tokenHash:createHash("sha256").update(token).digest("hex"),expiresAt:new Date(Date.now()+86400000)}},...(teacher?{teacherProfile:{create:{trialUntil:new Date(Date.now()+86400000)}}}:{})}});
   const ctx=await browser.newContext({baseURL:base,viewport:{width:1366,height:900}});await ctx.addCookies([{name:"vo_session",value:token,url:base},{name:"lang",value:"en",url:base}]);await ctx.route("**/*",r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
   const page=await ctx.newPage();page.setDefaultTimeout(10000);page.on("pageerror",e=>console.log("PAGE_ERROR",e.message));page.on("dialog",d=>d.accept());
   await page.addInitScript(()=>{window.auditMarker=Math.random();window.dropEvents=[];window.eventCount={};const orig=EventSource.prototype.addEventListener;EventSource.prototype.addEventListener=function(type,listener,opts){return orig.call(this,type,e=>{window.eventCount[type]=(window.eventCount[type]??0)+1;if(!window.dropEvents.includes(type))listener(e)},opts);};});
   return {page,id:u.id};
  }
  const teacher=await user("Teacher",true),student=await user("Alice"),t=teacher.page,p=student.page;
  const A=await db.student.create({data:{teacherId:teacher.id,userId:student.id,name:"Alice",status:"ACTIVE"}});
  const course=await db.course.create({data:{teacherId:teacher.id,title:"Audit course"}}),unit=await db.unit.create({data:{courseId:course.id,title:"Unit"}});
  const L=await db.lessonTemplate.create({data:{unitId:unit.id,title:"Original lesson"}}),M=await db.lessonTemplate.create({data:{unitId:unit.id,title:"Next lesson",order:1}});
  let order=0;
  const task=async(templateId,title,type,content,options={})=>db.task.create({data:{templateId,title,type,content,section:"lesson",order:order++,options}});
  const gap=await task(L.id,"Typing focus","gap","Write [one].",{builderRevision:randomUUID()});
  const edit=await task(L.id,"Unanswered editable","gap","Before edit [old].");
  const other=await task(L.id,"Other draft","gap","Other [one].");
  const test=await task(L.id,"Checked history","test","Choose\nA. red*\nB. blue");
  const retry=await task(L.id,"Retry separately","test","Choose\nA. white*\nB. black");
  const timed=await task(L.id,"Viewed but unanswered","gap","Viewed [old].");
  const remoteRetry=await task(L.id,"Teacher retry separately","test","Choose\nA. green*\nB. yellow");
  const retryGap=await task(L.id,"Open gap retry","gap","Retry [one].");
  const next=await task(M.id,"New material","gap","New lesson [next].");
  const lesson=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:A.id,templateId:L.id,status:"PLANNED",startsAt:new Date(),homework:{create:{taskIds:[gap.id],manual:true}}}});
  const old=await db.answer.create({data:{lessonInstanceId:lesson.id,taskId:test.id,studentId:A.id,payload:{ans:{0:[1]},checked:true,rounds:[{at:"2026-01-01T10:00:00Z",p:{ans:{0:[0]},checked:true}}]},status:"REVIEWED",teacherReview:{ok:false,comment:"Synthetic previous review"},shownToStudent:true}});
  const card=(page,id)=>page.locator("#task-"+id),field=(page,id=gap.id)=>card(page,id).locator("input").first();
  const markers={};
  for(const [key,page] of [["t",t],["p",p]]){const response=await page.goto("/class/"+lesson.id+"?tab=lesson&err=0",{waitUntil:"domcontentloaded"});assert.equal(response.status(),200);await field(page).waitFor();markers[key]=await page.evaluate(()=>window.auditMarker);}
  await sleep(1700);
  const marker=async()=>{assert.equal(await t.evaluate(()=>window.auditMarker),markers.t,"teacher hard reload");assert.equal(await p.evaluate(()=>window.auditMarker),markers.p,"student hard reload");};
  const get=async(id)=>db.answer.findUnique({where:{lessonInstanceId_taskId_studentId:{lessonInstanceId:lesson.id,studentId:A.id,taskId:id}}});
  const oldInvariant=async()=>{let after=await db.answer.findUnique({where:{id:old.id}});for(const k of ["payload","status","teacherReview","shownToStudent","attempts"])assert.deepEqual(after[k],old[k],k);};
  const waitValue=(page,id,value,ms=12000)=>until(async()=>await field(page,id).inputValue()===value,"answer missing: "+value,ms);
  const submit=async(page,action,type="answer")=>{const response=page.waitForResponse(r=>r.url().endsWith("/act")&&r.request().method()==="POST"&&r.request().postDataJSON().type===type);await action();const got=await response;assert.equal(got.status(),200,JSON.stringify(await got.json()));};
  const dlg=()=>t.locator('[role="dialog"]:visible,dialog[open]:visible').last();
  const openEdit=async(id)=>{await card(t,id).getByRole("button",{name:"More task actions",exact:true}).click();await card(t,id).getByRole("button",{name:"Edit the task",exact:true}).click();await dlg().locator("textarea.tedta").waitFor();};
  const saveEdit=async()=>{await dlg().getByRole("button",{name:"Save task",exact:true}).click();await dlg().waitFor({state:"hidden",timeout:12000});};
  const pin=async(title)=>{await t.getByRole("button",{name:"Another lesson",exact:true}).click();let row=dlg().locator(".lp-row").filter({hasText:title}).first();const resume=row.getByRole("button",{name:"Resume",exact:true});if(await resume.count())await resume.click();else {await row.click();await row.getByRole("button",{name:"Pin",exact:true}).click();}await dlg().getByRole("button",{name:/Not finished/}).click();await dlg().waitFor({state:"hidden"});};
  const watch=async(id)=>t.evaluate(id=>{window.vals=[];clearInterval(window.valTimer);window.valTimer=setInterval(()=>{let el=document.querySelector("#task-"+id+" input");if(el&&window.vals.at(-1)!==el.value)window.vals.push(el.value)},10);},id);
  const stop=async()=>t.evaluate(()=>{clearInterval(window.valTimer);return window.vals});
  await step("assigned ordinary task remains synchronized in the live lesson",async()=>{
    await submit(p,()=>field(p).fill("learner work"));await waitValue(t,gap.id,"learner work");
    await p.evaluate(()=>window.dropEvents=["answer"]);await field(t).fill("teacher after blur on assigned lesson card");await submit(t,()=>field(t).blur());
    assert(JSON.stringify((await get(gap.id)).payload).includes("teacher after blur"));
    await waitValue(p,gap.id,"teacher after blur on assigned lesson card",8000);
    await submit(p,()=>field(p).fill("learner continues after teacher answer"));await waitValue(t,gap.id,"learner continues after teacher answer");
    assert(JSON.stringify((await get(gap.id)).payload).includes("learner continues after teacher answer"));await marker();
    // In the normal live path, the same committed teacher value establishes the next baseline.
    await p.evaluate(()=>window.dropEvents=[]);await field(t).fill("normal teacher after blur");await submit(t,()=>field(t).blur());await waitValue(p,gap.id,"normal teacher after blur");
    await submit(p,()=>field(p).fill("learner continues normally"));await waitValue(t,gap.id,"learner continues normally");
  });
  console.log("RESULTS_JSON",JSON.stringify(results));await oldInvariant();assert.equal(results.filter(x=>x.status==="FAIL").length,0,"Acceptance scenario failures");
 }finally{await browser.close();await db.$disconnect();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
