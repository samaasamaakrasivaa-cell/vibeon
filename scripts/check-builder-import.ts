import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { importLessonTasks, importBookTasks } from "../src/lib/teacher/builder-import";
import { inspectLessonImport, parseImport, type ImpTask } from "../src/lib/tasks/import-json";
import { validateBuilderTask } from "../src/lib/tasks/builder-validation";
import { validateImportTask } from "../src/lib/tasks/builder-import-validation";
import { parseAttachedJson } from "../src/lib/tasks/exercise-attachment";

const url = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) &&
  (url.pathname === "/builder_import_test" || (process.env.GITHUB_ACTIONS === "true" && url.href === "postgresql://vibeon:vibeon@localhost:5432/vibeon")), "Use disposable local PostgreSQL");
assert.equal(process.env.BILLING_SCHEDULER,"off");
const card = (partial: Partial<ImpTask> = {}): ImpTask => ({ type:"test",title:"Choose",content:"2+2?\n3\n4*",...partial });
const decode = (tasks: unknown[]) => parseImport(JSON.stringify({tasks}))!.units[0].lessons[0].tasks;

async function main(){
  assert.equal(validateBuilderTask("test","2+2?\n3\n4").ok,false);
  assert.deepEqual(validateBuilderTask("test","2+2?\n3\n*4"),{ok:true,content:"2+2?\n3\n4*"});
  assert.deepEqual(decode([card({content:"2+2?\n3\n*4"})])[0].content,parseAttachedJson(JSON.stringify(card({ content:"2+2?\n3\n*4" })))!.draft!.content);
  assert.equal(validateBuilderTask("test","Q\n*a\nb*").ok,false);
  assert.equal(validateBuilderTask("tf","Missing marker").ok,false);
  assert.equal(validateBuilderTask("dropdown","She [a / b].").ok,false);
  assert.equal(validateBuilderTask("dropdown","She [a* / b* / c].").ok,false);
  assert.equal(validateBuilderTask("gap","Visit [—] Italy.").ok,true);
  assert.equal(validateBuilderTask("transform","Original | KEY").ok,false);
  assert.equal(validateBuilderTask("text","x".repeat(50001)).ok,false);
  assert.equal(validateImportTask(card({title:"x".repeat(1501)})).ok,false);
  assert.equal(parseImport(JSON.stringify({tasks:[card()],subtitle:"x".repeat(161)}))!.units[0].lessons[0].meta!.subtitle!.length,161);
  const withEmpty = parseImport(JSON.stringify({units:[{title:"Empty",lessons:[]},{title:"Used",lessons:[{title:"Lesson",tasks:[card(),{...card(),section:"unknown"}]}]}]}))!;
  assert.equal(withEmpty.issues?.length,2);
  assert.equal(withEmpty.units[0].lessons[0].tasks.length,1);
  assert.equal(validateImportTask(card({type:"image",content:""})).ok,false);
  assert.equal(validateImportTask(card({type:"image",content:"",options:{images:[{src:"http://localhost:3000/api/private"}]}})).ok,false);
  const intent = (value:unknown) => {const raw=JSON.stringify(value);return inspectLessonImport(raw,parseImport(raw)!);};
  assert.equal(intent(card())?.mode,"exercises");
  assert.equal(intent([card(),card()])?.mode,"exercises");
  assert.equal(intent({title:"Grammar",tasks:[card({part:"Grammar"})]})?.mode,"section");
  assert.equal(intent({importKind:"section",title:"Grammar",tasks:[card()]})?.mode,"section");
  assert.equal(intent({title:"Lesson",teacher:{notes:"teacher"},tasks:[card()]})?.mode,"lesson");
  assert.equal(intent({importKind:"exercises",tasks:[card({part:"Ignored"})]})?.mode,"exercises");
  assert.equal(intent({importKind:"unknown",tasks:[card()]}),null);
  assert.equal(intent({lessons:[{tasks:[card()]}]})?.multiple,true);
  const marker = randomUUID();
  const a = await db.user.create({data:{name:"Synthetic owner",email:marker+"-a@example.invalid",role:"TEACHER",teacherProfile:{create:{}}}});
  const b = await db.user.create({data:{name:"Synthetic other",email:marker+"-b@example.invalid",role:"TEACHER",teacherProfile:{create:{}}}});
  try {
    const course = await db.course.create({data:{teacherId:a.id,title:"Synthetic course",units:{create:{title:"Unit 1",lessons:{create:{title:"Lesson 1",sections:[{id:"old",title:"Prior"}],teacherInfo:{notes:"ORIGINAL"}}}}}},include:{units:{include:{lessons:true}}}});
    const lesson = course.units[0].lessons[0], unit = course.units[0];
    const old = await db.task.create({data:{templateId:lesson.id,section:"lesson",rubricId:"old",type:"test",title:"Choose",content:"2+2?\n3\n4*",order:0}});
    const replace = (tasks:ImpTask[])=>importLessonTasks({teacherId:a.id,lessonId:lesson.id,section:"lesson",rubricId:"old",tasks,replace:true});
    const append = (tasks:ImpTask[],rubricId="old",at?:number)=>importLessonTasks({teacherId:a.id,lessonId:lesson.id,section:"lesson",rubricId,tasks,at,meta:{teacher:{notes:"OVERWRITE"}}});
    const all = ()=>db.task.findMany({where:{templateId:lesson.id},orderBy:{order:"asc"}});
    assert.equal((await replace([card({content:"Q\nno\nyes"})])).ok,false);
    assert.deepEqual((await all()).map(t=>t.id),[old.id]);
    assert.deepEqual((await db.lessonTemplate.findUniqueOrThrow({where:{id:lesson.id}})).teacherInfo,{notes:"ORIGINAL"});
    const key = "test/"+marker+".png";
    const foreign = "test/"+marker+"-foreign.png";
    await db.upload.createMany({data:[{ownerId:a.id,path:key,name:"own.png",mime:"image/png",size:1},{ownerId:b.id,path:foreign,name:"foreign.png",mime:"image/png",size:1}]});
    assert.equal((await append([card(),card({type:"image",content:"",options:{images:[{src:"/api/files/"+foreign}]}})])).ok,false);
    assert.equal((await replace([card({type:"image",content:"",options:{images:[{src:"https://vibeon.online/api/files/"+foreign}]}})])).ok,false);
    assert.deepEqual((await all()).map(t=>t.id),[old.id]);
    const file = decode([
      {type:"test",title:"Multiple",content:"Pick\na*\nb*\nc",part:"New section",options:{multi:true,split:true}},
      {type:"tf",title:"TF NS",content:"Statement — T",options:{ns:true}},
      {type:"essay",title:"Essay",content:"Write an essay.",options:{limitWords:80,aipre:true,teacherKey:"PRIVATE KEY",help:{vocab:"PRIVATE HELP",hidden:true}},help:{hidden:false}},
      {type:"image",title:"Image",images:[{src:"/api/files/"+key,caption:"Own"}],options:{answer:true,limitWords:80}},
      {type:"note",title:"Teacher",content:"PRIVATE NOTE",options:{teacherOnly:true}},
    ]);
    const result = await replace(file);
    assert.ok(result.ok,JSON.stringify(result)); assert.equal(result.n,5);
    const rows = await all();
    const rubrics = (await db.lessonTemplate.findUniqueOrThrow({where:{id:lesson.id}})).sections as {id:string;title:string}[];
    assert.equal(rubrics.length,1); assert.equal(rubrics[0].title,"New section");
    assert.ok(rows.every(t => t.rubricId===rubrics[0].id));
    const get = (title:string) => rows.find(t=>t.title===title)!;
    assert.deepEqual(get("Multiple").options,{multi:true,split:true});
    assert.deepEqual(get("TF NS").options,{ns:true});
    assert.deepEqual(get("Essay").options,{limitWords:80,aipre:true,teacherKey:"PRIVATE KEY",help:{vocab:"PRIVATE HELP",hidden:true}});
    assert.deepEqual(get("Image").options,{answer:true,limitWords:80,images:[{src:"/api/files/"+key,caption:"Own"}]});
    assert.deepEqual(get("Teacher").options,{teacherOnly:true});
    const student = await db.student.create({data:{teacherId:a.id,name:"Synthetic pupil"}});
    const instance = await db.lessonInstance.create({data:{teacherId:a.id,studentId:student.id,templateId:lesson.id,startsAt:new Date(),status:"DONE"}});
    const answer = await db.answer.create({data:{lessonInstanceId:instance.id,studentId:student.id,taskId:get("Multiple").id,payload:{sel:[0,1]},status:"REVIEWED",teacherReview:{comment:"PRESERVE"},shownToStudent:true}});
    const protectedResult = await replace([card({title:"Multiple",content:"New question\na\nb*"})]);
    assert.deepEqual(protectedResult,{ok:false,error:"answers"});
    assert.deepEqual(await db.answer.findUniqueOrThrow({where:{id:answer.id}}),answer);
    assert.deepEqual((await all()).map(t=>t.id), rows.map(t=>t.id));
    const inserted = await append([card({title:"Inserted"})],rubrics[0].id,1); assert.ok(inserted.ok,JSON.stringify(inserted));
    assert.deepEqual((await all()).map(t=>t.title),["Multiple","Inserted","TF NS","Essay","Image","Teacher"]);
    assert.deepEqual((await db.lessonTemplate.findUniqueOrThrow({where:{id:lesson.id}})).teacherInfo,{notes:"ORIGINAL"});
    assert.equal((await append([card()], "deleted")).ok,false);
    assert.equal((await append(Array.from({length:301},()=>card()),rubrics[0].id)).ok,false);
    assert.equal((await append(Array.from({length:30},(_,i)=>card({part:"Additional "+i})),rubrics[0].id)).ok,false);
    assert.equal((await all()).length,6);
    // Explicit modes route by the selected destination, not by stale JSON part names.
    const addMode = (tasks:ImpTask[], destination:import("../src/lib/tasks/import-json").ImportDestination, rid=rubrics[0].id, section:"lesson"|"homework"|"words"="lesson") => importLessonTasks({teacherId:a.id,lessonId:lesson.id,section,rubricId:rid,tasks,destination,meta:{teacher:{notes:"MUST NOT OVERWRITE"}}});
    const newSec = await addMode([card({title:"New card A",part:"Wrong"})],{mode:"section",title:"Grammar"});
    assert.ok(newSec.ok,JSON.stringify(newSec));
    const sectionRows=(await db.lessonTemplate.findUniqueOrThrow({where:{id:lesson.id}})).sections as {id:string;title:string}[];
    const newId=sectionRows.at(-1)!.id;
    assert.equal(sectionRows.at(-1)!.title,"Grammar");
    assert.equal(newSec.rubricId,newId);
    assert.deepEqual(await addMode([card({title:"New card B"})],{mode:"section",title:"Grammar"}),{ok:false,error:"section-conflict"});
    assert.ok((await addMode([card({title:"New card B"})],{mode:"section",title:"Grammar",mergeId:newId})).ok);
    const firstNew=await db.task.findFirstOrThrow({where:{templateId:lesson.id,rubricId:newId,title:"New card A"}});
    const sent=[card({title:"Inserted before",part:"Do not create",section:"words"}),card({title:"Second inserted",part:"Another name"})];
    assert.ok((await addMode(sent,{mode:"exercises",beforeTaskId:firstNew.id},newId)).ok);
    const grouped=await db.task.findMany({where:{templateId:lesson.id,rubricId:newId},orderBy:{order:"asc"}});
    assert.deepEqual(grouped.map(x=>x.title),["Inserted before","Second inserted","New card A","New card B"]);
    assert.ok(grouped.every(x=>x.section==="lesson"));
    assert.deepEqual(await addMode(sent,{mode:"exercises"},newId),{ok:false,error:"import-duplicate"});
    // Equal titles and directions can refer to distinct owned media or clip ranges.
    const clipA = "test/"+marker+"-a.mp3", clipB = "test/"+marker+"-b.mp3";
    await db.upload.createMany({data:[clipA,clipB].map(path=>({ownerId:a.id,path,name:"clip.mp3",mime:"audio/mpeg",size:1}))});
    const clip = (src:string, clipStart=0) => card({type:"audio",title:"Listen",content:"",options:{src,clipStart}});
    const clips = [clip("/api/files/"+clipA),clip("/api/files/"+clipB),clip("/api/files/"+clipA,10)];
    const mediaAdded=await addMode(clips,{mode:"exercises"},newId);
    assert.ok(mediaAdded.ok,JSON.stringify(mediaAdded));assert.equal(mediaAdded.n,3);
    const mediaSnapshot=await all();
    assert.deepEqual(await addMode([card({title:"Do not write"}),clip("https://vibeon.online/api/files/"+clipA)],{mode:"exercises"},newId),{ok:false,error:"import-duplicate"});
    assert.deepEqual(await all(),mediaSnapshot);

    assert.equal((await addMode([card({title:"Stale"})],{mode:"exercises",beforeTaskId:"missing"},newId)).ok,false);
    assert.equal((await addMode([card({title:"Wrong section"})],{mode:"exercises"},"missing")).ok,false);
    assert.equal((await addMode([card({title:"Bad",section:"homework"})],{mode:"section",title:"No"})).ok,false);
    assert.ok((await addMode([card({title:"Homework chosen",part:"Ignored"})],{mode:"exercises"},newId,"homework")).ok);
    assert.equal((await db.task.findFirstOrThrow({where:{templateId:lesson.id,title:"Homework chosen"}})).section,"homework");
    const fresh=[card({title:"Fresh class",part:"Grammar"}),card({title:"Fresh HW",section:"homework"})];
    const appendLesson=await addMode(fresh,{mode:"lesson",title:"Do not rename",placement:"current"});
    assert.ok(appendLesson.ok,JSON.stringify(appendLesson));
    const updated=await db.lessonTemplate.findUniqueOrThrow({where:{id:lesson.id}});
    assert.equal(updated.title,lesson.title);assert.deepEqual(updated.teacherInfo,{notes:"ORIGINAL"});
    assert.ok((updated.sections as {title:string}[]).some(x=>x.title==="Grammar (2)"));
    assert.deepEqual(await addMode(fresh,{mode:"lesson",title:"Do not rename",placement:"current"}),{ok:false,error:"import-duplicate"});
    const newLessonMode=await addMode([card({title:"New sibling card",part:"Part 1"})],{mode:"lesson",title:"New sibling",placement:"new"});
    assert.ok(newLessonMode.ok,JSON.stringify(newLessonMode));assert.notEqual(newLessonMode.lessonId,lesson.id);
    const sibling=await db.lessonTemplate.findUniqueOrThrow({where:{id:newLessonMode.lessonId},include:{tasks:true}});
    assert.equal(sibling.unitId,unit.id);assert.equal(sibling.title,"New sibling");assert.equal(sibling.tasks.length,1);
    assert.equal((await addMode([card()],{mode:"lesson",title:"New sibling",placement:"new"})).ok,false);
    assert.deepEqual(await db.answer.findUniqueOrThrow({where:{id:answer.id}}),answer);
    assert.equal((await addMode([card({content:"Bad key\na\nb"})],{mode:"section",title:"Broken"})).ok,false);
    assert.ok(!JSON.stringify((await db.lessonTemplate.findUniqueOrThrow({where:{id:lesson.id}})).sections).includes("Broken"));
    const tooManyLessons = {units:[{title:"Too many",lessons:Array.from({length:21},(_,i)=>({title:"Lesson "+i,tasks:[card()]}))}]};
    assert.equal((await importBookTasks(a.id,tooManyLessons,{courseId:course.id})).ok,false);
    assert.equal(await db.unit.count({where:{courseId:course.id}}),1);
    const badBook = {units:[{title:"Valid",lessons:[{title:"Valid lesson",tasks:[card()]}]},{title:"Invalid",lessons:[{title:"Invalid lesson",tasks:[card({content:"Q\na\nb"})]}]}]};
    assert.equal((await importBookTasks(a.id,badBook,{courseId:course.id})).ok,false);
    assert.equal(await db.unit.count({where:{courseId:course.id}}),1);
    const book = {units:[{title:"Valid unit",lessons:[{title:"New lesson",tasks:file}]}]};
    const imported = await importBookTasks(a.id,book,{courseId:course.id});
    assert.ok(imported.ok,JSON.stringify(imported));
    const newLesson = await db.lessonTemplate.findUniqueOrThrow({where:{id:imported.firstLesson!},include:{tasks:true}});
    assert.equal(newLesson.tasks.length,5); assert.deepEqual(newLesson.tasks.find(t=>t.title==="Essay")?.options,get("Essay").options);
    assert.equal(await db.unit.count({where:{courseId:course.id}}),2);
    console.log("Builder import: strict keys, option fidelity/private help, owned media, atomic failure, protected history, rubric routing, insertion, limits and complete book import passed.");
  } finally{
    await db.upload.deleteMany({where:{ownerId:{in:[a.id,b.id]}}});
    await db.user.deleteMany({where:{id:{in:[a.id,b.id]}}});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.$disconnect());
