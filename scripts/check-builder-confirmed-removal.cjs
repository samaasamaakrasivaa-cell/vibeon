// Run only with a disposable local DB and mock integrations, never production.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { PrismaClient } = require('@prisma/client');
const { randomUUID, createHash } = require('node:crypto');
const db = new PrismaClient();
const base = process.env.BUILDER_TEST_URL || 'http://127.0.0.1:3395';
const sleep = n => new Promise(resolve => setTimeout(resolve, n));
const until = async (fn, msg, ms = 15000) => { const end = Date.now()+ms; while(Date.now()<end) { if(await fn()) return; await sleep(100); } throw Error(msg); };
async function main() {
  assert.equal(new URL(base).hostname,'127.0.0.1'); assert.equal(new URL(process.env.DATABASE_URL).hostname, '127.0.0.1');
  assert.match(new URL(process.env.DATABASE_URL).pathname,/audit|fixture|test/);
  assert.equal(process.env.AI_PROVIDER,'mock'); assert.equal(process.env.BILLING_SCHEDULER,'off');
  assert(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_BIN,headless:true,args:['--no-sandbox','--disable-background-networking']});
  try {
    async function user(name, teacher=false) {
      const token=randomUUID();
      const u=await db.user.create({data:{name,email:randomUUID()+'@example.test',lang:'RU',role:teacher?'TEACHER':'STUDENT',sessions:{create:{tokenHash:createHash('sha256').update(token).digest('hex'),expiresAt:new Date(Date.now()+86400000)}},...(teacher?{teacherProfile:{create:{trialUntil:new Date(Date.now()+86400000)}}}:{})}});
      const ctx=await browser.newContext({baseURL:base,viewport:{width:1420,height:900},locale:'ru-RU'});
      await ctx.addCookies([{name:'vo_session',value:token,url:base},{name:'lang',value:'ru',url:base}]);
      await ctx.route('**/*',route=>{
        const request=route.request(), url=new URL(request.url());
        if(url.origin!==base)return route.abort();
        // Navigation flushes elapsed time into the very rows compared below.
        // Keep the snapshot deterministic without suppressing any material or answer writes.
        if(url.pathname.endsWith('/act') && request.method()==='POST' && request.postDataJSON()?.type==='tick')
          return route.fulfill({json:{ok:true}});
        return route.continue();
      });
      return {id:u.id,ctx};
    }
    const teacher=await user('Synthetic teacher',true), pupil=await user('Synthetic learner'), other=await user('Other learner');
    const A=await db.student.create({data:{teacherId:teacher.id,userId:pupil.id,name:'Synthetic learner',status:'ACTIVE'}});
    const B=await db.student.create({data:{teacherId:teacher.id,userId:other.id,name:'Other learner',status:'ACTIVE'}});
    const course=await db.course.create({data:{teacherId:teacher.id,title:'Synthetic course'}}),unit=await db.unit.create({data:{courseId:course.id,title:'Unit'}});
    const L=await db.lessonTemplate.create({data:{unitId:unit.id,title:'Archive UI fixture',sections:[{id:'a',title:'Wrong section'},{id:'b',title:'Keep section'}]}});
    const mk=(title,content,rubricId='a',type='gap',options={})=>db.task.create({data:{templateId:L.id,section:'lesson',rubricId,type,title,content,options}});
    const assigned=await mk('Assigned example','Answer [alpha].');
    const unassigned=await mk('Ordinary past work','Remember [beta].');
    const keep=await mk('Good material','Keep [gamma].','b');
    const hidden=await mk('Teacher-only removed','private instruction','a','text',{teacherOnly:true});
    const instance=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:A.id,templateId:L.id,startsAt:new Date(),status:'PLANNED'}});
    const next=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:B.id,templateId:L.id,startsAt:new Date(),status:'PLANNED'}});
    const answer=await db.answer.create({data:{lessonInstanceId:instance.id,studentId:A.id,taskId:assigned.id,payload:{ans:{0:'alpha'},checked:true},status:'REVIEWED',teacherReview:{ok:true,comment:'Preserved feedback'},shownToStudent:true}});
    const historic=await db.answer.create({data:{lessonInstanceId:instance.id,studentId:A.id,taskId:unassigned.id,payload:{ans:{0:'beta'}},status:'DRAFT'}});
    const hw=await db.homework.create({data:{lessonInstanceId:instance.id,taskIds:[assigned.id],extraTaskIds:[],wordTraining:[]}});
    const builder=await teacher.ctx.newPage(),t=await teacher.ctx.newPage(),p=await pupil.ctx.newPage(),q=await other.ctx.newPage();
    const errors=[]; for (const page of [builder,t,p,q]) { page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000); }
    // Timing pings are independent and legitimately change updatedAt/durations.
    // Freeze them only in this test so the complete Answer rows can be compared.
    for (const page of [p,q]) await page.route(/\/api\/class\/[^/]+\/act$/, route => {
      if (route.request().method()==='POST' && route.request().postDataJSON()?.type==='tick')
        return route.fulfill({ json: { ok: true } });
      return route.fallback();
    });
    const go=async(page,path)=>{let response=await page.goto(path,{waitUntil:'domcontentloaded'});assert.equal(response.status(),200);};
    const card=(page,id)=>page.locator('#task-'+id);
    await go(builder,'/builder/'+L.id); await go(t,'/class/'+instance.id+'?tab=lesson');await go(p,'/class/'+instance.id+'?tab=lesson');
    await card(p,unassigned.id).waitFor(); await card(t,unassigned.id).waitFor();
    const d=()=>builder.locator('dialog[open]:visible');
    await builder.getByRole('button',{name:'Удалить секцию',exact:true}).click();
    await d().getByText(/сохранённые ответы/).waitFor();
    await d().getByRole('button',{name:'Отмена',exact:true}).click();
    assert.equal((await db.task.findUniqueOrThrow({where:{id:assigned.id}})).section,'lesson');
    await builder.getByRole('button',{name:'Удалить секцию',exact:true}).click();
    await d().getByRole('button',{name:'Удалить секцию и задания',exact:true}).click();
    await until(async()=> (await db.task.findUniqueOrThrow({where:{id:assigned.id}})).section==='archived:lesson','archive wait');
    await d().waitFor({state:'hidden'});
    await builder.getByText('Keep section',{exact:true}).first().waitFor();
    assert.equal(await builder.getByText('Wrong section',{exact:true}).count(),0);
    await card(t,keep.id).waitFor(); await card(p,keep.id).waitFor();
    assert.equal(await card(p,assigned.id).count(),0);
    const summary=p.getByText(/Удалённый материал · сохранённые ответы/);
    await summary.waitFor(); await summary.click();
    await p.getByText('Ordinary past work',{exact:true}).waitFor();
    assert.equal(await p.getByText('Teacher-only removed',{exact:true}).count(),0);
    assert.equal(await p.getByText('Assigned example',{exact:true}).count(),0);
    assert.equal(await p.getByText('beta',{exact:true}).count() + await p.locator('fieldset input:disabled').count() > 0,true);
    console.log('PASS cancel and confirm section removal; both live roles refresh; read-only history visible');
    await go(q,'/class/'+next.id+'?tab=lesson'); await card(q,keep.id).waitFor();
    assert.equal(await q.getByText(/Удалённый материал · сохранённые ответы/).count(),0);
    assert.equal(await q.getByText('Ordinary past work',{exact:true}).count(),0);
    await go(t,'/class/'+instance.id+'?tab=homework'); await go(p,'/class/'+instance.id+'?tab=homework');
    await card(t,assigned.id).waitFor();await card(p,assigned.id).waitFor();
    assert.deepEqual(await db.answer.findUniqueOrThrow({where:{id:answer.id}}),answer);
    assert.deepEqual(await db.answer.findUniqueOrThrow({where:{id:historic.id}}),historic);
    assert.deepEqual(await db.homework.findUniqueOrThrow({where:{id:hw.id}}),hw);
    const rejected=await q.request.post(base+'/api/class/'+next.id+'/act',{data:{type:'answer',taskId:assigned.id,key:'ans',value:{0:'wrong'}}});
    assert(rejected.status()>=400);
    assert.equal(await db.answer.count({where:{lessonInstanceId:next.id,taskId:assigned.id}}),0);
    console.log('PASS old homework remains open on both roles; other student cannot see or write archive; records unchanged');
    await go(builder,'/builder/'+L.id); await card(builder,keep.id).count();
    await builder.getByRole('button',{name:'Удалить',exact:true}).first().click();
    await d().getByRole('button',{name:'Удалить задание',exact:true}).click();
    await d().waitFor({state:'hidden'});
    await until(async()=> await builder.getByText(keep.title,{exact:true}).count()===0,'card did not disappear');
    console.log('PASS delete a single exercise through confirmation');
    const moveTemplate=await db.lessonTemplate.create({data:{unitId:unit.id,title:'Move fixture',sections:[{id:'a',title:'Move source'},{id:'b',title:'Move destination'}]}});
    const moving=await db.task.create({data:{templateId:moveTemplate.id,type:'gap',title:'Keep this exercise',content:'Retain [me].',rubricId:'a',section:'lesson'}});
    const moveLesson=await db.lessonInstance.create({data:{teacherId:teacher.id,studentId:A.id,templateId:moveTemplate.id,startsAt:new Date(),status:'DONE'}});
    const moveAnswer=await db.answer.create({data:{lessonInstanceId:moveLesson.id,studentId:A.id,taskId:moving.id,payload:{ans:{0:'me'}}}});
    await go(builder,'/builder/'+moveTemplate.id);
    await builder.getByRole('button',{name:'Удалить секцию',exact:true}).click();
    await d().getByRole('button',{name:'Удалить секцию, перенести задания',exact:true}).click();
    await d().waitFor({state:'hidden'});
    await builder.getByText('Keep this exercise',{exact:true}).waitFor();
    assert.deepEqual(await db.task.findUniqueOrThrow({where:{id:moving.id}}),{...moving,rubricId:'b'});
    assert.deepEqual(await db.answer.findUniqueOrThrow({where:{id:moveAnswer.id}}),moveAnswer);
    console.log('PASS remove only section; used exercise and saved answer remain');
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
}
main().catch(e=>{ console.error(e.stack);process.exitCode=1; }).finally(()=>db.$disconnect());
