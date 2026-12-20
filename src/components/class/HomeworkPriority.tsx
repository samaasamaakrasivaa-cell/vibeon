"use client";
import {useState} from "react";
import {Dialog} from "../Dialog";
import {priorities,priorityLabel,type Priority} from "@/lib/homework-priority";
import type {StepInfo} from "@/lib/homework-progress";

type Item=StepInfo & {title:string; editable?:boolean};
export function HomeworkPriority({items,en,learner,again,save,close}:{
  items:Item[];en:boolean;learner?:string;again?:string;
  save:(selection:Item[],p:Priority)=>Promise<boolean>;close:()=>void;
}) {
  const available=items.filter(s=>again ? s.id===again : s.editable && !["blocked","material"].includes(s.phase));
  const [picked,setPicked]=useState(again?[again]:[] as string[]);
  const [priority,setPriority]=useState<Priority>(available[0]?.priority??"essential");
  const [busy,setBusy]=useState(false);
  const [conflict,setConflict]=useState(false);
  const [snapshot,setSnapshot]=useState(available);
  const selected=snapshot.filter(s=>picked.includes(s.id));
  const title=again ? en?"Assign again":"Задать заново" : en?"Exercise priorities":"Приоритет упражнений";
  return <Dialog open locked={busy} onClose={close} title={title}>
    {learner && <p className="font-semibold">{en?"Only for":"Только для"} · {learner}</p>}
    {again ? <p>{en?"The previous attempt will stay in history.":"Прежняя работа останется в истории."}</p> :
      <div className="max-h-[36dvh] overflow-y-auto mb-4">
        {available.map((s,i)=><label key={s.id} className="flex items-center gap-3 py-2 cursor-pointer">
          <input type="checkbox" className="check" checked={picked.includes(s.id)} onChange={e=>{
            if (e.target.checked && !picked.length) {setSnapshot(available);setPriority(s.priority??"essential");setConflict(false);}
            setPicked(e.target.checked?[...picked,s.id]:picked.filter(id=>id!==s.id));
          }}/>
          <span className="min-w-0 break-words">{i+1}. {s.title || s.type}
            <small className="block muted">{priorityLabel(s.priority??"essential",en)}</small></span>
        </label>)}
      </div>}
    <select className="input w-full" aria-label={title} value={priority} disabled={busy || !!again && !available[0]?.editable}
      onChange={e=>setPriority(e.target.value as Priority)}>
      {priorities.map(p=><option key={p} value={p}>{priorityLabel(p,en)}</option>)}
    </select>
    <p className="small muted my-3">{priority==="essential" ?
      en?"Counts towards readiness. A past deadline will not apply.":"Входит в обязательный минимум. Прошедший срок не применяется." :
      en?"Optional. No overdue status or automatic reminders.":"По желанию. Без долга и автоматических напоминаний."}
      {!again && (en?" Answers and feedback stay intact.":" Ответы и отзывы сохранятся.")}</p>
    {conflict && <p role="alert" className="alert">{en?"Could not apply. Check the latest priorities and select again.":"Изменения не применены. Сверьте актуальные приоритеты и выберите заново."}</p>}
    <button className="btn primary w-full" type="button" disabled={busy || (conflict && !!again) || !selected.length || (!again && selected.every(s=>s.priority===priority))}
      onClick={async()=>{
        setBusy(true);
        const ok=await save(selected,priority).catch(()=>false);
        setBusy(false);
        if(ok) close();
        else {setConflict(true);if(!again)setPicked([]);}
      }}>{again?title:(en?"Apply":"Применить")+" · "+selected.length}</button>
  </Dialog>;
}
