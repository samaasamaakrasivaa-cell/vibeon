"use client";
import { useEffect, useRef, useState } from "react";
import type { LessonTopic, LessonContext } from "@/lib/class/lesson-discussion";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";

const route = (id: string) => "/api/class/" + encodeURIComponent(id) + "/lesson-discussion";
const changed = (en: boolean) => en ? "Could not open this assignment. Check access and refresh." : "Не удалось открыть задание. Проверьте доступ и обновите страницу.";

async function write(lesson: string, command: object) {
  const response = await fetch(route(lesson), {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command),
  });
  return response.ok;
}

type Target = { type: "goal"; taskIds: string[]; generations: Record<string, number>; goalVersions: Record<string, number>; name: string; initial?: string; choices: {id:string;title:string}[] }
  | { type: "help"; taskId: string; generation: number; count: number; item?:number };

export function DiscussionEditor({ lesson, target, en, close, saved, flush }: {
  lesson: string; target: Target; en: boolean; close: () => void; saved: () => void; flush: () => Promise<boolean>;
}) {
  const goal = target.type === "goal";
  const [text, setText] = useState(goal ? target.initial ?? "" : "");
  const [ids,setIds] = useState(goal ? target.taskIds : []);
  const [item, setItem] = useState(!goal && target.item ? String(target.item) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const key = useRef<string>(undefined);
  async function submit() {
    if (busy) return;
    setBusy(true); setError(false);
    try {
      if (!await flush()) return setError(true);
      const id = key.current ??= crypto.randomUUID();
      const command = goal ? { type: target.type, id, taskIds: ids, generations: Object.fromEntries(ids.map(i=>[i,target.generations[i]])),
        goalVersions: Object.fromEntries(ids.map(i=>[i,target.goalVersions[i] ?? 0])), text: text.trim() }
        : { type: target.type, id, taskId: target.taskId, generation: target.generation,
          item: item ? Number(item) : undefined, text: text.trim() || undefined };
      if (!await write(lesson, command)) return setError(true);
      saved();
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <Dialog open locked={busy} onClose={close} title={goal ?
    en ? "Link to the next lesson" : "Связать со следующим уроком" :
    en ? "Discuss with teacher" : "Разобрать с преподавателем"}>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      {goal ? <><p>{target.name} · {en ? "Exercises" : "Упражнений"} — {ids.length}</p>
        <div className="mb-3 max-h-[28dvh] overflow-auto">
          {target.choices.map(({id,title}) => <label key={id} className="flex items-start gap-2 py-1">
            <input type="checkbox" className="mt-1" checked={ids.includes(id)} disabled={busy}
              onChange={e => setIds(e.target.checked ? [...ids,id] : ids.filter(k=>k!==id))} />
            <span className="min-w-0 break-words">{title}</span>
          </label>)}
        </div></> :
        target.count > 1 && <label className="block mb-3">{en ? "Item" : "Пункт"}
          <select className="input w-full mt-1" value={item} disabled={busy} onChange={e => setItem(e.target.value)}>
            <option value="">{en ? "Whole exercise" : "Всё упражнение"}</option>
            {Array.from({ length: target.count }, (_, i) => <option key={i} value={i+1}>№ {i+1}</option>)}
          </select>
        </label>}
      <label>{goal ? en ? "What will you work on together?" : "Что разберёте на уроке?" :
        en ? "Question (optional)" : "Вопрос по заданию (необязательно)"}
        <textarea maxLength={240} className="textarea mt-1" rows={3} disabled={busy} value={text}
          placeholder={goal ? en ? "We’ll use two phrases from your talk to strengthen your argument." :
            "На уроке возьмём две фразы из монолога и сделаем аргумент убедительнее." : undefined}
          onChange={e => setText(e.target.value)} />
      </label>
      <p className="small muted">{goal ? en ? "Your student will see this note." : "Ученик увидит эту фразу." :
        en ? "You can leave just a flag. This won’t submit your work." : "Можно оставить только отметку. Ответ не будет сдан."}</p>
      {error && <p role="alert" className="alert bad">{en ? "Could not save. Check your connection and reopen the current assignment." : "Не удалось сохранить. Проверьте соединение и откройте задание заново."}</p>}
      <button type="submit" className="btn primary" disabled={busy || (goal && (!text.trim() || !ids.length || ids.length>100))}>
        {goal ? en ? "Save" : "Сохранить" : text.trim() ? en ? "Send question" : "Отправить вопрос" : en ? "Flag for discussion" : "Отметить для разбора"}
      </button>
    </form>
  </Dialog>;
}

export type DiscussionTarget = Target;

export function LessonDiscussion({ lesson, en }: {lesson: string; en: boolean}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<LessonTopic[]>();
  const [active, setActive] = useState<LessonTopic>();
  const [context, setContext] = useState<LessonContext>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const url = active ? route(active.lessonId) + "?topic=" + encodeURIComponent(active.id) : route(lesson) + "?queue=1";
    setError(false);
    fetch(url, { signal: controller.signal, cache: "no-store" }).then(async r => {
      if (!r.ok) throw new Error();
      const result = await r.json();
      if (controller.signal.aborted) return;
      if (active) setContext(result.context);
      else setItems(result.items);
    }).catch(() => { if (!controller.signal.aborted) { setError(true); setItems(undefined); setContext(undefined); } });
    return () => controller.abort();
  }, [lesson, active, open, refresh]);
  const close = () => { setOpen(false); setActive(undefined); setContext(undefined); };
  async function resolve() {
    if (!active || busy) return;
    setBusy(true);
    try {
      if (!await write(active.lessonId, {type:"resolve", id:active.id})) throw new Error();
      setItems(prev => prev?.filter(t => t.id !== active.id));
      setActive(undefined);
    } catch { setError(true); }
    finally { setContext(undefined); setBusy(false); }
  }
  const title = en ? "Discuss in class" : "Разобрать на уроке";
  return <>
    <button className="btn sm secondary lesson-review" type="button" onClick={() => {setItems(undefined);setOpen(true);}}>
      <Icon name="msg" size="sm" />{title}{!!items?.length && <span className="count">{items.length}</span>}
    </button>
    {open && <Dialog open onClose={close} locked={busy} title={title}>
      <p className="small muted">{en ? "Private view · Only you can see this list" : "Только для вас · Ученики не видят этот список"}</p>
      {error ? <div role="alert">{changed(en)} <button type="button" className="btn tinted sm"
        onClick={() => { setActive(undefined); setRefresh(n => n+1); }}>{en ? "Refresh" : "Обновить"}</button></div>
        : active && context ? <div className="break-words whitespace-pre-wrap">
          <h3>{active.title}{active.item ? " · № " + active.item : ""}</h3>
          <div className="small muted">{active.student} · {active.source}</div>
          {active.text && <p className="alert">{active.text}</p>}
          <p>{context.prompt}</p>
          <b>{en ? "Student answer" : "Ответ ученика"}</b>
          {context.audio && <audio className="my-3 w-full" controls preload="none" src={context.audio} />}
          <p>{context.answer || (!context.audio && (en ? "No answer yet" : "Ответ пока не заполнен"))}</p>
          {context.comment && <><b>{en ? "Comment" : "Комментарий"}</b><p>{context.comment}</p></>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn primary sm" disabled={busy} onClick={() => void resolve()}>{en ? "Discussed" : "Разобрали"}</button>
            <button type="button" className="btn secondary sm" disabled={busy} onClick={close}>{en ? "Keep for later" : "Оставить на потом"}</button>
          </div>
        </div> : active || !items ? <p role="status">{en ? "Loading…" : "Загрузка…"}</p> :
          !items.length ? <p>{en ? "No items to discuss yet." : "Пока нет вопросов для разбора."}</p> :
          <div className="grid gap-3">{items.map(topic => <button key={topic.id} type="button"
            className="card text-left w-full min-w-0 break-words" onClick={() => setActive(topic)}>
            <span className="block small muted">{topic.student} · {new Date(topic.date).toLocaleDateString(en ? "en-GB" : "ru-RU")} · {topic.source}</span>
            <b>{topic.title}{topic.item ? " · № " + topic.item : ""}</b>
            <span className="block small">{topic.reason === "help" ? en ? "Student request" : "Просьба ученика" : en ? "Lesson goal" : "Цель урока"}</span>
            {topic.text && <span className="block mt-1">{topic.text}</span>}
          </button>)}</div>}
    </Dialog>}
  </>;
}
