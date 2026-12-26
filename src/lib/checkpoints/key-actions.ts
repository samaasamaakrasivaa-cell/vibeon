"use server";

import { randomUUID,createHash } from "node:crypto";
import { newAssessmentVersion } from "../assessment-profiles";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireUser } from "../auth/session";
import { db } from "../db";
import { snapshot,progress,summary } from "./data";
import { checkpointDefinition,checkpointKind,checkpointResult,checkpointStatus,checkpointTemplateSubject } from "./definition";
import { checkpointPassPercent } from "./settings";
import { checkpointOutcome,checkpointPercent } from "./report";
import { replaceChoiceKey } from "./key-revision";

const schema=z.object({
  id:z.string().min(1),key:z.string().regex(/^\d+:\d+:\d+$/),accepted:z.array(z.number().int().nonnegative()).min(1).max(100),
  explanation:z.string().trim().min(1).max(1500),
  confirmation:z.object({version:z.string(),ids:z.array(z.string()).min(1),template:z.boolean()}).optional()
});
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const format=new Intl.NumberFormat("ru",{maximumFractionDigits:2});
const json=(value:unknown)=>JSON.parse(JSON.stringify(value));
type Impact={id:string; name:string; before:string; after:string; blocked:boolean};
type Result={error:string}|{version:string; students:Impact[]; template:boolean}|{saved:true};

export async function reviseChoiceKey(raw:unknown):Promise<Result>{
  const teacher=await requireUser("TEACHER");
  const parsed=schema.safeParse(raw);
  if(!parsed.success) return {error:"Выберите ключ и напишите объяснение правила."};
  const {id,key,accepted,explanation,confirmation}=parsed.data;
  try {
    const result=await db.$transaction(async tx=>{
      const where={kind:checkpointKind,student:{teacherId:teacher.id,archivedAt:null},
        status:{in:[checkpointStatus.review,checkpointStatus.done]}};
      const current=await tx.checkpoint.findFirst({where:{...where,id},select:{results:true}});
      const source=snapshot(current?.results);
      if(!newAssessmentVersion("checkpoints") || !source?.definition.assessmentVersion) throw Error();
      const original=checkpointDefinition.parse(source.definition);
      const next=replaceChoiceKey(original,key,accepted,explanation);
      if(!next) throw Error();
      const fingerprint=hash(original);
      const rows=await tx.checkpoint.findMany({
        where:{...where,results:{path:["definition","title"],equals:original.title}},
        select:{id:true,results:true,answers:true,status:true,student:{select:{name:true,lastName:true}}},orderBy:{id:"asc"}
      });
      const students:Impact[]=[],versions:string[]=[];
      const changes=new Map<string,unknown>();
      for(const row of rows){
        const data=snapshot(row.results);
        if(!data || hash(checkpointDefinition.parse(data.definition))!==fingerprint) continue;
        const answers=progress(row.answers).answers;
        const before=checkpointResult(original,answers,data.marks,data.multiMode);
        const after=checkpointResult(next,answers,data.marks,data.multiMode);
        const threshold=data.assignment ? data.assignment.passPercent : checkpointPassPercent;
        const label=(r:typeof before)=>{
          const outcome=checkpointOutcome(r.correct,r.total,threshold,data.verdict,r.split);
          const item=r.rows.find(x=>x.id===key);
          return (item?.score??"—")+"/"+item?.max+" · "+checkpointPercent(r.correct,r.total,format,threshold,r.split)+
            (outcome==="passed"?" · зачёт":outcome==="retake"?" · пересдача":" · предварительно");
        };
        // Do not touch a private revision, an individual exception or an open retake.
        const blocked=!!data.revisionDraft || !!data.interim || data.marks?.[key]!=null ||
          Object.values(data.revisions??{}).some(rs=>rs.at(-1)?.phase!=="published");
        students.push({id:row.id,name:[row.student.name,row.student.lastName].filter(Boolean).join(" "),
          before:label(before),after:label(after),blocked});
        versions.push(hash(row));
        if(blocked) continue;
        const at=new Date().toISOString();
        const completed=row.status===checkpointStatus.done;
        changes.set(row.id,{...data,definition:next,revisionVersion:randomUUID(),
          ...(completed && {publicationVersion:randomUUID(),scores:summary(after)}),
          keyHistory:[...(data.keyHistory??[]),{at,key,teacherId:teacher.id,previous:original,version:data.publicationVersion,scores:data.scores}]});
      }
      const templates=await tx.note.findMany({where:{userId:teacher.id,subject:checkpointTemplateSubject},select:{id:true,text:true}});
      const matching=templates.flatMap(note=>{
        try{
          const obj=JSON.parse(note.text);
          const def=checkpointDefinition.parse({...obj.definition,assessmentVersion:original.assessmentVersion});
          return hash(def)===fingerprint ? [{...note,obj}] : [];
        } catch {return [];}
      });
      const template=matching.length===1;
      const version=hash([teacher.id,id,key,accepted,explanation,versions,matching]);
      if(!confirmation) return {students,version,template};
      if(confirmation.version!==version || (confirmation.template&&!template) ||
         confirmation.ids.some(k=>!changes.has(k))) throw Error();
      for(const selected of new Set(confirmation.ids)){
        await tx.checkpoint.update({where:{id:selected},data:{results:json(changes.get(selected))}});
      }
      if(confirmation.template){
        const {id:noteId,obj}=matching[0];
        await tx.note.update({where:{id:noteId},data:{text:JSON.stringify({...obj,
          definition:{...next,assessmentVersion:obj.definition.assessmentVersion},
          previousKeys:[...(obj.previousKeys??[]),{key,definition:obj.definition}]})}});
      }
      return {saved:true as const};
    },{isolationLevel:"Serializable"});
    if("saved" in result){
      revalidatePath("/teacher/placement/checkpoints","layout");
      revalidatePath("/teacher/placement/templates");
      revalidatePath("/student/checkpoints","layout");
    }
    return result;
  }catch{return {error:"Не удалось применить ключ. Обновите расчёт, проверьте число верных вариантов и сохранённые правки."};}
}
