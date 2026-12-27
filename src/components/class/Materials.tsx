"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { AnswerProvider, type Answers } from "../tasks/store";
import { TaskCard, type TaskData } from "../tasks/TaskView";
import { useT } from "@/lib/i18n/client";
import { audiences, materials, openMaterials, previewMaterial, readMaterial, saveMaterial } from "@/lib/materials/actions";
import type { ClassData } from "./ClassRoom";
import styles from "./Materials.module.css";

type Row = Awaited<ReturnType<typeof materials>>[number];
type View = NonNullable<Awaited<ReturnType<typeof readMaterial>>>;
const matches = (title: string, query: string) => title.toLowerCase().includes(query.trim().toLowerCase());
function grouped<T>(rows: T[], key: (row:T)=>string) {
  const groups = new Map<string,T[]>();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(row);
  }
  return [...groups.values()];
}

function Status({ status }: { status: string }) {
  const en = useT().lang === "en";
  if (status==="done") return <span className="pill green">✓ {en?"Completed":"Пройден"}</span>;
  if (status==="started" || status==="paused") return <span className="pill orange">{en?"Started":"Начат"}</span>;
  if (status==="pin") return <span className="pill blue"><Icon name="pin" size="sm"/>{en?"Pinned":"Закреплён"}</span>;
  return <span className="pill grey">{en?"Available":"Доступен"}</span>;
}

function Rows({ rows, pin, current, choose }: { rows: Row[]; pin?: string|null; current?: string; choose:(id:string)=>void }) {
  const en = useT().lang==="en", viewing=en?"Currently viewing":"Сейчас просматриваете";
  return grouped(rows, r=>r.uid).map(unit=><div key={unit[0].uid}>
    <div className="lp-unit">{unit[0].unit}</div>
    {unit.map(r=><button type="button" key={r.id} data-material={r.id} onClick={()=>choose(r.id)}
      className={styles.row} aria-current={current===r.id?"page":undefined} data-pin={r.id===pin}>
      <b>{r.title}</b>
      {current===r.id && <span role="img" title={viewing} aria-label={viewing}><Icon name="eye" size="sm"/></span>}
      <Status status={pin===r.id?"pin":r.status}/><Icon name="right" size="sm"/>
    </button>)}
  </div>);
}

export function CourseDialog({ pin, current, choose, close }: {
  pin: string|null; current?: string; choose:(id:string)=>void; close:()=>void;
}) {
  const en=useT().lang==="en";
  const [rows,setRows]=useState<Row[]>();
  const [cid,setCid]=useState("");
  const [query,setQuery]=useState("");
  const [error,setError]=useState(false);
  const search=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    let alive=true;
    search.current?.focus();
    materials().then(list=>{
      if(!alive)return;
      setRows(list);
      setCid((list.find(r=>r.id===(current||pin))??list[0])?.cid??"");
    }).catch(()=>setError(true));
    return ()=>{alive=false};
  },[pin,current]);
  useEffect(()=>{search.current?.closest("dialog")?.querySelector('[aria-current="page"]')?.scrollIntoView({block:"nearest"});},[rows]);
  const visible=rows?.filter(r=>r.cid===cid && matches(r.title,query));
  return <Dialog open title={en?"Course lessons":"Уроки курса"} wide onClose={close}>
    <div className={styles.modal}>
      <div className={styles.fields}>
        <select className="input" aria-label={en?"Course":"Курс"} value={cid} onChange={e=>{setCid(e.target.value);setQuery("")}}>
          {grouped(rows??[],r=>r.cid).map(([r])=><option key={r.cid} value={r.cid}>{r.course}</option>)}
        </select>
        <input type="search" ref={search} className="input" aria-label={en?"Search":"Поиск"} placeholder={en?"Find a lesson":"Поиск по названию урока"} value={query} onChange={e=>setQuery(e.target.value)}/>
      </div>
      <div className={styles.list}>
        {error?<p role="alert">{en?"Could not load lessons":"Не удалось загрузить уроки"}</p>:!visible?"…":visible.length?
          <Rows rows={visible} pin={pin} current={current??pin??undefined} choose={choose}/>:<p className="hint">{en?"No lessons found":"Уроков не найдено"}</p>}
      </div>
      <div className={styles.actions}><a className="alink" href="/student/lessons">{en?"All my lessons":"Все мои уроки"}</a>
      {pin && current && <button className="btn primary sm" onClick={()=>choose(pin)}>{en?"Back to pinned":"К закреплённому уроку"}</button>}</div>
    </div>
  </Dialog>;
}

