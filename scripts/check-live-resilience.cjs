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
  const lesson=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:A.id,templateId:L.id,status:"PLANNED",startsAt:new Date()}});
  await db.materialAccess.createMany({data:[A.id].map(studentId=>({studentId,templateId:L.id,source:"pin"}))});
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
  await step("A1 normal typing every prefix, SSE fallback blocked",async()=>{
    await t.route(/\/api\/class\/[^/]+\/answers\?/,r=>r.abort());await watch(gap.id);const s="abcdefghijkl";
    await field(p).pressSequentially(s,{delay:240});await waitValue(t,gap.id,s);let v=await stop();await t.unroute(/\/api\/class\/[^/]+\/answers\?/);
    const count=Array.from(s,(_,i)=>s.slice(0,i+1)).filter(x=>v.includes(x)).length;assert.equal(count,s.length);await marker();return {seen:count,typed:s.length,observed:v};
  });
  await step("A2 rapid continuous typing, normal SSE",async()=>{
    await submit(p,()=>field(p).fill(""));await waitValue(t,gap.id,"");
    const s="The quick brown fox jumps over the lazy dog and keeps typing in class";
    await watch(gap.id);await field(p).pressSequentially(s,{delay:25});await waitValue(t,gap.id,s);let v=await stop();let count=Array.from(s,(_,i)=>s.slice(0,i+1)).filter(x=>v.includes(x)).length;
    assert(v.some(x=>x.length>0&&x.length<s.length));assert.equal(v.at(-1),s);return {typed:s.length,intermediatePrefixes:count,allLetters:count===s.length};
  });
  await step("A4 learner answer activity does not change material fingerprint or repeatedly reload lesson",async()=>{
    const route="/api/class/"+lesson.id+"/template",first=await p.request.get(route);assert.equal(first.status(),200);
    const before=await first.json();assert.match(before.materialRevision,/^[0-9a-f]{64}$/);assert.deepEqual(Object.keys(before).sort(),["materialRevision","pinnedAt","templateId"]);
    await submit(p,()=>field(p).fill("stable material while learner answers"));await waitValue(t,gap.id,"stable material while learner answers");
    const after=await (await p.request.get(route)).json();assert.deepEqual(after,before);
    let reloads=0;const watch=(req)=>{if(req.url().includes("/class/"+lesson.id+"?")&&req.headers()["rsc"]==="1")reloads++};
    p.on("request",watch);await sleep(6200);p.off("request",watch);assert(reloads<=1,"Unexpected repeated router refresh: "+reloads);await marker();return reloads;
  });
  await step("A3 teacher private local draft and published on blur",async()=>{
    let before=await field(p).inputValue();await field(t).fill("teacher private draft");await sleep(3300);assert.equal(await field(p).inputValue(),before);assert.equal(await field(t).inputValue(),"teacher private draft");
    await submit(t,()=>field(t).blur());await waitValue(p,gap.id,"teacher private draft");await marker();
  });
  await step("B1 unused exercise edit propagates both views without losing answers",async()=>{
    await openEdit(edit.id);await dlg().locator("textarea.tedta").fill("Revised wording [new].");await saveEdit();
    const revisedCard=await db.task.findFirstOrThrow({where:{templateId:L.id,section:"lesson",title:edit.title}});
    if(revisedCard.id!==edit.id)assert.equal(revisedCard.options.previousCardId,edit.id);
    edit.id=revisedCard.id;
    await card(t,edit.id).getByText("Revised wording",{exact:false}).first().waitFor();await card(p,edit.id).getByText("Revised wording",{exact:false}).first().waitFor();
    assert.equal(await field(t).inputValue(),"teacher private draft");assert.equal(await field(p).inputValue(),"teacher private draft");await oldInvariant();await marker();
    await submit(p,()=>field(p,edit.id).fill("new"));await waitValue(t,edit.id,"new");return "new revision accepts learner response";
  });
  await step("B2 add new exercise inside live lesson",async()=>{
    await t.getByRole("button",{name:"+",exact:true}).first().click();await dlg().getByRole("button",{name:"Fill in the gaps",exact:true}).first().click();await dlg().locator("textarea.ted-title").fill("Added in class");await dlg().locator("textarea.tedta").fill("During lesson [fresh].");await saveEdit();
    let added=await db.task.findFirst({where:{templateId:L.id,title:"Added in class"}});assert(added);await field(t,added.id).waitFor();await field(p,added.id).waitFor();
    await submit(p,()=>field(p,added.id).fill("fresh"));await waitValue(t,added.id,"fresh");await marker();await oldInvariant();return added.id;
  });
  await step("B3 attempted change to already-answered material is safely blocked",async()=>{
    const orig=await db.task.findUnique({where:{id:test.id}});await openEdit(test.id);await dlg().locator("textarea.tedta").fill("Changed\nA. red\nB. blue*");await dlg().getByRole("button",{name:"Save task",exact:true}).click();
    await dlg().getByText(/This material has already been used or assigned|This shared card is in use/).waitFor({timeout:8000});assert.equal((await db.task.findUnique({where:{id:test.id}})).content,orig.content);await oldInvariant();await t.keyboard.press("Escape");await dlg().waitFor({state:"hidden"});await marker();
  });
  await step("B0 first-option draft cannot be relabelled",async()=>{
    const opt=card(p,retry.id).locator(".tk-opt input");await submit(p,()=>opt.nth(0).check());
    const before=await get(retry.id);assert.deepEqual(before.payload.ans,{0:[0]});
    await openEdit(retry.id);await dlg().locator("textarea.tedta").fill("Different question\nA. white\nB. black*");await dlg().getByRole("button",{name:"Save task",exact:true}).click();
    await dlg().getByText(/This material has already been used or assigned|This shared card is in use/).waitFor({timeout:8000});assert.deepEqual((await get(retry.id)).payload,before.payload);
    await t.keyboard.press("Escape");await dlg().waitFor({state:"hidden"});await marker();
  });
  await step("B4 editing a viewed-only exercise with empty time-tracking row",async()=>{
    const r=await p.request.post("/api/class/"+lesson.id+"/act",{data:{type:"tick",items:{[timed.id]:5000}}});assert.equal(r.status(),200);
    let row=await get(timed.id);assert.deepEqual(row.payload,{});assert.equal(row.status,"DRAFT");
    await openEdit(timed.id);await dlg().locator("textarea.tedta").fill("Viewed revised [new].");await dlg().getByRole("button",{name:"Save task",exact:true}).click();
    const confirm=dlg().getByRole("button",{name:"Save new version",exact:true});
    await Promise.race([confirm.waitFor(),dlg().waitFor({state:"hidden"})]);
    if(await confirm.isVisible())await confirm.click();
    await dlg().waitFor({state:"hidden"});
    const revised=await db.task.findFirstOrThrow({where:{templateId:L.id,section:"lesson",title:timed.title}});
    if(revised.id!==timed.id)assert.equal(revised.options.previousCardId,timed.id);
    await card(p,revised.id).getByText("Viewed revised",{exact:false}).first().waitFor();await marker();
    assert.equal(revised.content,"Viewed revised [new].");assert.equal(typeof revised.options.builderRevision,"string");
    let after=await get(timed.id);assert.equal(after.id,row.id);assert.deepEqual(after.payload,{});assert.equal(after.status,"DRAFT");assert(after.lessonMs>=row.lessonMs);assert(after.hwMs>=row.hwMs);
  });
  await step("C1 another lesson pinned, teacher/student update, return restores previous answer",async()=>{
    await submit(p,()=>field(p,other.id).fill("saved before switching"));await waitValue(t,other.id,"saved before switching");
    await pin("Next lesson");await field(t,next.id).waitFor();await field(p,next.id).waitFor();await marker();
    await submit(p,()=>field(p,next.id).fill("next answer"));await waitValue(t,next.id,"next answer");await pin("Original lesson");await field(p,gap.id).waitFor();await field(t,gap.id).waitFor();
    await waitValue(t,other.id,"saved before switching");await waitValue(p,other.id,"saved before switching");await oldInvariant();await marker();
  });
  await step("C2 lost pin signal recovered on open student page",async()=>{
    await p.evaluate(()=>window.dropEvents=["reload","live","goto"]);await pin("Next lesson");await field(t,next.id).waitFor();
    await field(p,next.id).waitFor({timeout:22000});await waitValue(p,next.id,"next answer");await marker();await p.evaluate(()=>window.dropEvents=[]);await pin("Original lesson");await field(p,gap.id).waitFor();await field(t,gap.id).waitFor();
  });
  await step("D1 normal retry preserves original checked round and unlocks",async()=>{
    const opt=card(p,retry.id).locator(".tk-opt input");await submit(p,()=>opt.nth(1).check());await submit(p,()=>card(p,retry.id).getByRole("button",{name:"Check",exact:true}).click());await until(async()=>await card(t,retry.id).locator(".tk-opt.bad").count()===1,"teacher checked not seen");
    await submit(p,()=>card(p,retry.id).getByRole("button",{name:"Do it again",exact:true}).click(),"retry");await until(async()=>!(await opt.nth(1).isDisabled()),"retry remains locked");
    let row=await get(retry.id);assert.equal(row.payload.rounds.length,1);assert.equal(row.payload.rounds[0].p.checked,true);await marker();
  });
  await step("D2 missed retry signal, learner recovery",async()=>{
    const opt=card(p,retry.id).locator(".tk-opt input");await submit(p,()=>opt.nth(1).check());await submit(p,()=>card(p,retry.id).getByRole("button",{name:"Check",exact:true}).click());
    const previous=await get(retry.id);const staleRound="pass:"+previous.payload.testPass;
    await p.evaluate(()=>window.dropEvents=["retry"]);await submit(p,()=>card(p,retry.id).getByRole("button",{name:"Do it again",exact:true}).click(),"retry");
    let row=await get(retry.id);assert.equal(row.payload.rounds.length,2);assert.notEqual(row.payload.checked,true);
    const stale=await p.request.post("/api/class/"+lesson.id+"/act",{data:{type:"answer",taskId:retry.id,key:"ans",value:{0:[1]},generation:0,testRound:staleRound}});
    assert.equal(stale.status(),409);const conflict=await stale.json();assert.equal(conflict.testResult.testPass,row.payload.testPass);assert.equal(conflict.testResult.rounds.length,2);assert(conflict.testResult.rounds.every(x=>!Object.hasOwn(x,"p")));
    assert.deepEqual((await get(retry.id)).payload,row.payload);
    await until(async()=>!(await opt.nth(1).isDisabled()),"DB archived retry but learner remains locked after missed event",12000);
    await submit(p,()=>opt.nth(0).check());
    let fresh=await get(retry.id);assert.deepEqual(fresh.payload.ans,{0:[0]});assert.equal(fresh.payload.rounds.length,2);
    assert.deepEqual(fresh.payload.rounds.map(({p})=>p.ans),[{0:[1]},{0:[1]}]);await marker();
  });
  await p.evaluate(()=>window.dropEvents=[]);
  await step("D5 teacher starts retry while learner misses signal",async()=>{
    const opt=card(p,remoteRetry.id).locator(".tk-opt input");await submit(p,()=>opt.nth(1).check());await submit(p,()=>card(p,remoteRetry.id).getByRole("button",{name:"Check",exact:true}).click());await until(async()=>await card(t,remoteRetry.id).locator(".tk-opt.bad").count()===1,"teacher checked not seen");
    await p.evaluate(()=>window.dropEvents=["retry"]);await card(t,remoteRetry.id).getByRole("button",{name:"More task actions",exact:true}).click();
    await submit(t,()=>card(t,remoteRetry.id).getByRole("button",{name:"Reset answers",exact:true}).click(),"retry");
    await until(async()=>!(await opt.nth(1).isDisabled()),"remote retry not recovered");await submit(p,()=>opt.nth(0).check());
    const row=await get(remoteRetry.id);assert.deepEqual(row.payload.ans,{0:[0]});assert.equal(row.payload.rounds.length,1);assert.deepEqual(row.payload.rounds[0].p.ans,{0:[1]});
    await p.evaluate(()=>window.dropEvents=[]);await marker();
  });
  await step("D6 ordinary gap retry when SSE is missed",async()=>{
    await submit(p,()=>field(p,retryGap.id).fill("first attempt"));await waitValue(t,retryGap.id,"first attempt");
    await p.evaluate(()=>window.dropEvents=["retry"]);await submit(p,()=>card(p,retryGap.id).getByRole("button",{name:"Do it again",exact:true}).click(),"retry");
    await waitValue(p,retryGap.id,"");await submit(p,()=>field(p,retryGap.id).fill("another attempt"));await waitValue(t,retryGap.id,"another attempt");
    const row=await get(retryGap.id);assert(JSON.stringify(row.payload.rounds[0].p).includes("first attempt"));
    await p.evaluate(()=>window.dropEvents=[]);await marker();
  });
  await p.evaluate(()=>window.dropEvents=[]);
  await step("D4 teacher blur with missed answer event",async()=>{
    const oldValue=await field(p).inputValue();
    await p.evaluate(()=>window.dropEvents=["answer"]);await field(t).fill("teacher after lost event");await submit(t,()=>field(t).blur());
    let row=await get(gap.id);assert(JSON.stringify(row.payload).includes("teacher after lost event"));
    await until(async()=>await field(p).inputValue()==="teacher after lost event","teacher answer saved but learner display stale while SSE remains open",12000);
  });
  await p.evaluate(()=>window.dropEvents=[]);
  await step("D3 missed same-template reload after adding exercise",async()=>{
    await p.evaluate(()=>window.dropEvents=["reload"]);
    await t.getByRole("button",{name:"+",exact:true}).first().click();await dlg().getByRole("button",{name:"Fill in the gaps",exact:true}).first().click();await dlg().locator("textarea.ted-title").fill("Missed reload case");await dlg().locator("textarea.tedta").fill("Silently changed [same].");await saveEdit();
    const added=await db.task.findFirst({where:{templateId:L.id,title:"Missed reload case"}});assert(added);await field(t,added.id).waitFor();
    await field(p,added.id).waitFor({timeout:20000});await marker();
  });
  console.log("RESULTS_JSON",JSON.stringify(results));await oldInvariant();assert.equal(results.filter(x=>x.status==="FAIL").length,0,"Acceptance scenario failures");
 }finally{await browser.close();await db.$disconnect();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
