"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import { addDraftTasks, bookCreate, bookPlan, splitToTasks } from "@/lib/ai/actions";
import type { DraftTask } from "@/lib/ai/tasks";
import { COURSE_CATEGORIES, MAX_SECTION_TITLE, sectionTitle, TYPES, type Rubric } from "@/lib/tasks/catalog";
import { countBySection, inspectLessonImport, parseImport, wordCount, MAX_TASKS, type ImpIssue, type ImpMeta, type ImpTask, type ImportMode, type ImportDestination } from "@/lib/tasks/import-json";
import { importBookLimitIssue, validateImportTask } from "@/lib/tasks/builder-import-validation";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { JsonImportInstructions } from "./JsonImportInstructions";

/** Текст из файла (Word, PDF, PowerPoint, фото) — через /api/ai/extract. */
export async function extractFileResult(f: File, purpose?: "course-outline"): Promise<{ text: string; ocr: boolean }> {
  const fd = new FormData();
  fd.append("file", f);
  if (purpose) fd.append("purpose", purpose);
  const r = await fetch("/api/ai/extract", { method: "POST", body: fd });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "fail");
  return { text: j.text, ocr: j.ocr === true };
}

export async function extractFile(file: File): Promise<string> {
  return (await extractFileResult(file)).text;
}

