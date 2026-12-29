"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { homeworkTarget } from "@/lib/study/homework-target";
import type { StepInfo } from "@/lib/homework-progress";
import type { LangCode } from "@/lib/i18n/dict";
import type { PracticeRequest, PracticeResult } from "@/lib/study/practice-service";
import { sessionPracticeCopy } from "@/lib/study/session-practice-copy";
import { Icon } from "../Icon";
import styles from "./PracticePrompt.module.css";

type Props = { lang:LangCode; lessonId?:string; signal?:number; receipt?:string; waiting?:boolean;
  readyId?:string; steps?:StepInfo[]; blocked?:boolean; safeExit?:()=>Promise<boolean> };
type Card = NonNullable<PracticeResult["card"]>;
const inClass = "vo:in-call";
const call = "a.cls-call,a[data-join-call]";

async function request(input:PracticeRequest):Promise<PracticeResult> {
  const res = await fetch("/api/practice", {method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(input),signal:AbortSignal.timeout(8000)});
  if (!res.ok) throw new Error("unavailable");
  return res.json();
}

function unsafe() {
  return document.visibilityState !== "visible" || !!document.querySelector("dialog[open],[data-local-audio]") ||
    Array.from(document.querySelectorAll("[role=dialog]")).some(el => el.getClientRects().length > 0) ||
    !!document.activeElement?.matches("textarea,input,select,[contenteditable=true]");
}

