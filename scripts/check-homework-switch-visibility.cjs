const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const { chromium } = require("playwright");
const db = new PrismaClient();
const baseURL = "http://127.0.0.1:3394";
const days = n => new Date(Date.now() + n * 86400000);
const oldIssue = days(-7).toISOString();
const dayFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Moscow" });
const row = (id, issuedAt, ids, day = dayFormat.format(new Date(issuedAt))) => ({ id, issuedAt, taskIds: ids, day });
async function main() {
  const local = new URL(process.env.DATABASE_URL);
  assert.equal(local.hostname, "127.0.0.1");
  assert.equal(local.pathname, "/homework_synthetic");
  assert.equal(process.env.BILLING_SCHEDULER, "off");
  assert.equal(process.env.AI_PROVIDER, "mock");
  assert.equal(process.env.SMTP_HOST, "");
  assert.equal(process.env.TELEGRAM_BOT_TOKEN, "");
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, headless: true, args: ["--no-sandbox"] });
  const errors = [], userIds = [];
  let teacherId;
  async function user(name, teacher = false, narrow = false) {
    const token = randomUUID();
    const u = await db.user.create({ data: {
      name, email: randomUUID()+"@example.test", role: teacher ? "TEACHER" : "STUDENT", lang: "RU",
      timezone: "Europe/Moscow",
      sessions: { create: { tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: days(1) } },
      ...(teacher ? { teacherProfile: { create: { trialUntil: days(5) } } } : {})
    } });
    userIds.push(u.id);
    const ctx = await browser.newContext({ baseURL, viewport: { width: narrow ? 390 : 1440, height: 900 } });
    await ctx.addCookies([{ name:"vo_session", value:token, url:baseURL }]);
    await ctx.route("**/*", r => new URL(r.request().url()).origin === baseURL ? r.continue() : r.abort());
    const page = await ctx.newPage(); page.setDefaultTimeout(15000);
    page.on("pageerror", e=>errors.push(e.name));
    return { user: u, page };
  }
  async function open(p,id) {
    const res = await p.goto("/class/"+id+"?tab=homework&err=0");
    assert.equal(res.status(),200);
    await p.locator("main").first().waitFor();
  }
  async function act(p,id,data) {
    const res = await p.request.post("/api/class/"+id+"/act",{ data });
    assert.equal(res.status(),200, data.type+" status "+res.status());
    assert.equal((await res.json()).ok,true);
  }
  const taskVisible = (page,id) => page.locator("#task-"+id).waitFor({state:"visible"});
  const taskAbsent = async (page,id) => assert.equal(await page.locator("#task-"+id).count(),0);
  const state = id => db.lessonInstance.findUniqueOrThrow({where:{id},include:{homework:true,answers:true}});
  try {
    const tutor = await user("Synthetic Tutor",true); teacherId = tutor.user.id;
    const pupil = await user("Synthetic Learner",false,true), peer = await user("Synthetic Peer");
    const a = await db.student.create({data:{teacherId,userId:pupil.user.id,name:"Learner",status:"ACTIVE"}});
    const b = await db.student.create({data:{teacherId,userId:peer.user.id,name:"Peer",status:"ACTIVE"}});
    const c = await db.course.create({data:{teacherId,title:"Synthetic course"}});
    const unit = await db.unit.create({data:{courseId:c.id,title:"Synthetic unit"}});
    const template = title => db.lessonTemplate.create({data:{unitId:unit.id,title}});
    const A = await template("Original homework topic"), B = await template("Replacement topic"), C = await template("Another past topic");
    async function task(t,title,extra={}) { return db.task.create({data:{templateId:t.id,title,type:"gap",content:"Try [one].",section:"homework",...extra}}); }
    const first = await task(A,"Old unfinished"), answered = await task(A,"Old reviewed", {order:1});
    const withdrawn = await task(A,"Withdrawn old",{order:2}), hidden = await task(A,"Hidden old",{hidden:true}), privateCard = await task(A,"Private old",{options:{teacherOnly:true}});
    const newer = await task(B,"New prepared"), pastTask = await task(C,"Past separate exercise");
    const original = await db.lessonInstance.create({data:{teacherId,studentId:a.id,templateId:A.id,startsAt:days(-7),status:"DONE",
      homework:{create:{manual:false,taskIds:[],removedTaskIds:[withdrawn.id]}},
      live:{homeworkBatchesV1:[row(oldIssue,oldIssue,[first.id,answered.id])]},
      answers:{create:{studentId:a.id,taskId:answered.id,payload:{val:{"0":"one"},checked:true},status:"REVIEWED",teacherReview:{ok:true,comment:"Synthetic retained"},shownToStudent:true}}
    }});
    const past = await db.lessonInstance.create({data:{teacherId,studentId:a.id,templateId:C.id,startsAt:days(-14),status:"DONE",
      homework:{create:{taskIds:[pastTask.id]}}}});
    const empty = await db.lessonInstance.create({data:{teacherId,studentId:a.id,templateId:B.id,startsAt:days(1),status:"PLANNED"}});
    // Empty current homework must still show prior work directly, including on mobile.
    await open(pupil.page,empty.id);
    const outstanding = pupil.page.getByRole("navigation",{name:"Незавершённые домашние задания",exact:true});
    await outstanding.waitFor();
    await outstanding.locator('a[href*="'+original.id+'"]').click();
    await pupil.page.waitForURL("**/class/"+original.id+"?**");
    await taskVisible(pupil.page,first.id);
    await taskAbsent(pupil.page,withdrawn.id);
    const before = await state(original.id);
    // Fail an actual autosave once. The retained draft must retry after the
    // teacher switches material, without leaving the homework tab.
    let rejectOnce = true;
    await pupil.page.route("**/api/class/*/act", async route => {
      const body = route.request().postDataJSON();
      if (rejectOnce && body?.type === "answer" && body.taskId === first.id && body.key === "val") {
        rejectOnce = false;
        return route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({ok:false,error:"synthetic"})});
      }
      return route.continue();
    });
    const failure = pupil.page.waitForResponse(r => r.url().endsWith("/act") && r.status()===503);
    await pupil.page.locator("#task-"+first.id+" .tk-gapw input").first().fill("unfinished draft");
    await failure;
    // Real template-switch endpoint, not a direct templateId database update.
    await open(tutor.page,original.id);
    await act(tutor.page,original.id,{type:"template",templateId:B.id,prev:"done"});
    await pupil.page.locator("main").getByText(/Домашнее задание от/).first().waitFor();
    await taskVisible(pupil.page,first.id);
    await taskVisible(pupil.page,answered.id);
    assert.equal(await pupil.page.locator("#task-"+first.id+" .tk-gapw input").first().inputValue(),"unfinished draft");
    for (let i=0;i<60;i++) {
      const after = await state(original.id);
      if (after.answers.some(answer=>answer.taskId===first.id && JSON.stringify(answer.payload).includes("unfinished draft"))) break;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    await taskAbsent(pupil.page,newer.id);
    await taskAbsent(pupil.page,privateCard.id);
    await taskAbsent(pupil.page,withdrawn.id);
    assert(await pupil.page.getByText("Original homework topic",{exact:true}).first().isVisible());
    const switched = await state(original.id);
    assert.deepEqual(switched.answers.find(answer=>answer.taskId===answered.id),before.answers[0]);
    assert(switched.answers.some(answer=>answer.taskId===first.id && JSON.stringify(answer.payload).includes("unfinished draft")));
    assert.equal(switched.homework.manual,true);
    assert.deepEqual(new Set(switched.homework.taskIds),new Set([first.id,answered.id]));
    assert.deepEqual(switched.homework.removedTaskIds,before.homework.removedTaskIds);
    assert.equal(switched.live.homeworkBatchesV1[0].id,oldIssue);
    // Add a new dated issue to the same classroom. The old date and source remain.
    await act(tutor.page,original.id,{type:"hw",ids:[newer.id],on:true});
    await open(tutor.page,original.id);
    await taskVisible(tutor.page,first.id);
    await taskVisible(tutor.page,newer.id);
    await taskVisible(pupil.page,newer.id);
    await taskVisible(pupil.page,first.id);
    const two = await state(original.id);
    assert.equal(two.live.homeworkBatchesV1.length,2);
    assert.deepEqual(two.live.homeworkBatchesV1[0].taskIds,[newer.id]);
    assert.deepEqual(two.live.homeworkBatchesV1[1].taskIds,[first.id,answered.id]);
    assert.deepEqual(two.answers.find(answer=>answer.taskId===answered.id),before.answers[0]);
    await pupil.page.getByText("Original homework topic",{exact:true}).first().waitFor();
    await pupil.page.getByText("Replacement topic",{exact:true}).first().waitFor();
    await pupil.page.goto("/student");
    const batchNav = pupil.page.locator('[aria-label="Домашние задания по датам"]');
    await batchNav.getByText("Original homework topic",{exact:false}).first().waitFor();
    await batchNav.getByText("Replacement topic",{exact:false}).first().waitFor();
    assert.equal(await batchNav.locator('a[href*="'+original.id+'"]').count(),2);
    await batchNav.getByText("Original homework topic",{exact:false}).first().click();
    await pupil.page.waitForURL("**/class/"+original.id+"?**");
    await taskVisible(pupil.page,first.id);

    // A further template switch and a second issue today must not merge today's two materials.
    await act(tutor.page,original.id,{type:"template",templateId:C.id});
    await act(tutor.page,original.id,{type:"hw",ids:[pastTask.id],on:true});
    const three = await state(original.id);
    assert.equal(three.live.homeworkBatchesV1.length,3);
    assert.deepEqual(three.live.homeworkBatchesV1[0].taskIds,[pastTask.id]);
    assert.deepEqual(three.live.homeworkBatchesV1[1].taskIds,[newer.id]);
    assert.deepEqual(three.answers.find(answer=>answer.taskId===answered.id),before.answers[0]);
    // Recovery, not just prevention: the pre-fix data already points at B,
    // with an explicit old task and an archived earlier issue. No switch or
    // repair mutation is performed before the learner opens the dashboard.
    const existing = await db.lessonInstance.create({data:{teacherId,studentId:a.id,templateId:B.id,startsAt:days(-3),status:"DONE",
      homework:{create:{manual:true,taskIds:[first.id],removedTaskIds:[withdrawn.id]}},
      live:{homeworkBatchesV1:[row(oldIssue,oldIssue,[first.id,withdrawn.id])]}}});
    const fresh = await pupil.page.context().newPage();
    await fresh.goto("/student");
    const recovered = fresh.locator('#my-homework a[href*="'+existing.id+'"]').first();
    // More than three assignments can be collapsed by the dashboard.
    if (!(await recovered.isVisible())) await fresh.locator("#my-homework details.study-more summary").click();
    await recovered.waitFor();
    assert((await recovered.innerText()).includes("Original homework topic"));
    await recovered.click();
    await fresh.waitForURL("**/class/"+existing.id+"?**");
    await taskVisible(fresh,first.id);
    await taskAbsent(fresh,withdrawn.id);
    await taskAbsent(fresh,newer.id);
    const saved = fresh.waitForResponse(r=>r.url().endsWith("/act") && r.request().postDataJSON().type==="answer" && r.request().postDataJSON().taskId===first.id);
    await fresh.locator("#task-"+first.id+" .tk-gapw input").first().fill("one");
    assert.equal((await saved).status(),200);
    assert((await state(existing.id)).answers.some(answer=>JSON.stringify(answer.payload).includes("one")));
    assert.equal((await state(existing.id)).templateId,B.id);
    await fresh.close();
    // Independent assignments when a group changes its shared material.
    const group = await db.group.create({data:{teacherId,title:"Synthetic group"}});
    const slotId = randomUUID();
    const setup = (studentId,manual,taskIds) => db.lessonInstance.create({data:{
      teacherId,studentId,groupId:group.id,slotId,templateId:A.id,startsAt:days(-2),status:"DONE",
      homework:{create:{manual,taskIds,removedTaskIds:manual?[]:[withdrawn.id]}}
    }});
    const ga=await setup(a.id,false,[]), gb=await setup(b.id,true,[withdrawn.id]);
    await act(tutor.page,ga.id,{type:"template",templateId:B.id});
    await open(pupil.page,ga.id);
    await taskVisible(pupil.page,first.id);
    await taskAbsent(pupil.page,withdrawn.id);
    await open(peer.page,gb.id);
    await taskVisible(peer.page,withdrawn.id);
    await taskAbsent(peer.page,first.id);
    await taskAbsent(peer.page,newer.id);
    assert.deepEqual((await state(gb.id)).homework.taskIds,[withdrawn.id]);
    assert.deepEqual((await state(ga.id)).homework.taskIds.sort(),[first.id,answered.id].sort());
    assert.equal((await peer.page.request.get("/class/"+original.id+"?tab=homework")).status(),404);
    assert.equal(await db.delivery.count(),0);
    assert.deepEqual(errors,[]);
    console.log("PASS: empty new lesson, old task access, retained draft across live switch, exact legacy snapshot, preserved review, dated source grouping, student dashboard, group isolation, no Delivery");
  } finally {
    await browser.close();
    if (teacherId) await db.lessonInstance.deleteMany({where:{teacherId}});
    await db.user.deleteMany({where:{id:{in:userIds}}});
  }
}
main().catch(e=>{ console.error(e); process.exitCode=1; }).finally(()=>db.$disconnect());