export function StudyMaterials({rows,pin,meeting}:{rows:Row[];pin?:string|null;meeting?:string}) {
  const [id,setId]=useState<string>();
  const en=useT().lang==="en";
  if(id)return <Practice key={id} id={id} exit={()=>setId(undefined)}/>;
  return grouped(rows,r=>r.cid).map(course=><details key={course[0].cid} open className="card mb-4">
    <summary className="cursor-pointer"><b>{course[0].course}</b> · {course.length}</summary>
    <Rows rows={course} pin={pin} choose={id=>{if(pin===id&&meeting)location.assign("/class/"+meeting);else setId(id)}}/>
    {pin && meeting && course.some(r=>r.id===pin) && <a href={"/class/"+meeting} className="btn primary sm mt-3">{en?"Enter class":"Войти в занятие"}</a>}
  </details>);
}

export function Practice({id,exit,pin,sections}:{id:string;exit:()=>void;pin?:string|null;sections?:(names:string[])=>void}) {
  const en=useT().lang==="en";
  const [view,setView]=useState<View>();
  const [answers,setAnswers]=useState<Answers>({});
  const [error,setError]=useState(false);
  const [saving,setSaving]=useState(false);
  const [ready,setReady]=useState(false);
  const state=useRef<Answers>({});
  const pending=useRef(new Map<string,Record<string,unknown>>());
  const running=useRef(false);
  const alive=useRef(true);
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  async function flush(){
    if(running.current||!view)return;
    running.current=true;
    try{
      while(pending.current.size){
        const [taskId,answer]=pending.current.entries().next().value!;
        const t=view.tasks.find(task=>task.id===taskId)!;
        if(!await saveMaterial(id,taskId,t.revision,t.version,answer))throw Error();
        t.version++;
        if(pending.current.get(taskId)===answer)pending.current.delete(taskId);
      }
      if(alive.current){setSaving(false);setReady(true);setError(false)}
    }catch{if(alive.current)setError(true)}
    finally{running.current=false}
  }
  const commit=useRef(flush);
  commit.current=flush;
  useEffect(()=>{
    alive.current=true;
    let active=true;
    readMaterial(id).then(v=>{
      if(!active)return;
      if(!v){setError(true);return}
      state.current=Object.fromEntries(v.tasks.map(t=>[t.id,t.answer]));
      setAnswers(state.current);
      setView(v);
      sections?.(grouped(v.tasks,t=>t.rubricId).map(([t])=>t.section));
    }).catch(()=>setError(true));
    const leave=(e:BeforeUnloadEvent)=>{if(pending.current.size)e.preventDefault()};
    window.addEventListener("beforeunload",leave);
    return ()=>{alive.current=false;active=false;clearTimeout(timer.current);void commit.current();window.removeEventListener("beforeunload",leave)};
  },[id,sections]);
  return <div className={styles.practice}>
    <div className={styles.actions}>
      <div><small>{pin?(en?"Pinned":"Закреплён"):(en?"Study":"Учёба")}</small><b className="block">{pin}</b></div>
      <button className="btn primary sm" onClick={exit}><Icon name="chevl" size="sm"/>{pin?(en?"Back to class":"К текущему"):(en?"My lessons":"Мои уроки")}</button>
    </div>
    <div className="card mt-3">
      <div className="small muted">{en?"Independent work":"Самостоятельная работа"} · <span role="status">{saving?(en?"Saving…":"Сохранение…"):ready?(en?"Saved":"Сохранено"):(en?"Personal answers":"Личные ответы")}</span></div>
      {error && <p role="alert">{en?"Could not load or save. Keep a copy and refresh.":"Не удалось загрузить или сохранить. Скопируйте ответ перед обновлением."} {view&&<button className="alink" onClick={()=>void flush()}>{en?"Retry":"Повторить"}</button>}</p>}
      <h2>{view?.title??"…"}</h2>
      {view?.tasks.length===0&&<p>{en?"No available exercises":"Нет доступных упражнений"}</p>}
      <AnswerProvider role="student" answers={answers} onSet={(taskId,k,value,meta)=>{
        const answer={...state.current[taskId],[k]:value,...(meta?.testAnswers?{ans:meta.testAnswers}:{})};
        state.current={...state.current,[taskId]:answer};
        setAnswers(state.current);
        pending.current.set(taskId,answer);
        setSaving(true);
        clearTimeout(timer.current);
        timer.current=setTimeout(()=>void flush(),400);
      }}>
        {grouped(view?.tasks??[],t=>t.rubricId).map((items,i)=><section key={items[0].rubricId} id={"self-section-"+i}>
          <h3 className="my-4">{items[0].section}</h3>
          {items.map((task,index)=><TaskCard key={task.id} task={task} index={index}/>)}
        </section>)}
      </AnswerProvider>
    </div>
  </div>
}