export function PracticePrompt({lang,lessonId,signal,receipt,waiting=true,blocked,safeExit,readyId,steps}:Props) {
  const en = lang==="en";
  const router = useRouter();
  const [back,setBack] = useState<PracticeResult["back"]>();
  const [notice,setNotice] = useState(false);
  const [continuing,setContinuing] = useState(false);
  const [dashboardReady,setDashboardReady] = useState<string>();
  const ready = readyId ?? dashboardReady;
  const lastTask = useRef<string | undefined>(undefined);
  const [card,set] = useState<Card>();
  const [clock,setClock] = useState(0);
  const [problem,setProblem] = useState("");
  const [stale,setStale] = useState(false);
  const [hidden,hide] = useState(false);
  const [pending,setPending] = useState(false);
  const [tick,refresh] = useState(0);
  const current = useRef<Card|undefined>(undefined);
  const offset = useRef(0);
  const busy = useRef(false);
  const working = useRef(false);
  const lastReceipt = useRef<string|undefined>(undefined);
  const box = useRef<HTMLElement>(null);
  const params = {lessonId,waiting,receipt};
  const guard = useRef({blocked,safeExit});
  guard.current = {blocked,safeExit};
  function show(value?:Card) {
    current.current = value; set(value); setProblem(""); setStale(false);
  }
  function dismiss() {
    const token = current.current?.token;
    show();
    if (token) void request({action:"later",token}).catch(()=>{});
  }
  useEffect(()=>{
    function interaction(e:Event) {
      const target = e.target;
      if (!(target instanceof Element) || box.current?.contains(target)) return;
      if (target.closest(call)) {
        try { sessionStorage.setItem(inClass,String(Date.now()+90*60000)); } catch {}
        working.current = true;
        dismiss();
      }
      if (lessonId && target.closest("[id^=task-],.cls-board,canvas")) {
        const task = target.closest("[id^=task-]");
        if (task) lastTask.current=task.id.slice(5);
        working.current=true;
        if (current.current?.copy.moment === "waiting") dismiss();
      }
    }
    function key(e:KeyboardEvent) {
      if (e.key !== "Escape" || unsafe() || busy.current) return;
      setNotice(false);
      if (current.current) dismiss();
    }
    const wake = () => refresh(x=>x+1);
    const events = !lessonId ? new EventSource("/api/practice/events") : null;
    events?.addEventListener("door", event => {
      window.dispatchEvent(new CustomEvent("class-invite", {detail:JSON.parse(event.data).id}));
    });
    if (events) events.onmessage=event=>{
      const data = JSON.parse(event.data);
      if (typeof data.readyId === "string") setDashboardReady(data.readyId);
      else if (typeof data.endedId === "string") setDashboardReady(id=>id===data.endedId ? undefined : id);
      wake();
    };
    document.addEventListener("keydown",key);
    document.addEventListener("pointerdown",interaction,true);
    document.addEventListener("focusin",interaction,true);
    document.addEventListener("visibilitychange",wake);
    window.addEventListener("online",wake);
    return ()=>{
      events?.close(); document.removeEventListener("keydown",key);
      document.removeEventListener("pointerdown",interaction,true); document.removeEventListener("focusin",interaction,true);
      document.removeEventListener("visibilitychange",wake); window.removeEventListener("online",wake);
    };
  },[lessonId]);
  useEffect(()=>{
    let cancelled=false;
    const search = new URLSearchParams(location.search);
    const from = ready && ready !== lessonId ? ready : search.get("returnClass") ?? undefined;
    if (!from) {setBack(undefined);setNotice(false);}
    const practice = search.has("practice");
    let timer:number;
    function later(ms:number){timer=window.setTimeout(poll,ms);}
    async function poll() {
      if (cancelled) return;
      if (document.hidden || busy.current) return later(3000);
      const old = current.current;
      if (practice && !from) return;
      if (!from && !old && (guard.current.blocked || unsafe())) return later(1500);
      if (!from && !old && lessonId && !waiting && !receipt && !signal) return;
      let inCall=false;
      try{inCall=Number(sessionStorage.getItem(inClass))>Date.now();}catch{}
      if (!from && !old && !signal && !receipt && (inCall || working.current)) return;
      try {
        const result = await request(from ? {action:"return",returnId:from,lessonId} :
          {action:old?"refresh":"discover",lessonId,token:old?.token,waiting:waiting && !working.current && !inCall,receipt});
        if (cancelled || busy.current || current.current !== old) return later(3000);
        offset.current=result.now-Date.now();
        setClock(result.now);
        if (from) {
          const destination = result.back;
          if (old) show();
          setBack(destination);
          if (!destination) {setNotice(false);return;}
          if (!destination.started) setNotice(false);
          return later(20000);
        }
        if (result.card) show(result.card);
        else if (old && result.stale) {
          if (result.noReplacement) {show();return later(60000);}
          setStale(true);setProblem(en?"The assignment has changed.":"Задание изменилось.");
        } else if (old && !result.valid) show();
        const delay = result.next ? result.next-result.now-1800000 : 0;
        later(delay>0 ? Math.min(delay+20,60000) : current.current ? 15000 : 60000);
      } catch {
        if (!cancelled) {if (current.current===old) show();later(30000);}
      }
    }
    const fresh = receipt && lastReceipt.current !== receipt;
    lastReceipt.current=receipt;
    later(fresh?1800:150);
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[lessonId,signal,receipt,tick,waiting,en,ready]);
  useEffect(()=>{
    if (!card && !back) return;
    function check(){
      const now = Date.now()+offset.current;
      setClock(now);
      if (card && card.until<now && current.current === card) show();
      hide(unsafe());
    }
    check();
    const timer=window.setInterval(check,500);
    return ()=>clearInterval(timer);
  },[card,back]);
  // Keep the class shortcut visible during typing. Claim the floating notice
  // only once the workspace is safe, without stealing focus or changing routes.
  const due = !!back?.started;
  const canNotify = !!back?.notice && due && !hidden && !blocked && !pending && !notice;
  const claiming = useRef(false);
  function currentTarget() {
    const task = steps?.find(step => step.id === lastTask.current);
    return lessonId && steps && task ? homeworkTarget(lessonId,steps,task) : undefined;
  }
  useEffect(()=>{
    if (!canNotify || !back || claiming.current || unsafe()) return;
    claiming.current=true;
    void request({action:"startNotice",returnId:back.id,lessonId,target:currentTarget()}).then(result=>{
      const destination = result.back;
      if (destination?.started) {
        setContinuing(!!destination.continuing);
        setBack({...destination,notice:false});
        setNotice(!!destination.notice);
      } else setBack(destination);
    }).catch(()=>{}).finally(()=>{claiming.current=false;});
  },[canNotify,back,lessonId,steps]);
  async function act(action:"another"|"open"|"help"|"return") {
    if (busy.current || unsafe()) return;
    busy.current=true;setPending(true);setProblem("");
    try {
      if (action !== "another" && guard.current.safeExit && !await guard.current.safeExit())
        return setProblem(en?"Save your work before leaving.":"Сначала сохрани ответ.");
      if (action === "return" && back) {
        const check = await request({action:"join",returnId:back.id,occurrence:back.occurrence,lessonId,target:currentTarget()});
        if (!check.back) {setBack(undefined);return;}
        if (!unsafe() && (!guard.current.safeExit || await guard.current.safeExit())) router.push("/class/"+check.back.id);
        return;
      }
      const result = await request({...params,action,token:card?.token});
      if (current.current !== card) return;
      if (result.card) return show(result.card);
      if (result.url) {
        if (unsafe() || guard.current.blocked || guard.current.safeExit && !await guard.current.safeExit())
          return setProblem(en?"Save your work before leaving.":"Сначала сохрани ответ.");
        const dest = new URL(result.url,location.origin);
        if (result.back) dest.searchParams.set("returnClass",result.back.id);
        show();router.push(dest.pathname+dest.search+dest.hash);
      } else {
        if (result.noReplacement && card) show({...card,another:false});
        setStale(!!result.stale);
        setProblem(result.stale ? en?"This assignment has changed.":"Это задание изменилось." :
          en?"No other exercise is available.":"Другого задания сейчас нет.");
      }
    } catch {setProblem(en?"Try again when you’re online.":"Проверь соединение и попробуй ещё раз.");}
    finally {busy.current=false;setPending(false);}
  }
  if (back) {
    const waitingForTeacher = !back.started && back.startsAt<=clock;
    const soon=back.started || (!waitingForTeacher && back.startsAt-clock<=120000);
    const floating = notice && due && !hidden && !blocked;
    return <><div className={styles.back}>
      {due && !floating && <strong role="status">{en?"Class is starting!":"Урок начинается!"}</strong>}
      <button className={"btn "+(soon?"primary":"tinted")} disabled={pending} onClick={()=>void act("return")}>
      {en?"Return to class":"Вернуться в класс"} · {back.started ? en?"Now":"Сейчас" :
        waitingForTeacher ? en?"Waiting for teacher":"Ждём учителя" :
        Math.max(1,Math.floor((back.startsAt-clock)/60000))+(en?" min":" мин")}</button>{!floating && <span role="status">{problem}</span>}</div>
      {floating && createPortal(<section className={styles.prompt} aria-label={en?"Lesson start":"Начало урока"} ref={box}>
        <button className={styles.close} disabled={pending} onClick={()=>setNotice(false)}
          aria-label={en?"Close":"Закрыть"}><Icon name="close" size="sm"/></button>
        <strong role="status"><span className={styles.symbol}><Icon name="clock"/></span>{en?"Class is starting!":"Урок начинается!"}</strong>
        {continuing ? <>
          <h3>{en?"Continue this exercise after class?":"Продолжим задание после урока?"}</h3>
          <p>{en?"We’ll save your answer when you go to class and remind you where you left off afterwards.":
            "При переходе в класс сохраним твой ответ. После урока напомним, на чём остановились."}</p>
        </> : <h3 className={styles.ready}>{en?"Your teacher is ready. Join now?":"Преподаватель уже в классе. Присоединимся?"}</h3>}
        {problem && <p role="status">{problem}</p>}
        <div className={styles.actions}>
          <button className={"btn "+styles.primary+" "+styles.join} disabled={pending} onClick={()=>void act("return")}>
            {continuing ? en?"Go to class and continue later":"Перейти к уроку и продолжить позже" : en?"Go to class":"Перейти к уроку"}
          </button>
        </div>
      </section>,document.body)}</>;
  }
  if (ready && ready === lessonId) return <div className={styles.back} role="status">{en?"Your teacher has started the lesson":"Преподаватель начал урок"}</div>;
  if (!card || hidden || blocked) return null;
  const waitingNow = card.copy.moment === "waiting";
  const copy = sessionPracticeCopy(lang,waitingNow ? {...card.copy,minutes:5+Math.floor((card.until-clock)/60000)}:card.copy);
  const help = card.copy.moment === "help";
  return createPortal(<section ref={box} className={styles.prompt} aria-label={en?"Short practice":"Короткая практика"}>
    <button className={styles.close} disabled={pending} onClick={dismiss} aria-label={en?"Close":"Закрыть"}><Icon name="close" size="sm"/></button>
    <strong><span className={styles.symbol}><Icon name={waitingNow?"clock":help || card.copy.moment==="sessionEnded"?"msg":"check"}/></span>{copy.title}</strong>
    <div aria-live="polite"><h3>{copy.motivation}</h3><p>{copy.detail}</p>{problem && <p>{problem}</p>}</div>
    <div className={styles.actions}>
      {!stale && <button className={"btn "+styles.primary} disabled={pending} onClick={()=>void act(help?"help":"open")}>{copy.primary}</button>}
      {(card.another || help && !stale) && <button className="btn secondary" disabled={pending} onClick={()=>void act(help?"open":"another")}>{copy.secondary}</button>}
      <button className={"btn "+styles.later} disabled={pending} onClick={dismiss}>{help && !en?"Позже":copy.later}</button>
    </div>
  </section>,document.body);
}
