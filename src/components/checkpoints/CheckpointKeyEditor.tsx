"use client";

import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {reviseChoiceKey} from "@/lib/checkpoints/key-actions";

type Preview=Extract<Awaited<ReturnType<typeof reviseChoiceKey>>,{version:string}>;

export function CheckpointKeyEditor({id,item,options,expected,disabled}:{
  id:string;item:string;options:string[];expected:string;disabled:boolean
}){
  const router=useRouter();
  const [accepted,setAccepted]=useState(options.flatMap((v,i)=>expected.split("\n").includes(v)?[i]:[]));
  const [explanation,setExplanation]=useState("");
  const [preview,setPreview]=useState<Preview>();
  const [ids,setIds]=useState<string[]>([]);
  const [template,setTemplate]=useState(false);
  const [pending,start]=useTransition();
  const [message,setMessage]=useState("");
  function reset(){
    setMessage("");setIds([]);setTemplate(false);setPreview(undefined);
  }
  function submit(apply=false){
    start(async()=>{
      try{
        const result=await reviseChoiceKey({id,key:item,accepted,explanation,
          confirmation:apply&&preview ? {version:preview.version,ids,template}:undefined});
        reset();
        if("error" in result) setMessage(result.error);
        else if("saved" in result){ setMessage("Изменения сохранены."); router.refresh(); }
        else setPreview(result);
      }catch{reset();setMessage("Проверьте соединение и запросите предварительный расчёт заново.");}
    });
  }
  return <details className="noprint mt-2">
    <summary className="cursor-pointer">Исправить ключ для этой версии среза</summary>
    <fieldset className="grid gap-2 p-3" disabled={pending||disabled}>
      <legend>Укажите верные варианты. Количество ключей и максимум сохраняются.</legend>
      {options.map((v,i)=><label key={i}><input type="checkbox" checked={accepted.includes(i)} onChange={e=>{
        reset();setAccepted(e.target.checked?[...accepted,i]:accepted.filter(j=>j!==i));
      }}/> {v}</label>)}
      <label className="field">Объяснение правила для ученика
        <textarea maxLength={1500} className="textarea" value={explanation} onChange={e=>{reset();setExplanation(e.target.value);}}/>
      </label>
      <button type="button" className="btn secondary sm" disabled={!explanation.trim() || !accepted.length} onClick={()=>submit()}>Показать изменения баллов</button>
      {preview && <>
        <strong>Выберите работы для пересчёта</strong>
        <p>Показаны сохранённые результаты. Изменения опубликованных работ сразу увидят ученики, в том числе при потере зачёта.</p>
        {preview.students.map(r=><label key={r.id}>
          <input type="checkbox" disabled={r.blocked} checked={ids.includes(r.id)}
            onChange={e=>setIds(e.target.checked?[...ids,r.id]:ids.filter(k=>k!==r.id))}/> {r.name} · {r.before} → {r.after}
          {r.blocked && <small> · Есть индивидуальное решение, черновик или пересдача. Требуется отдельная сверка.</small>}
        </label>)}
        {preview.template ? <label><input type="checkbox" checked={template} onChange={e=>setTemplate(e.target.checked)}/> Исправить также в конструкторе теста</label>
          : <small>Единственный соответствующий шаблон не найден. Конструктор останется без изменений.</small>}
        <button type="button" className="btn primary" disabled={!ids.length} onClick={()=>submit(true)}>Подтвердить пересчёт · {ids.length}</button>
      </>}
    </fieldset>
    {message && <p role="status">{message}</p>}
  </details>;
}