export function LessonPicker({d,send,close,beforePick}:{d:ClassData;send:(type:string,data?:Record<string,unknown>)=>Promise<unknown>;close:()=>void;beforePick?:()=>Promise<void>}) {
  const {t,lang}=useT(), en=lang==="en", router=useRouter();
  const courses=d.picker?.courses??[],progress=d.picker?.progress??{};
  const all=courses.flatMap(c=>c.units.flatMap(u=>u.lessons.map(l=>({...l,unit:u.title,uid:u.id,cid:c.id,course:c.title}))));
  const [cid,setCid]=useState(all.find(l=>l.id===d.templateId)?.cid??d.picker?.used[0]??courses[0]?.id??"");
  const [query,setQuery]=useState("");
  const [candidate,setCandidate]=useState("");
  const [prev,setPrev]=useState<"paused"|"done">("paused");
  const [bulk,setBulk]=useState(false);
  const [recipients,setRecipients]=useState<Awaited<ReturnType<typeof audiences>>>([]);
  const [target,setTarget]=useState(d.picker?.groupId?"g:"+d.picker.groupId:d.student?"s:"+d.student.id:"");
  const [ids,setIds]=useState<string[]>([]);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [preview,setPreview]=useState<TaskData[]>();
  const [resume,setResume]=useState(false);
  const recipient=recipients.find(r=>r.id===target);
  const selected=all.find(l=>l.id===candidate);
  const chosen=all.filter(l=>ids.includes(l.id));
  const [pin]=useState({previousId:d.templateId,previousPin:d.live.templatePinnedAt??0});
  const changed=pin.previousId!==d.templateId || pin.previousPin!==(d.live.templatePinnedAt??0);
  const failure=en?"Could not save. Refresh and try again.":"Не удалось сохранить. Обновите класс и повторите.";
  useEffect(()=>{
    if(bulk)audiences().then(setRecipients).catch(()=>setNotice(failure));
  },[bulk,failure]);
  useEffect(()=>{
    let active=true;
    setPreview(undefined);
    if(candidate)previewMaterial(candidate).then(v=>{if(active)setPreview(v as TaskData[])}).catch(()=>{if(active)setNotice(failure)});
    return ()=>{active=false};
  },[candidate,failure]);
  function reset(){setCandidate("");setNotice("");setPrev("paused")}
  function toggle(id:string){setIds(old=>old.includes(id)?old.filter(i=>i!==id):[...old,id]);setNotice("")}
  async function apply(){
    if(busy)return;
    setBusy(true);setNotice("");
    try{
      if(bulk && recipient && ids.length){
        const count=await openMaterials(target,recipient.members,ids);
        if(count===null)throw Error();
        setNotice(count?(en?"Access granted":"Доступ открыт")+" · "+recipient.name:(en?"Already available":"Уже доступно"));
        setIds([]);
      }else if(!bulk&&selected&&!changed&&selected.id!==d.templateId){
        await beforePick?.();
        const result=await send("template",{templateId:selected.id,...pin,...(d.templateId?{prev}:{})}) as {ok?:boolean};
        if(!result?.ok)throw Error();
        router.refresh();
        close();
      }
    }catch{setNotice(failure)}finally{setBusy(false)}
  }
  const visible=all.filter(l=>(resume?progress[l.id]==="paused"&&l.id!==d.templateId:l.cid===cid)&&matches(l.title,query));
  return <Dialog open wide locked={busy} onClose={close} title={bulk?(en?"Grant access":"Открыть доступ к урокам"):t("cls.lpOther2")}>
    <fieldset className={styles.modal} disabled={busy}>
      <div className={styles.actions}>
        <div><small className="block"><Icon name="pin" size="sm"/> {en?"Pinned now":"Закреплён сейчас"}</small>
          <b>{d.title??t("cls.noTemplate")}</b><small className="block">{d.group?.title??d.student?.name} · {d.course?.title}</small></div>
        <button className="btn tinted sm" onClick={()=>{setBulk(!bulk);reset();setIds([]);setResume(false);setQuery("")}}>{bulk?(en?"Back to pinning":"К закреплению"):(en?"Grant access":"Открыть доступ")}</button>
      </div>
      {bulk&&<label className="block mt-2">{en?"Student or group":"Ученик или группа"}
        <select className="input" value={recipient?target:""} onChange={e=>{setTarget(e.target.value);setIds([]);setNotice("")}}>
          <option value="" disabled>—</option>
          {recipients.map(r=><option key={r.id} value={r.id}>{r.id.startsWith("g:")?t("cls.class")+" · ":""}{r.name}</option>)}
        </select></label>}
      <div className={styles.fields}>
        <select className="input" value={resume?"paused":cid} aria-label={en?"Course":"Курс"} onChange={e=>{reset();setQuery("");setResume(e.target.value==="paused");if(e.target.value!=="paused")setCid(e.target.value)}}>
          {!bulk && Object.values(progress).includes("paused")&&<option value="paused">{t("cls.lpPausedList")}</option>}
          {courses.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
        <input className="input" type="search" aria-label={t("cls.lpSearch")} placeholder={t("cls.lpSearch")} value={query} onChange={e=>{reset();setQuery(e.target.value)}}/>
      </div>
      {notice&&<div className="alert" role="status">{notice}</div>}
      <div className={styles.split}>
        <div className={styles.list}>
          {!visible.length&&<p className="hint">{en?"No lessons found":"Уроков не найдено"}</p>}
          {grouped(visible,l=>l.uid).map(unit=><div key={unit[0].uid}>
            <div className="lp-unit">{resume?unit[0].course+" · ":""}{unit[0].unit}</div>
            {unit.map(l=>bulk?<label key={l.id} className={styles.row}>
              <input type="checkbox" checked={ids.includes(l.id)} disabled={ids.length>=100&&!ids.includes(l.id)} onChange={()=>toggle(l.id)}/><b>{l.title}</b></label>:
              <button key={l.id} className={styles.row} aria-pressed={l.id===candidate} data-pin={l.id===d.templateId} onClick={()=>{reset();setCandidate(l.id)}}>
                <b>{l.title}{l.sub&&<small className="block muted">{l.sub}</small>}</b>
                {l.id===d.templateId?<Status status="pin"/>:l.id===candidate?<Icon name="eye" size="sm"/>:progress[l.id]?<Status status={progress[l.id]}/>:null}
              </button>)}
          </div>)}
          <a className="alink small" href="/teacher/courses" target="_blank" rel="noreferrer">{t("cls.lpCatalog")} ↗</a>
        </div>
        <div className={styles.preview}>
          {bulk?<><b>{en?"Review selection":"Проверка выдачи"} · {chosen.length}</b>
            <p>{recipient?.name}</p>
            {chosen.map(l=><button key={l.id} className={styles.row} onClick={()=>toggle(l.id)}><span><small className="block">{l.course} · {l.unit}</small>{l.title}</span><Icon name="close" size="sm"/></button>)}
            <p className="hint">{en?"Only selected lessons become available. Pin and progress stay unchanged.":"Откроются только выбранные уроки. Закрепление и результаты сохранятся."}</p>
            <button className="btn primary w-full" onClick={apply} disabled={!recipient||!ids.length}>{en?"Grant access":"Открыть доступ"} · {ids.length}</button>
          </>:!selected?<p>{en?"Select a lesson to preview it.":"Выберите урок для просмотра."}</p>:<>
            <small>{en?"Preview only":"Только просмотр"} · {selected.unit}</small><h3>{selected.title}</h3>
            <details key={selected.id}><summary className="alink cursor-pointer">{en?"Preview tasks":"Посмотреть задания"}</summary>
              <AnswerProvider role="guest" answers={{}} onSet={()=>{}}><fieldset disabled className="min-w-0">
                {preview?.map((task,index)=><TaskCard key={task.id} task={task} index={index} teacherPreview/>)??"…"}
              </fieldset></AnswerProvider>
            </details>
            {changed?<p role="alert">{en?"Pin changed. Reopen the list.":"Закрепление изменилось. Откройте список заново."}</p>:selected.id===d.templateId?<Status status="pin"/>:<>
              {d.templateId&&<div className="my-4"><small>{en?"Previous lesson":"Что сделать с предыдущим уроком?"}</small><b className="block">{d.title}</b>
                {(["paused","done"] as const).map(x=><label key={x} className={styles.row}><input type="radio" name="previous" checked={prev===x} onChange={()=>setPrev(x)}/>{t(x==="done"?"cls.lpAskDone":"cls.lpAskPaused")}</label>)}</div>}
              <button className="btn primary w-full mt-3" onClick={apply}><Icon name="pin" size="sm"/>{t("cls.lpPin")} «{selected.title}»</button>
              <p className="hint">{en?"The previous lesson stays available.":"Предыдущий урок останется доступен."}</p>
            </>}
          </>}
        </div>
      </div>
    </fieldset>
  </Dialog>
}
