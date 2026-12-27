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
  const saveEdit=async(updateHomework=false)=>{
    await dlg().getByRole("button",{name:"Save task",exact:true}).click();
    const confirm=dlg().getByRole("button",{name:"Save new version",exact:true});
    await Promise.race([confirm.waitFor(),dlg().waitFor({state:"hidden"})]);
    if(updateHomework)await dlg().getByRole("checkbox",{name:/Update open assignments/}).check();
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
  await step("E1 pending learner text survives teacher edit and refresh",async()=>{
    let captured,release,finished;const started=new Promise(r=>captured=r),go=new Promise(r=>release=r),sent=new Promise(r=>finished=r);
    await p.route(/\/api\/class\/[^/]+\/act$/,async r=>{const data=r.request().postDataJSON();if(data?.type!=="answer"||data.taskId!==other.id)return r.continue();captured();await go;try{await r.continue();}catch(e){console.log("route continuation:",e.message)}finally{finished();}});
    await field(p,other.id).fill("pending student text while teacher edits");await Promise.race([started,sleep(5000).then(()=>{throw Error("write not intercepted")})]);
    try{
      await openEdit(edit.id);await dlg().locator("textarea.tedta").fill("Revised while pending [new].");await saveEdit();
      const revised=await db.task.findFirstOrThrow({where:{templateId:L.id,section:"lesson",title:edit.title}});
      if(revised.id!==edit.id)assert.equal(revised.options.previousCardId,edit.id);
      await card(p,revised.id).getByText("Revised while pending",{exact:false}).first().waitFor();
      assert.equal(await field(p,other.id).inputValue(),"pending student text while teacher edits");await marker();
    }finally{release();await Promise.race([sent,sleep(3000)]);await p.unroute(/\/api\/class\/[^/]+\/act$/);}
    await waitValue(t,other.id,"pending student text while teacher edits");let row=await get(other.id);assert(JSON.stringify(row.payload).includes("pending student text"));
  });
  await step("E5 learner reconciliation cannot erase an outstanding local answer",async()=>{
    let captured,release,finished;const started=new Promise(r=>captured=r),go=new Promise(r=>release=r),sent=new Promise(r=>finished=r);
    await p.route(/\/api\/class\/[^/]+\/act$/,async r=>{const data=r.request().postDataJSON();if(data?.type!=="answer"||data.taskId!==other.id)return r.continue();captured();await go;try{await r.continue();}catch(e){console.log("route continuation:",e.message)}finally{finished();}});
    await field(p,other.id).fill("unsaved local draft through recovery");await Promise.race([started,sleep(5000).then(()=>{throw Error("write not intercepted")})]);
    try{await sleep(3500);assert.equal(await field(p,other.id).inputValue(),"unsaved local draft through recovery");await marker();}
    finally{release();await Promise.race([sent,sleep(3000)]);await p.unroute(/\/api\/class\/[^/]+\/act$/);}
    await waitValue(t,other.id,"unsaved local draft through recovery");assert(JSON.stringify((await get(other.id)).payload).includes("unsaved local draft through recovery"));
  });
  await step("E2 switch material with outstanding learner answer, restore it on return",async()=>{
    let captured,release,finished;const started=new Promise(r=>captured=r),go=new Promise(r=>release=r),sent=new Promise(r=>finished=r);
    await p.route(/\/api\/class\/[^/]+\/act$/,async r=>{const data=r.request().postDataJSON();if(data?.type!=="answer"||data.taskId!==other.id)return r.continue();captured();await go;try{await r.continue();}catch(e){console.log("route continuation:",e.message)}finally{finished();}});
    await field(p,other.id).fill("pending during pin change");await Promise.race([started,sleep(5000).then(()=>{throw Error("write not intercepted")})]);
    try{await pin("Next lesson");await field(p,next.id).waitFor();await field(t,next.id).waitFor();await marker();}
    finally{release();await Promise.race([sent,sleep(3000)]);await p.unroute(/\/api\/class\/[^/]+\/act$/);}
    await sleep(600);await pin("Original lesson");await field(p,other.id).waitFor();await field(t,other.id).waitFor();
    await waitValue(p,other.id,"pending during pin change");await until(async()=>JSON.stringify((await get(other.id))?.payload).includes("pending during pin change"),"pending change did not reach DB after return",12000);await waitValue(t,other.id,"pending during pin change");await marker();
  });
  await step("E3 legacy earlier homework edit and old-version request",async()=>{
    // Use a separate current lesson and assigned exercise from a prior template.
    const prior=await task(M.id,"Legacy assigned gap","gap","Previous prompt [old].");
    const unchanged=await task(M.id,"Untouched legacy assignment","gap","Untouched [old].");
    const l=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:A.id,templateId:L.id,status:"PLANNED",startsAt:new Date(),homework:{create:{taskIds:[prior.id,unchanged.id],manual:true}}}});
    for(const page of [t,p]){const r=await page.goto("/class/"+l.id+"?tab=homework&err=0",{waitUntil:"domcontentloaded"});assert.equal(r.status(),200);await field(page,prior.id).waitFor();}
    await p.evaluate(()=>window.dropEvents=["reload"]);
    await openEdit(prior.id);await dlg().locator("textarea.tedta").fill("Different prompt [new].");await saveEdit(true);
    const changed=await db.task.findFirstOrThrow({where:{templateId:M.id,section:"lesson",title:prior.title}});
    assert.equal(changed.options.previousCardId,prior.id);
    assert.equal((await db.task.findUniqueOrThrow({where:{id:prior.id}})).content,prior.content);
    assert((await db.homework.findFirstOrThrow({where:{lessonInstanceId:l.id}})).taskIds.includes(changed.id));
    assert.equal(changed.content,"Different prompt [new].");
    const res=await p.request.post("/api/class/"+l.id+"/act",{data:{type:"answer",taskId:prior.id,key:"val",value:{"0:0":"old"},homework:true,generation:0}});
    const row=await db.answer.findUnique({where:{lessonInstanceId_taskId_studentId:{lessonInstanceId:l.id,taskId:prior.id,studentId:A.id}}});
    if(res.status()===200&&JSON.stringify(row?.payload).includes("old"))throw Error("Legacy task semantic edit has no revision token; old prompt response accepted against changed prompt.");
    assert([400,403,404,409].includes(res.status()),String(res.status()));
    const stale=await p.request.post("/api/class/"+l.id+"/act",{data:{type:"answer",taskId:changed.id,key:"val",value:{"0:0":"old"},homework:true,generation:0}});
    assert.equal(stale.status(),409);assert(!row || Object.keys(row.payload).length===0,"Stale request may not attach a learner response");
    assert.equal(typeof changed.options.builderRevision,"string");
    await card(p,changed.id).getByText("Different prompt",{exact:false}).first().waitFor({timeout:22000});
    const freshResponse=p.waitForResponse(r=>r.url().endsWith("/act")&&r.request().method()==="POST"&&r.request().postDataJSON().type==="answer"&&r.request().postDataJSON().taskId===changed.id);
    await field(p,changed.id).fill("new");const fr=await freshResponse;assert.equal(fr.status(),200,JSON.stringify(await fr.json()));
    const fresh=await db.answer.findUnique({where:{lessonInstanceId_taskId_studentId:{lessonInstanceId:l.id,taskId:changed.id,studentId:A.id}}});assert(JSON.stringify(fresh.payload).includes("new"));
    const staleReview=await t.request.post("/api/class/"+l.id+"/act",{data:{type:"review",taskId:changed.id,ok:true,comment:"old prompt"}});assert.equal(staleReview.status(),409);
    assert.deepEqual((await db.answer.findUnique({where:{id:fresh.id}})).teacherReview,fresh.teacherReview);
    const freshReview=await t.request.post("/api/class/"+l.id+"/act",{data:{type:"review",taskId:changed.id,taskRevision:changed.options.builderRevision,ok:true,comment:"current prompt"}});assert.equal(freshReview.status(),200);

    const oldRes=await p.request.post("/api/class/"+l.id+"/act",{data:{type:"answer",taskId:unchanged.id,key:"val",value:{"0:0":"old"},homework:true,generation:0}});assert.equal(oldRes.status(),200);
    await p.evaluate(()=>window.dropEvents=[]);
  });
  await step("E4 older recording exercise refuses upload from former prompt",async()=>{
    const recTask=await task(M.id,"Legacy record exercise","record","Describe the first situation.");
    const l=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:A.id,templateId:L.id,status:"PLANNED",startsAt:new Date(),homework:{create:{taskIds:[recTask.id],manual:true}}}});
    for(const page of [t,p]){const r=await page.goto("/class/"+l.id+"?tab=homework&err=0",{waitUntil:"domcontentloaded"});assert.equal(r.status(),200);await card(page,recTask.id).waitFor();}
    await openEdit(recTask.id);await dlg().locator("textarea.tedta").fill("Describe a different situation.");await saveEdit(true);
    const changed=await db.task.findFirstOrThrow({where:{templateId:M.id,section:"lesson",title:recTask.title}});
    assert.equal(changed.options.previousCardId,recTask.id);
    assert.equal((await db.task.findUniqueOrThrow({where:{id:recTask.id}})).content,recTask.content);
    assert((await db.homework.findFirstOrThrow({where:{lessonInstanceId:l.id}})).taskIds.includes(changed.id));
    assert.equal(changed.content,"Describe a different situation.");assert.equal(typeof changed.options.builderRevision,"string");
    // Opaque test bytes exercise the upload contract; no real speech/media.
    const file={name:"fixture.webm",mimeType:"audio/webm",buffer:Buffer.from("synthetic upload fixture")};
    const path="/api/class/"+l.id+"/recording/";
    const outdated=await p.request.post(path+recTask.id,{multipart:{file,generation:"0"}});
    assert([400,403,404,409].includes(outdated.status()),String(outdated.status()));
    const endpoint=path+changed.id;
    const stale=await p.request.post(endpoint,{multipart:{file,generation:"0"}});assert.equal(stale.status(),409);
    const where={lessonInstanceId_taskId_studentId:{lessonInstanceId:l.id,taskId:changed.id,studentId:A.id}};
    const before=await db.answer.findUnique({where});assert(!before||Object.keys(before.payload).length===0);
    const fresh=await p.request.post(endpoint,{multipart:{file,generation:"0",taskRevision:changed.options.builderRevision}});assert.equal(fresh.status(),200);const data=await fresh.json();
    const saved=await db.answer.findUniqueOrThrow({where});assert.equal(saved.payload.recording,data.recording);
    const denied=await p.request.post(endpoint,{multipart:{file,generation:"0"}});assert.equal(denied.status(),409);
    assert.equal((await db.answer.findUniqueOrThrow({where})).payload.recording,data.recording);
  });
  console.log("RESULTS_JSON",JSON.stringify(results));await oldInvariant();assert.equal(results.filter(x=>x.status==="FAIL").length,0,"Acceptance scenario failures");
 }finally{await browser.close();await db.$disconnect();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
