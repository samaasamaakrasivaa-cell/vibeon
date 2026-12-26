// Run only as an agent-lab scenario after its ordinary teacher/student logins.
const assert = require("node:assert/strict");
module.exports = async ({teacher, student, lessonId}) => {
  const {PrismaClient} = require("node:module").createRequire("/app/package.json")("@prisma/client");
  const db = new PrismaClient();
  try {
    const l = await db.lessonInstance.findUniqueOrThrow({where:{id:lessonId}});
    const templateId = l.templateId;
    const card = await db.task.create({data:{templateId, section:"lesson", type:"gap", title:"Editable card", content:"A [cat]."}});
    const prior = await db.answer.create({data:{taskId:card.id,lessonInstanceId:lessonId,studentId:l.studentId,
      status:"REVIEWED", attempts:2, payload:{ans:{0:"cat"}},teacherReview:{ok:true},shownToStudent:true}});
    const button = (scope,name) => scope.getByRole("button",{name,exact:true}).first();
    const url="/class/"+lessonId+"?tab=lesson&err=0";
    const target = page=>page.locator("#task-"+card.id);
    await Promise.all([teacher.goto(url),student.goto(url)]);
    await target(student).waitFor();
    await button(target(teacher),"Другие действия задания").click();
    await button(target(teacher),"Удалить").click();
    await target(student).waitFor({state:"detached"});
    await button(teacher,"Отменить").click();
    await target(student).waitFor();
    await teacher.goto("/builder/"+templateId);
    const title=teacher.getByText(card.title,{exact:true}).first();
    await title.waitFor();
    await button(teacher,"Удалить").click();
    await title.waitFor({state:"hidden"});
    await button(teacher,"Отменить").waitFor();
    await teacher.evaluate(()=>{
      const input=document.createElement("textarea");
      document.body.appendChild(input);
      input.focus();
    });
    await teacher.keyboard.press("Control+z");
    await teacher.evaluate(()=>document.activeElement.remove());
    await button(teacher,"Отменить удаление").waitFor({timeout:40000});
    await teacher.keyboard.press("Meta+z");
    await title.waitFor();
    await target(student).waitFor();
    const restored=await db.task.findUniqueOrThrow({where:{id:card.id}});
    assert.deepEqual({...restored,options:{}},card);
    const after=await db.answer.findUniqueOrThrow({where:{id:prior.id}});
    const stable=({lessonMs,hwMs,updatedAt,...rest})=>rest;
    assert.deepEqual(stable(after),stable(prior));
  } finally {await db.$disconnect();}
};
