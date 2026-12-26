/** Only a disposable database and real teacher/student login, no external traffic. */
const assert=require("node:assert/strict");const {randomUUID}=require("node:crypto");
const {PrismaClient}=require("@prisma/client");const {chromium}=require("playwright");
const db=new PrismaClient();const base=process.env.BUILDER_TEST_URL||"http://127.0.0.1:3395";
const env=new URL(process.env.DATABASE_URL);assert.equal(env.hostname,"127.0.0.1");assert.match(env.pathname,/test|synthetic/);
assert.equal(new URL(base).hostname,"127.0.0.1");assert.equal(process.env.BILLING_SCHEDULER,"off");assert.equal(process.env.AI_PROVIDER,"mock");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,pass){for(let i=0;i<80;i++){let x=await fn();if(pass(x))return x;await sleep(200);}throw Error("Expected persisted state not observed");}
const gap=(title,part)=>({type:"gap",title,content:"She [went] home.",...(part?{part}:{})});
async function main(){
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BIN||"/usr/bin/chromium",headless:true,args:["--no-sandbox","--disable-background-networking"]});
 let courseId,instId,historicalId;const errors=[];
 async function login(email){const ctx=await browser.newContext({baseURL:base,locale:"ru-RU",viewport:{width:1360,height:900}});await ctx.route("**/*",route=>new URL(route.request().url()).origin===base?route.continue():route.abort());const p=await ctx.newPage();p.setDefaultTimeout(20000);p.on("pageerror",e=>errors.push(e.message));await p.goto("/login");await p.locator("#email").fill(email);await p.locator("#password").fill("demo12345");await p.getByRole("button",{name:"Войти",exact:true}).click();await p.waitForURL(/\/(teacher|student)(\/|$)/);return p;}
 const teacher=await db.user.findUniqueOrThrow({where:{email:"teacher@demo.vibeon"}});const studentUser=await db.user.findUniqueOrThrow({where:{email:"student@demo.vibeon"}});const student=await db.student.findUniqueOrThrow({where:{userId:studentUser.id}});
 const p=await login(teacher.email);const pupil=await login(studentUser.email);
 const button=(name,scope=p)=>scope.getByRole("button",{name,exact:typeof name==="string"}).first();
 const modal=()=>p.locator("dialog[open]:visible").last();
 const taskRows=id=>db.task.findMany({where:{templateId:id},orderBy:[{order:"asc"},{id:"asc"}]});
 const upload=async(data)=>{await button("Импорт").click();await modal().locator("input[type=file]").setInputFiles({name:"fixture.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(data))});await modal().locator("#imp-mode").waitFor();};
 const add=async()=>{await button(/Добавить в урок:/,modal()).click();await modal().waitFor({state:"hidden",timeout:30000});};
 try{
  const c=await db.course.create({data:{teacherId:teacher.id,title:"Synthetic import "+randomUUID(),units:{create:{title:"Unit",lessons:{create:{title:"Existing lesson",sections:[{id:"a",title:"Lead-in"},{id:"b",title:"Reading"}],teacherInfo:{notes:"ORIGINAL PRIVATE"}}}}}},include:{units:{include:{lessons:true}}}});courseId=c.id;
  const unit=c.units[0],l=unit.lessons[0];const old=await db.task.create({data:{templateId:l.id,section:"lesson",rubricId:"b",title:"Old exercise",type:"gap",content:"They [went] home.",order:0}});
  const historical=await db.lessonInstance.create({data:{templateId:l.id,teacherId:teacher.id,studentId:student.id,startsAt:new Date(Date.now()-86400000),status:"DONE"}});historicalId=historical.id;
  const answer=await db.answer.create({data:{lessonInstanceId:historical.id,studentId:student.id,taskId:old.id,payload:{val:{"0:0":"went"}},status:"REVIEWED",teacherReview:{comment:"PRESERVE"},shownToStudent:true}});
  await p.goto("/builder/"+l.id);
  // New section file, selected automatically, append new section & navigate without manual refresh.
  await upload({importKind:"section",title:"New Year Grammar",tasks:[gap("First grammar"),{...gap("Second grammar"),part:"Ignored"}]});
  assert.equal(await modal().locator("#imp-mode").inputValue(),"section");await add();
  const added=await until(()=>db.lessonTemplate.findUniqueOrThrow({where:{id:l.id}}),x=>x.sections.some(r=>r.title==="New Year Grammar"));
  const newId=added.sections.at(-1).id;assert.equal(added.sections.at(-1).title,"New Year Grammar");
  await p.getByText("First grammar",{exact:true}).first().waitFor();assert.equal((await taskRows(l.id)).filter(x=>x.rubricId===newId).length,2);
  console.log("PASS automatic single-section import and opening it");
  // Target selection independent of the part in the input.
  await upload({importKind:"exercises",tasks:[gap("Chosen reading","Wrong section"),gap("Second reading","Another section")]});assert.equal(await modal().locator("#imp-mode").inputValue(),"exercises");
  await modal().locator("#imp-target").selectOption("lesson:b");
  await modal().getByText("Место вставки",{exact:true}).first().click();await modal().locator("#imp-position").selectOption(old.id);await add();
  const readRows=(await taskRows(l.id)).filter(x=>x.rubricId==="b");assert.deepEqual(readRows.map(x=>x.title),["Chosen reading","Second reading","Old exercise"]);
  await p.getByText("Chosen reading",{exact:true}).first().waitFor();
  assert.ok(!(await db.lessonTemplate.findUniqueOrThrow({where:{id:l.id}})).sections.some(r=>r.title==="Wrong section"));console.log("PASS selected destination and before anchor");
  // Same section name explicitly requires decision.
  await upload({importKind:"section",title:"New Year Grammar",tasks:[gap("Third grammar")]});assert.equal(await button(/Добавить в урок:/,modal()).isEnabled(),false);await button("Дополнить существующую",modal()).click();await add();assert.equal((await taskRows(l.id)).filter(x=>x.rubricId===newId).length,3);console.log("PASS explicit section merge");
  // Legacy direct exercise paste auto-parses; current target preselected.
  await button("Импорт").click();
  await modal().locator("#imp-t").evaluate((el,raw)=>{const data=new DataTransfer();data.setData("text/plain",raw);el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));},JSON.stringify(gap("Pasted legacy")));
  await modal().locator("#imp-mode").waitFor();
  assert.equal(await modal().locator("#imp-mode").inputValue(),"exercises");assert.equal(await modal().locator("#imp-target").inputValue(),"lesson:"+newId);await add();
  assert.equal((await taskRows(l.id)).find(x=>x.title==="Pasted legacy").rubricId,newId);
  await p.setViewportSize({width:320,height:780});await button("Импорт").click();
  await modal().locator(".upl").evaluate((el,raw)=>{const data=new DataTransfer();data.items.add(new File([raw],"drop.json",{type:"application/json"}));el.dispatchEvent(new DragEvent("drop",{dataTransfer:data,bubbles:true,cancelable:true}));},JSON.stringify({importKind:"exercises",tasks:[gap("Dropped exercise")]}));
  await modal().locator("#imp-mode").waitFor();assert.equal(await modal().locator("#imp-mode").inputValue(),"exercises");
  assert.ok(await modal().evaluate(el=>el.scrollWidth<=el.clientWidth+2),"Import dialog overflows at 320px");
  await add();assert.equal((await taskRows(l.id)).find(x=>x.title==="Dropped exercise").rubricId,newId);await p.setViewportSize({width:1360,height:900});
  console.log("PASS legacy paste, drop and mobile layout");
  // Invalid key, then duplicate card should not mutate the database.
  await upload({importKind:"exercises",tasks:[{type:"test",title:"Bad key",content:"Q?\na\nb"}]});assert.equal(await button(/Добавить в урок:/,modal()).isEnabled(),false);await button("Close",modal()).click();
  const count=(await taskRows(l.id)).length;await upload({importKind:"exercises",tasks:[gap("Third grammar")]});await modal().locator("#imp-target").selectOption("lesson:"+newId);await button(/Добавить в урок:/,modal()).click();await modal().getByRole("alert").waitFor();assert.match(await modal().getByRole("alert").innerText(),/совпадающие/);assert.equal((await taskRows(l.id)).length,count);await button("Close",modal()).click();console.log("PASS invalid key and repeat protection");
  // Full lesson from current populated material defaults to new sibling, retains old note and answers.
  await upload({importKind:"lesson",title:"January plans",teacher:{notes:"TEACHER ONLY NOTE"},tasks:[gap("January exercise","Grammar"),{type:"note",title:"Teacher-only note",content:"SECRET NOTE",part:"Grammar",teacherOnly:true},{...gap("January homework"),section:"homework"},{type:"wordset",title:"Words",content:"snow — снег — Snow fell.",section:"words"}]});assert.equal(await modal().locator("#imp-mode").inputValue(),"lesson");await add();
  const sibling=await until(()=>db.lessonTemplate.findFirst({where:{unitId:unit.id,title:"January plans"}}),Boolean);
  await p.waitForURL("**/builder/"+sibling.id);const srows=await taskRows(sibling.id);assert.equal(srows.length,4);assert.deepEqual(sibling.teacherInfo,{notes:"TEACHER ONLY NOTE"});assert.deepEqual(await db.answer.findUniqueOrThrow({where:{id:answer.id}}),answer);assert.deepEqual((await db.lessonTemplate.findUniqueOrThrow({where:{id:l.id}})).teacherInfo,{notes:"ORIGINAL PRIVATE"});console.log("PASS full lesson and old history");
  // Actual learner through normal login and assigned synthetic lesson.
  const lesson=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:student.id,templateId:sibling.id,startsAt:new Date(),status:"PLANNED",noBill:true}});instId=lesson.id;const exercise=srows.find(x=>x.title==="January exercise");
  const res=await pupil.goto("/class/"+lesson.id+"?tab=lesson&err=0");assert.equal(res.status(),200);
  const card=pupil.locator("#task-"+exercise.id);await card.waitFor();assert.equal(await pupil.getByText("SECRET NOTE",{exact:true}).count(),0);
  const field=card.locator("input").first();await field.waitFor();await field.fill("went");await field.blur();
  await until(()=>db.answer.findFirst({where:{lessonInstanceId:lesson.id,taskId:exercise.id,studentId:student.id}}),row=>JSON.stringify(row?.payload??{}).includes("went"));
  await pupil.reload();await card.locator("input").first().waitFor();assert.equal(await card.locator("input").first().inputValue(),"went");
  assert.deepEqual(await db.answer.findUniqueOrThrow({where:{id:answer.id}}),answer);
  console.log("PASS student sees imported task, no teacher-only content, answer persists");
  assert.equal(await db.delivery.count(),0);assert.deepEqual(errors,[]);
 }finally{if(instId)await db.lessonInstance.deleteMany({where:{id:instId}});if(historicalId)await db.lessonInstance.deleteMany({where:{id:historicalId}});if(courseId)await db.course.deleteMany({where:{id:courseId}});await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.$disconnect());
