import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import {
  assignmentOverrides, bindPreparedPriorities, priorityAllowed, priorityOf, recordAssignment, recordPriorities,
  type Priority,
} from "../src/lib/class/homework-priority";
import { changeHomeworkPriority, prioritySnapshot } from "../src/lib/class/homework-priority-server";
import { changes, priorityState } from "../src/lib/homework-priority";
import { changePriorities } from "../src/lib/homework-priority-server";
import { readWritingWork, writingLiveKey } from "../src/lib/homework-writing";

// 06-01/02. Run only on an isolated local database with integrations disabled.
async function main() {
  const url = new URL(process.env.DATABASE_URL!);
  assert(["localhost", "127.0.0.1"].includes(url.hostname));
  const tag = randomUUID();
  const teacher = await db.user.create({ data: { name: "Synthetic", email: tag+"@example.invalid", role: "TEACHER", teacherProfile: { create: {} } } });
  const student = await db.user.create({ data:{ name:"Synthetic", email:"pupil-"+tag+"@example.invalid", role:"STUDENT" } });
  let examKey: string | undefined;
  try {
    const course = await db.course.create({ data: { title: "Test", teacherId: teacher.id } });
    const unit = await db.unit.create({ data: { title: "Test", courseId: course.id } });
    const template = await db.lessonTemplate.create({ data: { title: "Test", unitId: unit.id } });
    const templateId = template.id;
    const task = (type: string, content: string, hidden=false) => db.task.create({ data: { title: type, type, content, templateId, hidden, section: "homework" } });
    const [a,b,c,exam,hidden] = await Promise.all([task("gap","I [am] ready"),task("translate","A → X"),
      task("wordset","word — practice"),task("essay","Write a summary"), task("gap","[x]",true)]);
    assert(priorityAllowed(a));
    assert(!priorityAllowed(c));
    assert(!priorityAllowed({ ...a, options:{ teacherOnly:true } }));
    assert(!priorityAllowed({ ...a, options:{ checkpointAudio:[] } }));
    examKey = `ege38-condition:v1:${teacher.id}:${templateId}:${exam.id}`;
    await db.aiCache.create({ data: { key: examKey, value: {} } });
    const rows = await Promise.all(["A","B"].map(async name => {
      const pupil = await db.student.create({ data: { name, teacherId:teacher.id, status:"ACTIVE", userId:name==="A" ? student.id : null } });
      return db.lessonInstance.create({ data: { teacherId:teacher.id, templateId, studentId:pupil.id, slotId:tag,
        startsAt:new Date(), live:{ [writingLiveKey]:{ version:7, exercises:{}, bookmarks:[b.id] } },
      } });
    }));
    const first = rows[0], second = rows[1];
    const current = async () => db.lessonInstance.findMany({ where:{ teacherId:teacher.id, slotId:tag }, include:{homework:true} });
    const versions = async () => Object.fromEntries((await current()).map(row=>[row.id,
      prioritySnapshot(row.live,row.homework,row.templateId,row.studentId).version]));
    const command = async (priority: Priority, extra: Record<string,unknown> = {}) => ({
      type:"hwGroupPriority", taskIds:[a.id], priority, versions:await versions(), ...extra,
    });
    const change = async (body:unknown) => (await changeHomeworkPriority(first.id,teacher,body)).status;
    const values = async () => {
      const all = await current();
      return rows.map(({id}) => priorityOf(all.find(row=>row.id === id)!.live,a.id));
    };
    assert.deepEqual(await values(),["essential","essential"]);
    const stale = await command("recommended");
    assert.equal((await changeHomeworkPriority(first.id,{ ...teacher,role:"STUDENT" },stale)).status,403);
    assert.equal((await changeHomeworkPriority(first.id,{ ...teacher,id:tag },stale)).status,403);
    assert.equal(await change(await command("extra",{ recipient:tag })),403);
    for (const blocked of [c,exam,hidden])
      assert.equal(await change(await command("extra",{ taskIds:[a.id,blocked.id] })),400);
    assert.deepEqual(await values(),["essential","essential"]);
    const flag = process.env.HOMEWORK_PRIORITY_READ_ONLY;
    try {
      process.env.HOMEWORK_PRIORITY_READ_ONLY = "1";
      assert.equal(await change(stale),403);
    } finally {
      if (flag === undefined) delete process.env.HOMEWORK_PRIORITY_READ_ONLY;
      else process.env.HOMEWORK_PRIORITY_READ_ONLY = flag;
    }
    await db.course.update({where:{id:course.id},data:{category:"exams"}});
    assert.equal(await change(stale),400);
    await db.course.update({where:{id:course.id},data:{category:course.category}});
    assert.equal(await change(await command("extra",{ recipient:first.studentId })),200);
    assert.equal(await change(stale),409);
    assert.deepEqual(await values(),["extra","essential"]);
    assert.equal(await change(await command("recommended",{ taskIds:[a.id,b.id] })),200);
    assert.deepEqual(await values(),["extra","recommended"]);
    for (const row of await current()) {
      assert(!row.homework);
      assert.equal(priorityOf(row.live,b.id),"recommended");
      assert.deepEqual(readWritingWork(row.live).bookmarks,[b.id]);
      assert.equal(readWritingWork(row.live).version,7);
    }

    const beforeIssue = await command("essential",{includePersonal:true});
    const dueAt = new Date(Date.now() - 86400000);
    for (const row of rows) await db.homework.create({ data:{lessonInstanceId:row.id,taskIds:[a.id,b.id],manual:true,dueAt} });
    const answer = await db.answer.create({ data:{
      lessonInstanceId:first.id, studentId:first.studentId!, taskId:a.id, status:"AUTO_CHECKED", payload:{checked:true},
    } });
    assert.equal(await change(beforeIssue),409);
    assert.equal(await change(await command("essential",{includePersonal:true})),200);
    assert.deepEqual(await values(),["essential","essential"]);
    for (const row of await current()) {
      const state = priorityState(row.live,a.id,0);
      assert((state.at ?? 0) > +dueAt);
      assert.equal(state.due,null);
      assert.equal(row.homework?.dueAt?.getTime(),+dueAt);
      assert.deepEqual(row.homework?.taskIds,[a.id,b.id]);
    }
    assert.deepEqual(await db.answer.findUnique({where:{id:answer.id}}),answer);
    assert.deepEqual(await db.task.findUnique({where:{id:a.id}}),a);

    // A personal edit by the shared 07 action invalidates stale group requests
    // and stays intact on the next default group action.
    const staleGroup = await command("extra");
    const before = (await current()).find(row=>row.id === first.id)!;
    const version = priorityState(before.live,b.id,0).version;
    assert(await changePriorities(first.id,teacher,[{id:b.id,batch:"legacy",generation:0,version}],"extra"));
    assert.equal(await change(staleGroup),409);
    assert.equal(await change(await command("essential",{taskIds:[b.id]})),200);
    for (const row of await current()) {
      assert.equal(priorityOf(row.live,b.id),row.id === first.id ? "extra" : "essential");
    }
    const notice = await db.notification.create({data:{
      userId:student.id, kind:"hw_due", title:"Test", link:"/class/"+first.id+"?tab=homework#task-"+a.id,
      deliveries:{create:{userId:student.id,text:"Test",channel:"email",to:"test@example.invalid",status:"pending"}},
    }});
    const collision = await command("recommended");
    const statuses = await Promise.all([change(collision),change({...collision,priority:"extra"})]);
    assert.deepEqual(statuses.sort(),[200,409]);
    const retired = await db.notification.findUniqueOrThrow({where:{id:notice.id},include:{deliveries:true}});
    assert.equal(retired.kind,"hw_retired");
    assert.equal(retired.deliveries[0].status,"cancelled");
    const after = await values();
    assert.equal(after[0],after[1]);
    const beforeCancellation = await command("essential");
    await db.lessonInstance.update({where:{id:second.id},data:{status:"CANCELLED"}});
    assert.equal(await change(beforeCancellation),409);
    assert.deepEqual(await values(),after);

    const approved = { [writingLiveKey]:{ version:1, exercises:{}, ege38Approvals:{ [exam.id+":source:draft:uuid"]:{} } } };
    assert.deepEqual(prioritySnapshot(approved,null,templateId,first.studentId).locked,[exam.id]);
    const legacy = {homeworkBatchesV1:[{id:"old",taskIds:[a.id]}]};
    assert.equal(assignmentOverrides(legacy,null,templateId)[a.id],false);
    const personal = recordAssignment(legacy,[a.id],true,true);
    assert.equal(assignmentOverrides(personal,null,templateId)[a.id],true);
    const shared = recordAssignment(personal,[a.id],false,false);
    assert.equal(assignmentOverrides(shared,null,templateId)[a.id],undefined);
    const previous = recordPriorities(shared,new Map([[a.id,"prepared"]]),"extra",true,null,Date.now());
    const bound = bindPreparedPriorities(previous,[a.id],new Date(Date.now()+3600000));
    assert.equal(changes(bound)[a.id+":0"].at(-1)?.batch,"old");
    assert.equal(priorityOf(bound,a.id),"extra");
    assert(prioritySnapshot(bound,null,templateId,first.studentId).personal.includes(a.id));
    const renewed = { ...(bound as object), [writingLiveKey]:{...readWritingWork(bound),history:{[a.id]:[{}]}} };
    assert.equal(priorityOf(renewed,a.id),"essential");
    console.log("06-01/02 priority rights, group exceptions, atomicity, protected formats and preservation passed");
  } finally {
    if (examKey) await db.aiCache.deleteMany({where:{key:examKey}});
    await db.user.deleteMany({where:{id:{in:[teacher.id,student.id]}}});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>db.$disconnect());
