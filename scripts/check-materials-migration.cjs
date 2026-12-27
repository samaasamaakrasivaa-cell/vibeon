// Run before/after deploying 20261227190000 to a dedicated synthetic database.
const assert = require("node:assert/strict");
const {PrismaClient} = require("@prisma/client");
const db = new PrismaClient();
async function run() {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname,"127.0.0.1");
  assert.equal(url.pathname,"/materials_migration_test");
  const teacherId="fixture", studentId="learner", groupId="source";
  if(process.argv[2]==="seed"){
    assert.equal(await db.user.count(),0);
    await db.user.create({data:{id:teacherId,name:"Teacher",email:"fixture@example.invalid",role:"TEACHER",teacherProfile:{create:{}}}});
    await db.student.createMany({data:[studentId,"late","member"].map(id=>({id,name:id,teacherId}))});
    await db.group.create({data:{id:groupId,teacherId,title:"A",members:{create:[{studentId:"late"},{studentId:"member"}]}}});
    const titles=["past","next","switched","done","missed","group","unused","homework"];
    await db.course.create({data:{teacherId,title:"A",units:{create:{title:"One",lessons:{create:titles.map(id=>({id,title:id}))}}}}});
    const past=new Date(Date.now()-100000);
    await db.lessonInstance.createMany({data:[
      {id:"old",templateId:"past",studentId,teacherId,status:"DONE",startsAt:past},
      {id:"new",templateId:"next",studentId,teacherId,startsAt:new Date(Date.now()+86400000)},
      {id:"miss",templateId:"missed",studentId,teacherId,status:"MISSED",startsAt:past},
      {id:"g1",templateId:"group",studentId,teacherId,groupId,slotId:"slot",startsAt:past,live:{templatePinnedAt:12345}},
      {id:"g2",templateId:"unused",studentId:"member",teacherId,groupId,slotId:"slot",startsAt:past},
    ]});
    await db.lessonProgress.createMany({data:[
      {owner:"s:"+studentId,templateId:"done",state:"done"},{owner:"g:"+groupId,templateId:"group",state:"paused"}]});
    await db.task.createMany({data:["switched","homework","unused"].map(id=>({id,templateId:id,title:id,type:"gap",section:id==="homework"?"homework":"lesson"}))});
    await db.answer.createMany({data:["switched","homework","unused"].map(taskId=>({
      lessonInstanceId:"old",studentId,taskId,lessonMs:100,payload:taskId==="unused"?{}:{val:{0:"saved"}}}))});
    await db.homework.create({data:{lessonInstanceId:"old",taskIds:["homework"]}});
    return;
  }
  const rows=await db.materialAccess.findMany();
  assert.deepEqual(rows.map(r=>[r.studentId,r.templateId,r.progress]).sort(),[
    [studentId,"done","done"],[studentId,"group","paused"],[studentId,"past",null],
    [studentId,"switched",null],["member","group","paused"],
  ].sort());
  assert.deepEqual((await db.homework.findFirstOrThrow()).taskIds,["homework"]);
  assert.equal(await db.answer.count(),3);
  assert.deepEqual((await db.answer.findFirstOrThrow({where:{taskId:"switched"}})).payload,{val:{0:"saved"}});
  console.log("PASS historical access, group host and late join, no future or empty answers, homework retained");
}
run().finally(()=>db.$disconnect());