const looksJson = (value: string) => /^[\s]*(?:[`]{3}(?:json)?\s*)?[\[{]/i.test(value);
const ACCEPT = ".docx,.pptx,.pdf,.txt,.md,.json,image/png,image/jpeg,image/webp";

function DraftList({ tasks, picked, setPicked }: { tasks: DraftTask[]; picked: Set<number>; setPicked: (s: Set<number>) => void }) {
  const { lang } = useT();
  return (
    <div className="pick" style={{ maxHeight: 360 }}>
      {tasks.map((x, i) => { const check = validateImportTask(x, lang); return (
        <label key={i} className="drafttask">
          <input type="checkbox" checked={picked.has(i)} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(i); else n.delete(i); setPicked(n); }} />
          <span className="grow">
            <span className="pill grey">{lang === "en" ? TYPES[x.type].en : TYPES[x.type].ru}</span>{x.section === "homework" && <span className="pill orange ml-1">{lang === "en" ? "Homework" : "Домашка"}</span>}{x.teacherOnly && <span className="pill ml-1">{lang === "en" ? "Teacher only" : "Только учителю"}</span>}
            <b className="block mt-1">{x.title || "—"}</b>
            <span className="small muted whitespace-pre-line line-clamp-3">{x.content}</span>
            {!check.ok && <span className="small text-bad block" role="status">{check.error}</span>}
          </span>
        </label>
      ); })}
    </div>
  );
}

/** Сводка файла перед загрузкой: сколько заданий уйдёт в урок, домашку и новые слова, и что пропущено. */
function ImportSummary({ tasks, issues }: { tasks: ImpTask[]; issues: ImpIssue[] }) {
  const { t } = useT();
  const c = countBySection(tasks), w = wordCount(tasks.filter((x) => x.section === "words"));
  return (
    <div className="impsum">
      <span><b>{t("ai.impLesson")}</b> {c.lesson}</span><span><b>{t("ai.impHw")}</b> {c.homework}</span><span><b>{t("ai.impWords")}</b> {c.words}{w ? ` (${t("ai.impWordsN", { n: w })})` : ""}</span>
      {issues.length > 0 && (
        <details className="w-full"><summary className="small text-bad">{t("ai.impIssues", { n: issues.length })}</summary>
          <ul className="small mt-1 mb-0">{issues.map((x, i) => <li key={i}>{x.n === 0 ? `${x.title || "—"}: ${t("ai.impWhy.empty")}` : t("ai.impIssue", { n: x.n, title: x.title || "—", why: t(`ai.impWhy.${x.reason}` as "ai.impWhy.type") })}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

/** «Импорт» в конструкторе: файл или вставленный текст → задания урока. */
type Part = "lesson" | "homework" | "words";
type ImportResult = { lessonId:string; section:Part; rubricId:string|null; n:number };
type ImportTargetTask = {id:string;title:string;section:Part;rubricId:string|null};
export function ImportDialog({ lessonId, section, rubricId, onClose, onDone, hasTasks = false, at, rubrics, existingTasks = [] }: { lessonId: string; section: Part; rubricId: string | null; onClose: () => void; onDone: (result?:ImportResult) => void; hasTasks?: boolean; at?: number; rubrics?: Rubric[]; existingTasks?: ImportTargetTask[] }) {
  // Course-level and historical insertion entry points retain their existing contract.
  const smart = at === undefined && rubrics !== undefined;
  const { t, lang } = useT();
  const L = (ru:string,en:string) => lang === "en" ? en : ru;
  const [text, setText] = useState("");
  const [tasks, setTasks] = useState<DraftTask[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [fromJson, setFromJson] = useState(false);
  const [replace, setReplace] = useState(false);
  const [meta, setMeta] = useState<ImpMeta | undefined>();
  const [issues, setIssues] = useState<ImpIssue[]>([]);
  const [result, setResult] = useState<{ by: Record<string, number>; failed: { title: string; error: string }[]; skipped: number } | null>(null);
  const [mode,setMode] = useState<ImportMode>("lesson");
  const [name,setName] = useState("");
  const [placement,setPlacement] = useState<"current"|"new">(hasTasks?"new":"current");
  const [target,setTarget] = useState(section==="lesson" ? "lesson:"+(rubricId ?? rubrics?.[0]?.id ?? "") : section);
  const [before,setBefore] = useState("");
  const [mergeId,setMergeId] = useState("");
  const [allowDuplicates,setAllowDuplicates] = useState(false);
  const pendingWrite = useRef(false);
  const [sourceName,setSourceName] = useState("");
  const collision = rubrics?.find(r => sectionTitle(r.title).toLowerCase()===sectionTitle(name).toLowerCase());
  const destSection:Part = target === "homework" || target === "words" ? target : "lesson";
  const destRubric = destSection==="lesson" ? target.slice("lesson:".length)||null : null;
  const destTasks = existingTasks.filter(x => x.section===destSection && (destSection!=="lesson" || x.rubricId===destRubric || (!x.rubricId && destRubric===rubrics?.[0]?.id)));
  const code = (e: unknown) => { const c = String((e as Error).message); return ["limit", "tariff", "off", "fail", "type", "size"].includes(c) ? t(`ai.err.${c}` as "ai.err.fail") : c; };
  const decode = (raw:string) => {
    setErr(null);setReplace(false);setMeta(undefined);setIssues([]);setFromJson(false);setAllowDuplicates(false);setMergeId("");setBefore("");
    const plan = parseImport(raw);
    if (!plan) { if (looksJson(raw)) setErr(t("ai.jsonBad")); return false; }
    const info = inspectLessonImport(raw,plan);
    if (smart && (!info || info.multiple)) { setErr(L("Файл содержит несколько уроков или неизвестный тип импорта. Используйте импорт книги для нескольких уроков.","The file contains multiple lessons or an unknown import type. Use book import for multiple lessons.")); return false; }
    const all = plan.units.flatMap(u=>u.lessons.flatMap(l=>l.tasks));
    setTasks(all);setPicked(new Set(all.map((_,i)=>i)));setFromJson(true);setMeta(plan.units[0]?.lessons[0]?.meta);setIssues(plan.issues??[]);
    if (smart && info) {setMode(info.mode);setName(info.title||"");setPlacement(hasTasks?"new":"current");}
    return true;
  };
  const read = async (f?: File) => {
    if (!f || busy) return;
    setSourceName(f.name);setErr(null);
    if (/\.json$/i.test(f.name)) {
      try {const raw=await f.text();setText(raw);if(smart)decode(raw);}
      catch(e){setErr(code(e));}
      return;
    }
    setBusy(t("ai.reading"));
    try { setText(await extractFile(f)); } catch (e) { setErr(code(e)); } finally { setBusy(null); }
  };
  const split = async () => {
    if(decode(text)) return;
    if(looksJson(text))return;
    setBusy(t("ai.splitting"));setErr(null);
    const r=await splitToTasks(text).catch(()=>({ok:false as const,error:t("ai.err.fail")}));
    setBusy(null);
    if(r.ok){setTasks(r.tasks);setPicked(new Set(r.tasks.map((_,i)=>i)));if(smart){setMode("exercises");setName("");}}else setErr(r.error);
  };
  const selected = tasks?.filter((_,i)=>picked.has(i))??[];
  const invalidSection = smart && mode==="section" && selected.some(x=>x.section==="homework"||x.section==="words");
  const nameMissing = smart && ((mode==="section"&&!sectionTitle(name)) || (mode==="lesson"&&placement==="new"&&!name.trim()));
  const collisionUnresolved = smart && mode==="section" && collision && mergeId!==collision.id;
  const summaryTasks = smart && mode==="exercises" ? selected.map(x=>({...x,section:destSection})) : smart && mode==="section" ? selected.map(x=>({...x,section:"lesson" as const})) : selected;
  const invalidSelected = selected.flatMap((task,i)=>{const checked=validateImportTask(task,lang);return checked.ok?[]:[{title:task.title||String(i+1),error:checked.error}];});
  const add=async()=>{
    if(pendingWrite.current)return;
    if(selected.length>MAX_TASKS){setErr(L("Выберите не более 300 заданий за один импорт.","Select no more than 300 tasks per import."));return;}
    if (smart && issues.length) {setErr(L("Исправьте перечисленные ошибки файла перед импортом.","Fix the listed file errors before importing."));return;}
    if (replace && (issues.length>0 || selected.length!==tasks?.length)) {setErr(L("Для полной замены нужны все задания исправного файла.","A full replacement requires every task in a valid file."));return;}
    for(const [i,task] of selected.entries()){const validation=validateImportTask(task,lang);if(!validation.ok){setErr((task.title||String(i+1))+": "+validation.error);return;}}
    if(selected.some(task=>sectionTitle(task.part).length>MAX_SECTION_TITLE)){setErr(t("bld.secTitleTooLong",{max:MAX_SECTION_TITLE}));return;}
    if (invalidSection||nameMissing||collisionUnresolved) return;
    if(replace&&!confirm(L("Заменить неиспользованный урок этим файлом? Назначенные уроки и работы учеников защищены от замены.","Replace the unused lesson with this file? Assigned lessons and existing student work are protected from replacement.")))return;
    let destination:ImportDestination|undefined;
    if(smart)destination=mode==="lesson"?{mode,title:name,placement,allowDuplicates}:mode==="section"?{mode,title:name,mergeId:mergeId||undefined,allowDuplicates}:{mode,beforeTaskId:before||undefined,allowDuplicates};
    pendingWrite.current=true;setBusy(t("common.saving"));setErr(null);
    const r=await addDraftTasks(lessonId,smart&&mode==="exercises"?destSection:section,smart&&mode==="exercises"?destRubric:rubricId,selected,fromJson&&replace&&at===undefined,fromJson&&at===undefined&&(!smart||mode==="lesson")?meta:undefined,at,destination).catch(()=>({ok:false as const,error:t("bld.uploadErr")}));
    setBusy(null);pendingWrite.current=false;
    if(!r.ok){
      setErr(r.error==="answers"?L("Урок уже назначен или связан с историей ученика. Добавьте задания либо импортируйте файл в новый урок.","This lesson is already assigned or has student history. Add new tasks instead, or import into a new lesson."):
      r.error==="section-conflict"?L("Секция с таким названием уже есть. Выберите другое название или существующую секцию.","A section with this name exists. Rename it or select the existing section."):
      r.error==="import-duplicate"?L("Найдены совпадающие задания. Если повтор нужен намеренно, разрешите дубли ниже.","Identical exercises found. Allow duplicates below only if intentional."):r.error);return;
    }
    onDone(r);
    const res=r as {by?:Record<string,number>;failed?:{title:string;error:string}[]};
    if(smart){onClose();return;}
    if(fromJson||res.failed?.length)setResult({by:res.by??{},failed:res.failed??[],skipped:issues.length+((tasks?.length??0)-selected.length)});else onClose();
  };
  return <Dialog open locked={busy===t("common.saving")} onClose={()=>{if(!pendingWrite.current)onClose();}} title={at!==undefined?t("bld.attach"):t("bld.import")} wide>
    {result?<><div className="impsum ok"><Icon name="check" size="sm"/><span>{t("ai.impDone",{l:result.by.lesson??0,h:result.by.homework??0,w:result.by.words??0})}</span></div>
      {result.skipped>0&&<p className="small text-bad" role="status">{L("Не импортировано (пропущено/снята галочка): ","Not imported (skipped/unselected): ")}{result.skipped}</p>}
      {result.failed.length>0&&<ul className="small mt-2 mb-0">{result.failed.map((f,i)=><li key={i}>{f.title||"—"}: {f.error}</li>)}</ul>}
      <div className="actions"><button className="btn primary" onClick={onClose}>{t("ai.impOk")}</button></div></>:<>
    {!tasks?<><p className="muted mt-0">{smart?L("Загрузите JSON урока, секции или упражнений. Формат определится автоматически.","Upload a lesson, section or exercises JSON file. The format is detected automatically."):at!==undefined?t("ai.importOneLead"):t("ai.importLead")}</p>
      {smart?<details className="mb-3"><summary className="cursor-pointer small">{L("Инструкции для ИИ","Instructions for AI")}</summary><div className="mt-2"><JsonImportInstructions/><JsonImportInstructions scope="section"/><JsonImportInstructions scope="exercises"/></div></details>:<JsonImportInstructions/>}
      <label className="upl" onDragOver={smart?e=>e.preventDefault():undefined} onDrop={smart?e=>{e.preventDefault();if(e.dataTransfer.files.length===1)void read(e.dataTransfer.files[0]);else setErr(L("Выберите один файл.","Choose one file."));}:undefined}><Icon name="clip"/>{busy===t("ai.reading")?busy:smart?L("Выбрать или перетащить файл","Choose or drop a file"):t("ai.chooseFile")}<input type="file" hidden accept={ACCEPT} onChange={(e)=>read(e.target.files?.[0])}/></label>
      <div className="field mt-3"><label htmlFor="imp-t" className="small muted">{t("ai.orPaste")}</label><textarea id="imp-t" className="textarea" style={{minHeight:smart?110:200}} value={text} onChange={e=>setText(e.target.value)} onPaste={smart?e=>{const raw=e.clipboardData.getData("text");if(looksJson(raw)&&!text.trim()){e.preventDefault();setText(raw);decode(raw);}}:undefined}/></div>
    </>:tasks.length?<>
      {smart&&<div className="field mb-3">
        {sourceName&&<span className="small muted">{sourceName}</span>}
        <label className="small muted" htmlFor="imp-mode">{L("Что импортируем","Import as")}</label>
        <select id="imp-mode" className="select" value={mode} onChange={e=>{setMode(e.target.value as ImportMode);setMergeId("");setBefore("");setReplace(false);setErr(null);setAllowDuplicates(false);}}>
          <option value="lesson">{L("Целый урок","Full lesson")}</option><option value="section">{L("Новая секция","New section")}</option><option value="exercises">{L("Упражнения","Exercises")}</option>
        </select>
        {mode==="lesson"&&<><label className="field mt-2"><span className="flabel">{L("Название урока","Lesson title")}</span><input className="input" value={name} onChange={e=>setName(e.target.value)} maxLength={160}/></label>
          {hasTasks&&<label className="field"><span className="flabel">{L("Куда добавить","Destination")}</span><select className="select" value={replace?"replace":placement} onChange={e=>{setReplace(e.target.value==="replace");setPlacement(e.target.value==="new"?"new":"current");}}>
            <option value="new">{L("Создать новый урок","Create a new lesson")}</option><option value="current">{L("Добавить новые секции в текущий урок","Add new sections to the current lesson")}</option><option value="replace">{L("Заменить неиспользованный урок","Replace unused lesson")}</option>
          </select></label>}
          <span className="small muted">{placement==="new"?L("Новый урок в том же юните. Текущий останется без изменений.","New lesson in the same unit. Current lesson stays unchanged."):replace?L("Замена доступна только без истории учеников.","Replacement only without student history."):hasTasks?L("Новые секции будут добавлены; совпадающие названия получат суффикс.","New sections are appended; matching names receive a suffix."):L("Заполняем текущий урок.","Fill the current lesson.")}</span>
        </>}
        {mode==="section"&&<><label className="field mt-2"><span className="flabel">{L("Название секции","Section title")}</span><input className="input" value={name} onChange={e=>{setName(e.target.value);setMergeId("");}} maxLength={MAX_SECTION_TITLE}/></label>
          {collision&&<div className="hint"><p>{L("Такая секция уже существует.","This section already exists.")}</p><button className="btn secondary sm" onClick={()=>{let i=2,n=sectionTitle(name),base=n;const used=new Set(rubrics?.map(r=>sectionTitle(r.title).toLowerCase()));while(used.has(n.toLowerCase())){const suffix=" ("+(i++)+")";n=base.slice(0,MAX_SECTION_TITLE-suffix.length)+suffix;}setName(n);setMergeId("");}}>{L("Создать отдельную секцию","Create separate section")}</button> <button className={mergeId?"btn primary sm":"btn secondary sm"} onClick={()=>setMergeId(collision.id)}>{L("Дополнить существующую","Add to existing")}</button></div>}
          <span className="small muted">{mergeId?L("Добавим в конец существующей секции.","Append to the existing section."):L("Новая секция будет последней.","New section will be added last.")}</span>
          {invalidSection&&<p className="small text-bad">{L("В файле есть домашка или новые слова. Выберите режим целого урока или снимите галочки с этих карточек.","The file contains homework or words. Choose full lesson or unselect those cards.")}</p>}
        </>}
        {mode==="exercises"&&<><label className="field mt-2"><span className="flabel">{L("Добавить в","Add to")}</span><select id="imp-target" aria-label={L("Добавить в","Add to")} className="select" value={target} onChange={e=>{setTarget(e.target.value);setBefore("");setAllowDuplicates(false);}}>
          {(rubrics?.length?rubrics:[{id:"",title:"Lead-in"}]).map(r=><option key={r.id} value={"lesson:"+r.id}>{r.title}</option>)}<option value="homework">{t("ai.impHw")}</option><option value="words">{t("ai.impWords")}</option>
        </select></label>
        <details><summary className="small cursor-pointer">{L("Место вставки","Insertion position")}</summary><select id="imp-position" aria-label={L("Место вставки","Insertion position")} className="select" value={before} onChange={e=>setBefore(e.target.value)}><option value="">{L("В конец секции","End of section")}</option>{destTasks.map((task,i)=><option key={task.id} value={task.id}>{L("Перед заданием ","Before task ")}{i+1}: {task.title||"—"}</option>)}</select></details></>}
        <label className="small"><input type="checkbox" checked={allowDuplicates} onChange={e=>setAllowDuplicates(e.target.checked)}/> {L("Разрешить совпадающие задания (если это намеренный повтор)","Allow identical exercises (intentional repeats)")}</label>
      </div>}
      {fromJson&&<ImportSummary tasks={summaryTasks as ImpTask[]} issues={issues}/>}
      {(!smart||mode==="lesson")&&meta?.teacher&&<p className="small m-0 mb-2"><Icon name="lock" size="sm"/> {hasTasks&&!replace&&(!smart||placement!=="new")?L("При добавлении заданий данные существующего урока сохраняются.","Adding tasks keeps the existing lesson metadata."):t("ai.jsonTeacher")}</p>}
      {smart&&invalidSelected.length>0&&<ul className="small text-bad" role="status">{invalidSelected.map((x,i)=><li key={i}>{x.title}: {x.error}</li>)}</ul>}
      {smart?<details className="mt-2"><summary className="small cursor-pointer">{L("Задания в файле","Exercises in file")} ({picked.size}/{tasks.length})</summary><DraftList tasks={tasks} picked={picked} setPicked={setPicked}/></details>:<DraftList tasks={tasks} picked={picked} setPicked={setPicked}/>}
      {!smart&&fromJson&&hasTasks&&at===undefined&&<div className="impmode mt-3" role="radiogroup" aria-label={t("ai.replace")}><label><input type="radio" checked={replace} onChange={()=>setReplace(true)}/><span><b>{L("Заменить урок целиком","Replace the entire lesson")}</b><span className="block small muted">{L("Доступно только для неиспользованного урока без ученической истории.","Available only for an unused lesson without student history.")}</span></span></label><label><input type="radio" checked={!replace} onChange={()=>setReplace(false)}/><span><b>{t("ai.appendAll")}</b><span className="block small muted">{t("ai.appendHint")}</span></span></label></div>}
    </>:<p className="hint">{t("ai.noTasks")}</p>}
    {err&&<div className="alert mt-3" role="alert">{err}</div>}
    <div className="actions">{tasks&&<button className="btn secondary" disabled={!!busy} onClick={()=>{setTasks(null);setErr(null);}}>{t("common.back")}</button>}
      {!tasks?<button className="btn primary" disabled={!text.trim()||!!busy} onClick={split}>{looksJson(text)?<><Icon name="check" size="sm"/>{t("ai.jsonUse")}</>:<><Icon name="spark" size="sm"/>{busy??t("ai.split")}</>}</button>:
      <button className="btn primary" disabled={!picked.size||!!busy||!!invalidSection||!!nameMissing||!!collisionUnresolved||(smart&&(issues.length>0||invalidSelected.length>0))} onClick={add}>{busy??t("ai.addN",{n:picked.size})}</button>}
    </div></>}
  </Dialog>;
}

type Plan = { units: { title: string; lessons: { title: string; tasks: DraftTask[]; meta?: ImpMeta }[] }[] };
type BookFile = { name: string; role: string; text: string | null; err?: string };

/** «Из учебника»: Student’s Book, Workbook, Teacher’s Book → курс; проверка урок за уроком перед созданием. */
export function BookDialog({ courseId, onClose }: { courseId?: string; onClose: () => void }) {
  const { t, lang } = useT();
  const router = useRouter();
  const [files, setFiles] = useState<BookFile[]>([]);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set()); // снятые уроки «u-l»
  const [bookIssues, setBookIssues] = useState<ImpIssue[]>([]); // пропущенные задания готового JSON
  const [open, setOpen] = useState<string | null>("0-0");
  const [f, setF] = useState({ title: "", level: "", category: "general" });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const roles = [["student", "Student’s Book"], ["workbook", "Workbook"], ["teacher", "Teacher’s Book"]] as const;

  const addFiles = async (picked: FileList | null) => {
    const list = picked ? [...picked] : []; // копия: поле выбора файла очищается сразу после выбора
    if (!list.length) return;
    // готовый JSON курса или уроков — план сразу, без ИИ
    const js = list.find((x) => /\.json$/i.test(x.name));
    if (js) {
      if (list.length !== 1) { setErr(lang === "en" ? "Choose one JSON file at a time." : "Выберите один JSON-файл за раз."); return; }
      const p = parseImport(await js.text());
      if (!p) { setErr(t("ai.jsonBad")); return; }
      setF((x) => ({ ...x, title: x.title || p.title || js.name.replace(/\.json$/i, ""), level: x.level || p.level || "" }));
      setPlan({ units: p.units }); setBookIssues(p.issues ?? []); setOff(new Set()); return;
    }
    const fresh = list.map((x) => ({ name: x.name, role: /work ?book|wb/i.test(x.name) ? "workbook" : /teacher|tb\b/i.test(x.name) ? "teacher" : "student", text: null as string | null }));
    setFiles((a) => [...a, ...fresh]);
    const first = list[0].name;
    if (!f.title) setF((x) => ({ ...x, title: first.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 80) }));
    setBusy(t("ai.reading"));
    for (const file of list) {
      try { const text = await extractFile(file); setFiles((a) => a.map((x) => (x.name === file.name && x.text === null ? { ...x, text } : x))); }
      catch (e) { const c = String((e as Error).message); setFiles((a) => a.map((x) => (x.name === file.name && x.text === null ? { ...x, text: "", err: ["limit", "tariff", "off", "fail", "type", "size"].includes(c) ? t(`ai.err.${c}` as "ai.err.fail") : c } : x))); }
    }
    setBusy(null);
  };
  const analyse = async () => {
    setBusy(t("ai.splitting")); setErr(null);
    const r = await bookPlan(files.filter((x) => x.text).map((x) => ({ role: x.role, name: x.name, text: x.text! }))).catch(() => ({ ok: false as const, error: t("ai.err.fail") }));
    setBusy(null);
    if (r.ok) { setPlan({ units: r.units }); setBookIssues([]); setOff(new Set()); } else setErr(r.error);
  };
  const create = async () => {
    if (!plan) return;
    if (bookIssues.length) { setErr(lang === "en" ? "Fix the listed JSON import errors before creating the course." : "Исправьте перечисленные ошибки JSON перед созданием курса."); return; }
    const kept = { units: plan.units.map((u, ui) => ({ ...u, lessons: u.lessons.filter((_, li) => !off.has(`${ui}-${li}`)) })).filter((u) => u.lessons.length) };
    const limit = importBookLimitIssue(kept, lang);
    if (limit) { setErr(limit); return; }
    for (const unit of kept.units) for (const lesson of unit.lessons) for (const task of lesson.tasks) {
      const validation = validateImportTask(task, lang);
      if (!validation.ok) { setErr(lesson.title + ": " + (task.title || "—") + ": " + validation.error); return; }
    }
    if (kept.units.some(unit => unit.lessons.some(lesson => lesson.tasks.some(task => sectionTitle(task.part).length > MAX_SECTION_TITLE)))) {
      setErr(t("bld.secTitleTooLong", { max: MAX_SECTION_TITLE }));
      return;
    }
    setBusy(t("common.saving")); setErr(null);
    const r = await bookCreate(kept, courseId ? { courseId } : f).catch(() => ({ ok: false as const, error: t("bld.uploadErr") }));
    setBusy(null);
    if (r.ok) { onClose(); router.push(`/teacher/courses/${r.id}`); } else setErr(r.error);
  };
  const total = plan ? plan.units.reduce((a, u, ui) => a + u.lessons.filter((_, li) => !off.has(`${ui}-${li}`)).length, 0) : 0;

  return (
    <Dialog open onClose={onClose} title={t("crs.fromBook")} wide>
      {!plan ? (
        <>
          <p className="muted mt-0">{t("ai.bookLead")}</p>
          <JsonImportInstructions />
          {files.map((x, i) => (
            <div key={i} className="bookfile">
              <Icon name="book" size="sm" /><span className="grow truncate">{x.name}{x.text === null ? ` · ${t("ai.reading")}` : x.err ? ` · ${x.err}` : ` · ${t("ai.chars", { n: x.text.length })}`}</span>
              <select className="select" style={{ width: 170 }} value={x.role} aria-label={t("ai.role")} onChange={(e) => setFiles((a) => a.map((y, j) => (j === i ? { ...y, role: e.target.value } : y)))}>{roles.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              <button type="button" className="iconbtn" aria-label={t("common.delete")} onClick={() => setFiles((a) => a.filter((_, j) => j !== i))}>✕</button>
            </div>
          ))}
          <label className="upl mt-2"><Icon name="plus" />{t("ai.addBookFiles")}<input type="file" hidden multiple accept={ACCEPT} onChange={(e) => { void addFiles(e.target.files); e.target.value = ""; }} /></label>
          {!courseId && (
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <div className="field sm:col-span-1"><label htmlFor="bk-t">{t("crs.title")}</label><input id="bk-t" className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
              <div className="field"><label htmlFor="bk-l">{t("prof.level")}</label><input id="bk-l" className="input" value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })} placeholder="B1" /></div>
              <div className="field"><label htmlFor="bk-c">{t("crs.category")}</label><select id="bk-c" className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{COURSE_CATEGORIES.map((c) => <option key={c[0]} value={c[0]}>{lang === "en" ? c[1] : c[2]}</option>)}</select></div>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="muted mt-0">{t("ai.bookCheck")}</p>
          {plan.units.some((u) => u.lessons.some((l) => l.tasks.some((x) => x.section && x.section !== "lesson"))) || bookIssues.length ? <ImportSummary tasks={plan.units.flatMap((u) => u.lessons.flatMap((l) => l.tasks)) as ImpTask[]} issues={bookIssues} /> : null}
          <div className="pick" style={{ maxHeight: 420 }}>
            {plan.units.map((u, ui) => (
              <div key={ui} className="mb-3">
                <div className="cardtitle">{u.title}</div>
                {u.lessons.map((l, li) => {
                  const k = `${ui}-${li}`;
                  return (
                    <div key={k} className="booklesson">
                      <div className="flex items-center gap-2">
                        <input type="checkbox" checked={!off.has(k)} aria-label={l.title} onChange={(e) => { const n = new Set(off); if (e.target.checked) n.delete(k); else n.add(k); setOff(n); }} />
                        <button type="button" className="grow text-left font-semibold" onClick={() => setOpen(open === k ? null : k)}>{l.title}</button>
                        <span className="small muted">{t("ai.nTasks", { n: l.tasks.length })}</span>
                      </div>
                      {open === k && (
                        <ul className="ainotes mt-2">
                          {l.tasks.map((x, i) => { const checked = validateImportTask(x, lang); return <li key={i}><span><span className="pill grey">{lang === "en" ? TYPES[x.type].en : TYPES[x.type].ru}</span> {x.title || x.content.slice(0, 80)}{!checked.ok && <span className="small text-bad block">{checked.error}</span>}</span></li>; })}
                          {!l.tasks.length && <li className="muted">—</li>}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
            {!plan.units.length && <p className="hint">{t("ai.noTasks")}</p>}
          </div>
        </>
      )}
      {err && <div className="alert mt-3">{err}</div>}
      <div className="actions">
        {plan ? <button className="btn secondary" onClick={() => setPlan(null)}>{t("common.back")}</button> : <button className="btn secondary" onClick={onClose}>{t("common.cancel")}</button>}
        {!plan
          ? <button className="btn primary" disabled={!files.some((x) => x.text) || !!busy || (!courseId && !f.title.trim())} onClick={analyse}><Icon name="spark" size="sm" />{busy ?? t("ai.analyse")}</button>
          : <button className="btn primary" disabled={!total || !!busy} onClick={create}>{busy ?? (courseId ? t("ai.addLessons", { n: total }) : t("ai.createCourse", { n: total }))}</button>}
      </div>
    </Dialog>
  );
}
