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
  const teacher=await user("Teacher",true),student=await user("Alice"),student2=await user("Bob"),t=teacher.page,p=student.page,q=student2.page;
  const group=await db.group.create({data:{teacherId:teacher.id,title:"Audit Group"}});const A=await db.student.create({data:{teacherId:teacher.id,userId:student.id,name:"Alice",status:"ACTIVE",groups:{create:{groupId:group.id}}}});const B=await db.student.create({data:{teacherId:teacher.id,userId:student2.id,name:"Bob",status:"ACTIVE",groups:{create:{groupId:group.id}}}});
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
  const next=await task(M.id,"New material","gap","New lesson [next].");
  const slot=randomUUID(),start=new Date();const lesson=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:A.id,templateId:L.id,status:"PLANNED",startsAt:start,slotId:slot,groupId:group.id}});const otherLesson=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:B.id,templateId:M.id,status:"PLANNED",startsAt:start,slotId:slot,groupId:group.id}});
  await db.materialAccess.createMany({data:[A.id,B.id].map(studentId=>({studentId,templateId:L.id,source:"pin"}))});
  const old=await db.answer.create({data:{lessonInstanceId:lesson.id,taskId:test.id,studentId:A.id,payload:{ans:{0:[1]},checked:true,rounds:[{at:"2026-01-01T10:00:00Z",p:{ans:{0:[0]},checked:true}}]},status:"REVIEWED",teacherReview:{ok:false,comment:"Synthetic previous review"},shownToStudent:true}});
  const card=(page,id)=>page.locator("#task-"+id),field=(page,id=gap.id)=>card(page,id).locator("input").first();
  const markers={};
  for(const [key,page] of [["t",t],["p",p]]){const response=await page.goto("/class/"+lesson.id+"?tab=lesson&err=0",{waitUntil:"domcontentloaded"});assert.equal(response.status(),200);await field(page).waitFor();markers[key]=await page.evaluate(()=>window.auditMarker);}
  const qr=await q.goto("/class/"+otherLesson.id+"?tab=lesson&err=0",{waitUntil:"domcontentloaded"});assert.equal(qr.status(),200);await field(q).waitFor();markers.q=await q.evaluate(()=>window.auditMarker);await sleep(1700);
  const marker=async()=>{assert.equal(await t.evaluate(()=>window.auditMarker),markers.t,"teacher hard reload");assert.equal(await p.evaluate(()=>window.auditMarker),markers.p,"student hard reload");assert.equal(await q.evaluate(()=>window.auditMarker),markers.q,"second student hard reload");};
  const get=async(id)=>db.answer.findUnique({where:{lessonInstanceId_taskId_studentId:{lessonInstanceId:lesson.id,studentId:A.id,taskId:id}}});
  const oldInvariant=async()=>{let after=await db.answer.findUnique({where:{id:old.id}});for(const k of ["payload","status","teacherReview","shownToStudent","attempts"])assert.deepEqual(after[k],old[k],k);};
  const waitValue=(page,id,value,ms=12000)=>until(async()=>await field(page,id).inputValue()===value,"answer missing: "+value,ms);
  const submit=async(page,action,type="answer")=>{const response=page.waitForResponse(r=>r.url().endsWith("/act")&&r.request().method()==="POST"&&r.request().postDataJSON().type===type);await action();const got=await response;assert.equal(got.status(),200,JSON.stringify(await got.json()));};
  const dlg=()=>t.locator('[role="dialog"]:visible,dialog[open]:visible').last();
  const openEdit=async(id)=>{await card(t,id).getByRole("button",{name:"More task actions",exact:true}).click();await card(t,id).getByRole("button",{name:"Edit the task",exact:true}).click();await dlg().locator("textarea.tedta").waitFor();};
  const saveEdit=async()=>{
    await dlg().getByRole("button",{name:"Save task",exact:true}).click();
    const confirm=dlg().getByRole("button",{name:"Save new version",exact:true});
    await Promise.race([confirm.waitFor(),dlg().waitFor({state:"hidden"})]);
    if(await confirm.isVisible())await confirm.click();
    await dlg().waitFor({state:"hidden",timeout:12000});
  };
  const pin=async(title)=>{
    await t.locator("header").getByRole("button",{name:"Another lesson",exact:true}).click();
    await dlg().getByText(title,{exact:true}).first().click();
    await dlg().getByRole("radio",{name:/Not finished/}).check();
    await dlg().getByRole("button",{name:"Pin «"+title+"»",exact:true}).click();
    await dlg().waitFor({state:"hidden"});
  };
  const watch=async(id)=>t.evaluate(id=>{window.vals=[];clearInterval(window.valTimer);window.valTimer=setInterval(()=>{let el=document.querySelector("#task-"+id+" input");if(el&&window.vals.at(-1)!==el.value)window.vals.push(el.value)},10);},id);
  const stop=async()=>t.evaluate(()=>{clearInterval(window.valTimer);return window.vals});
  await step("G0 legacy group member whose material row differs from host still synchronizes and retries",async()=>{
    assert(lesson.id<otherLesson.id,"fixture host order");
    assert.equal((await db.lessonInstance.findUnique({where:{id:otherLesson.id}})).templateId,M.id);
    // Teacher and pupil are both looking at the host material L.
    await submit(q,()=>field(q,gap.id).fill("Bob legacy material response"));
    const own="/api/class/"+lesson.id+"/answers?scope=own&templateId="+L.id;
    const r=await q.request.get(own);assert.equal(r.status(),200);assert(JSON.stringify(await r.json()).includes("Bob legacy material response"));
    const opt=card(q,retry.id).locator(".tk-opt input");await submit(q,()=>opt.nth(1).check());await submit(q,()=>card(q,retry.id).getByRole("button",{name:"Check",exact:true}).click());
    await q.evaluate(()=>window.dropEvents=["retry"]);await submit(q,()=>card(q,retry.id).getByRole("button",{name:"Do it again",exact:true}).click(),"retry");await until(async()=>!(await opt.nth(1).isDisabled()),"member retry failed");
    await submit(q,()=>opt.nth(0).check());
    const row=await db.answer.findUniqueOrThrow({where:{lessonInstanceId_taskId_studentId:{lessonInstanceId:otherLesson.id,studentId:B.id,taskId:retry.id}}});assert.deepEqual(row.payload.ans,{0:[0]});assert.equal(row.payload.rounds.length,1);
    await q.evaluate(()=>window.dropEvents=[]);await marker();
  });
  await step("G1 add task in group, both pupils see and own distinct answers",async()=>{
    await t.getByRole("button",{name:"+",exact:true}).first().click();await dlg().getByRole("button",{name:"Fill in the gaps",exact:true}).first().click();await dlg().locator("textarea.ted-title").fill("Group added task");await dlg().locator("textarea.tedta").fill("During group [fresh].");await saveEdit();
    let added=await db.task.findFirst({where:{templateId:L.id,title:"Group added task"}});assert(added);
    for(const page of [t,p,q])await field(page,added.id).waitFor();
    await submit(p,()=>field(p,added.id).fill("Alice answer"));await submit(q,()=>field(q,added.id).fill("Bob answer"));
    await waitValue(t,added.id,"Alice answer");await card(t,added.id).locator(".schips").getByRole("button",{name:/Bob/}).click();await waitValue(t,added.id,"Bob answer");assert.equal(await field(p,added.id).inputValue(),"Alice answer");
    await marker();await oldInvariant();
    const own="/api/class/"+lesson.id+"/answers?scope=own&templateId="+L.id;
    const a=await p.request.get(own),b=await q.request.get(own);assert.equal(a.status(),200);assert.equal(b.status(),200);
    const aj=JSON.stringify(await a.json()),bj=JSON.stringify(await b.json());assert(aj.includes("Alice answer")&&!aj.includes("Bob answer"));assert(bj.includes("Bob answer")&&!bj.includes("Alice answer"));assert(!aj.includes("teacherReview")&&!bj.includes("aiDraft"));
    assert.equal((await t.request.get(own)).status(),403);
  });
  await step("G2 edit unused task visible to both learners",async()=>{
    await openEdit(edit.id);await dlg().locator("textarea.tedta").fill("Group revised [new].");await saveEdit();
    const revisedCard=await db.task.findFirstOrThrow({where:{templateId:L.id,section:"lesson",title:edit.title}});
    if(revisedCard.id!==edit.id)assert.equal(revisedCard.options.previousCardId,edit.id);
    edit.id=revisedCard.id;

    for(const page of [t,p,q])await card(page,edit.id).getByText("Group revised",{exact:false}).first().waitFor();
    await submit(p,()=>field(p,edit.id).fill("Alice edited response"));await submit(q,()=>field(q,edit.id).fill("Bob edited response"));
    await waitValue(t,edit.id,"Alice edited response");await card(t,edit.id).locator(".schips").getByRole("button",{name:/Bob/}).click();await waitValue(t,edit.id,"Bob edited response");await marker();
  });
  await step("G3 pin, both learners auto-switch and restore separate answers on return",async()=>{
    await submit(p,()=>field(p,gap.id).fill("Alice before pin"));await submit(q,()=>field(q,gap.id).fill("Bob before pin"));
    await pin("Next lesson");for(const page of [t,p,q])await field(page,next.id).waitFor();await marker();
    await submit(p,()=>field(p,next.id).fill("Alice next"));await submit(q,()=>field(q,next.id).fill("Bob next"));await pin("Original lesson");
    for(const page of [t,p,q])await field(page,gap.id).waitFor();await waitValue(p,gap.id,"Alice before pin");await waitValue(q,gap.id,"Bob before pin");await marker();await oldInvariant();
  });
  console.log("RESULTS_JSON",JSON.stringify(results));await oldInvariant();assert.equal(results.filter(x=>x.status==="FAIL").length,0,"Acceptance scenario failures");
 }finally{await browser.close();await db.$disconnect();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
