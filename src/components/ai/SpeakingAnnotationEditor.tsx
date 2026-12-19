"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { isSpeechObservation, SPEAKING_MANUAL_CATEGORIES, type CheckResult, type Edit, type SpeakingManualCategory } from "@/lib/ai/check-core";
import { timingForSpan, type WordTiming } from "@/lib/ai/speechkit-transcript";
import { useT } from "@/lib/i18n/client";
import { RawSpeakingTranscript, SpeakingFeedback, speakingReviewAnnotations } from "./SpeakingFeedback";

type Fragment = { start: number; end: number };
type Selection = Fragment & { x: number; y: number; above: boolean };
type RemarkFields = Pick<Edit, "corrected" | "explanation"> & { category: SpeakingManualCategory };

function RemarkForm({ original, edit, onSave, onCancel, onDelete, pending }: {
  original: string; edit?: Edit; onSave: (fields: RemarkFields) => void; onCancel: () => void;
  onDelete?: () => void; pending: boolean;
}) {
  const { t } = useT();
  const [category, setCategory] = useState(edit?.category ?? "");
  const [corrected, setCorrected] = useState(edit?.corrected ?? "");
  const [explanation, setExplanation] = useState(edit?.explanation ?? "");
  const valid = !!category && (!!explanation.trim() || (!!corrected.trim() && corrected.trim() !== original));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid && !pending) onSave({ category: category as SpeakingManualCategory, corrected: corrected.trim(), explanation: explanation.trim() });
  };
  return <form className="speech-remark-inputs" onSubmit={submit} onKeyDown={(event) => {
    if (event.key === "Escape" && !pending) { event.preventDefault(); onCancel(); }
  }}>
    <label className="field">{t("air.category")}
      <select className="select sm" autoFocus required value={category} onChange={(event) => setCategory(event.target.value as SpeakingManualCategory)}>
        <option value="" disabled>{t("air.speechChooseCategory")}</option>
        {SPEAKING_MANUAL_CATEGORIES.map((item) => <option key={item} value={item}>{t(`air.cat.${item}`)}</option>)}
      </select>
    </label>
    <label className="field">{t("pl.annotationOriginal")}
      <span className="speech-remark-quote">{original}</span>
    </label>
    <label className="field">{t("pl.annotationProposed")}
      <input className="input sm" maxLength={1000} value={corrected} onChange={(event) => setCorrected(event.target.value)} />
    </label>
    <label className="field">{t("air.expl")}
      <textarea className="textarea sm" rows={2} maxLength={600} value={explanation} onChange={(event) => setExplanation(event.target.value)} />
    </label>
    <div className="flex flex-wrap gap-2">
      <button type="submit" className="btn primary sm" disabled={pending || !valid}>{t("common.save")}</button>
      <button type="button" className="btn plain sm" disabled={pending} onClick={onCancel}>{t("common.cancel")}</button>
      {onDelete && <button type="button" className="btn plain sm" disabled={pending} onClick={onDelete}>{t("common.delete")}</button>}
    </div>
  </form>;
}

function TranscriptCorrection({ original, value, cancel, apply, pending }: {
  original:string; value:string; cancel:()=>void; apply:(value:string)=>void; pending:boolean;
}) {
  const {lang,t}=useT();
  const [next,setNext]=useState(value);
  return <form className="speech-remark-inputs" onSubmit={e=>{e.preventDefault(); if(!pending) apply(next.trim());}}>
    <span>{original}</span>
    <label>{lang==="ru"?"Что сказано на записи":"What the speaker said"}
      <input autoFocus className="input" value={next} maxLength={1000} onChange={e=>setNext(e.target.value)}/>
    </label>
    <div className="flex flex-wrap gap-2">
      <button className="btn primary sm" disabled={pending || next.trim()===original || !next.trim()}>{t("common.save")}</button>
      <button type="button" className="btn secondary sm" disabled={pending} onClick={cancel}>{t("common.cancel")}</button>
    </div>
  </form>;
}

export function SpeakingAnnotationEditor({ text, raw, work, pending, save, recording, times, replace }: {
  recording?:string; times?: WordTiming[]; replace?:(edit:Fragment & {original:string},value:string)=>void;
  text: string; raw?: string; work: CheckResult; pending: boolean;
  save: (edits: Edit[]) => Promise<boolean>;
}) {
  const { t, lang } = useT();
  const ru=lang==="ru";
  const [filter,setFilter]=useState<string>("all");
  const [listEditor,setListEditor]=useState(false);
  const [mode,setMode]=useState<"edit"|"replace"|"language">("edit");
  const [correctSelection,setCorrectSelection]=useState(false);
  const player=useRef<HTMLAudioElement>(null);
  const stopAt=useRef<number | null>(null);
  const timing = (edit:Edit) => timingForSpan(text,times ?? [],edit.start,edit.end);
  const play = (edit:Edit) => {
    const audio=player.current;
    if (!audio) return;
    const span=timing(edit);
    audio.hidden=false;
    audio.pause();
    audio.currentTime=span ? Math.max(0,span.fromMs/1000-1.2) : 0;
    stopAt.current=span ? span.toMs/1000+1.2 : null;
    audio.scrollIntoView({block:"nearest"});
    void audio.play().catch(()=>audio.focus());
  };
  const anchor = useRef<HTMLDivElement>(null);
  const passage = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [adding, setAdding] = useState<Fragment | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [overlap, setOverlap] = useState(false);
  const keyboardHelp = useId();
  const closeForm = () => { setAdding(null); setEditing(null); setOverlap(false); setCorrectSelection(false); if(!listEditor) passage.current?.focus(); };

  useEffect(() => {
    if (adding || editing !== null || pending) return;
    const update = () => {
      const selected = window.getSelection(), content = passage.current, container = anchor.current;
      if (!content || !container || !selected?.rangeCount || selected.isCollapsed) { setSelection(null); return; }
      const range = selected.getRangeAt(0);
      if (!content.contains(range.startContainer) || !content.contains(range.endContainer)) { setSelection(null); return; }
      const before = document.createRange();
      before.selectNodeContents(content);
      before.setEnd(range.startContainer, range.startOffset);
      const start = before.toString().length;
      const original = range.toString();
      const backwards = selected.focusNode === range.startContainer && selected.focusOffset === range.startOffset;
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
      const rect = backwards ? rects[0] : rects.at(-1);
      if (!rect || !original.trim() || text.slice(start, start + original.length) !== original) { setSelection(null); return; }
      const box = container.getBoundingClientRect();
      const above = rect.bottom > window.innerHeight - 80 && rect.top > 65;
      setSelection({ start, end: start + original.length, x: (rect.left + rect.right) / 2 - box.left,
        y: (above ? rect.top : rect.bottom) - box.top, above });
    };
    document.addEventListener("selectionchange", update);
    window.addEventListener("resize", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("resize", update);
    };
  }, [text, adding, editing, pending]);

  const store = async (fragment: Fragment, fields: RemarkFields, id?: number) => {
    const { start, end } = fragment;
    const overlaps = (item: Fragment) => start < item.end && item.start < end;
    if ((id === undefined && work.edits.length >= 200) || work.edits.some((item) => item.id !== id && overlaps(item))
      || (!isSpeechObservation(fields.category) && work.speech?.uncertain.some(overlaps))) {
      setOverlap(true);
      return;
    }
    const original = text.slice(start, end);
    const edits = work.edits.filter((item) => item.id !== id);
    const edit: Edit = { id: id ?? Math.max(0, ...edits.map((item) => item.id)) + 1, start, end, original,
      ...fields, type: work.edits.find(e=>e.id===id)?.type ?? "error", severity: "medium", by: "teacher", accepted:true };
    if (await save([...edits, edit].sort((a, b) => a.start - b.start))) {
      setActive(start);
      closeForm();
    }
  };
  const selectedIndex = active === null ? -1 : work.edits.findIndex((edit) => edit.start === active);

  useEffect(()=>{
    if (filter!=="all" && !work.edits.some(e=>e.category===filter)) setFilter("all");
  },[filter,work.edits]);
  const controls = (edit: Edit, inList: boolean) => {
    const gray = edit.category === "transcription";
    const editingHere = editing === edit.id && listEditor === inList;
    const update = async (value?: Edit) => {
      const next = work.edits.flatMap(e => e.id !== edit.id ? [e] : value ? [value] : []);
      if (await save(next)) { setActive(null); setEditing(null); setOverlap(false); }
    };
    const open = (mode: "edit" | "replace" | "language") => {
      setActive(edit.start); setEditing(edit.id); setListEditor(inList);
      setMode(mode); setOverlap(false); setSelection(null);
    };
    if (editingHere && mode === "replace" && replace) return <TranscriptCorrection key={edit.id} original={edit.original}
      value={edit.corrected} pending={pending} cancel={closeForm} apply={value=>replace(edit,value)} />;
    if (editingHere) return <RemarkForm key={edit.id} original={edit.original} edit={mode === "language"
      ? {...edit,category:"grammar",explanation:"",corrected:""} : edit} pending={pending} onCancel={closeForm}
      onSave={fields=>void store(edit,fields,edit.id)} onDelete={()=>void update()}/>;
    return <div className="speech-actions">
      {gray && replace && <button type="button" className="btn tinted sm" disabled={pending} onClick={()=>open("replace")}>
        {ru ? "Исправить расшифровку" : "Correct transcript"}</button>}
      {gray && <button type="button" className="btn secondary sm" disabled={pending} onClick={()=>open("language")}>
        {ru ? "Это ошибка ученика" : "Learner error"}</button>}
      {!gray && <button type="button" className="btn tinted sm" disabled={pending || !!edit.accepted}
        onClick={()=>void update({...edit, accepted:true})}>
        {edit.accepted ? (ru ? "✓ Принято" : "✓ Accepted") : (ru ? "Принять" : "Accept")}</button>}
      <button type="button" className="btn secondary sm" disabled={pending} onClick={()=>open("edit")}>{t("pl.annotationEdit")}</button>
      <button type="button" className="btn secondary sm" disabled={pending} onClick={()=>void update()}>
        {gray ? (ru ? "Оставить как есть · снять пометку" : "Keep wording · dismiss") : (ru ? "Отклонить" : "Dismiss")}</button>
      {!gray && !isSpeechObservation(edit.category) && <>
        <button type="button" className="btn plain sm" disabled={pending}
          onClick={()=>void update({...edit, type:edit.type==="error"?"improvement":"error",accepted:true})}>
          {edit.type==="improvement" ? (ru ? "Учитывать как ошибку" : "Count as error") : (ru ? "Исправить без зачёта" : "Correct without penalty")}</button>
        <button type="button" className="btn plain sm" disabled={pending}
          onClick={()=>void update({...edit,category:"transcription",type:"error",accepted:undefined,by:"teacher",
            explanation:ru ? "Сверьте этот фрагмент с записью." : "Check this against the recording."})}>
          {ru ? "Ошибка распознавания" : "Recognition issue"}</button>
      </>}
      {recording && <button type="button" className="btn plain sm" disabled={pending} onClick={()=>play(edit)}>
        ▶ {timing(edit) ? (ru ? "Прослушать фрагмент" : "Play fragment") : (ru ? "Открыть запись" : "Open recording")}</button>}
    </div>;
  };

  return <div ref={anchor} className="speech-selection-anchor" onKeyDown={(event) => {
    if (event.key === "Escape" && selection) { window.getSelection()?.removeAllRanges(); setSelection(null); return; }
    if (event.target !== passage.current || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    const selected = window.getSelection();
    const content = passage.current;
    if (!selected?.modify || !content) return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? "forward" : "backward";
    if (!content.contains(selected.anchorNode) || !content.contains(selected.focusNode)) {
      const start = document.createRange();
      start.selectNodeContents(content);
      start.collapse(direction === "forward");
      selected.removeAllRanges();
      selected.addRange(start);
    }
    selected.modify(event.shiftKey ? "extend" : "move", direction, "word");
    if (!content.contains(selected.focusNode)) selected.removeAllRanges();
  }}>
    <span className="sr-only" id={keyboardHelp}>{t("air.speechSelectKeyboard")}</span>
    <SpeakingFeedback text={text} annotations={speakingReviewAnnotations(work.edits, work.speech?.uncertain)} passageRef={passage}
      presentation={{
        passageDescription: keyboardHelp,
        editingIndex: selectedIndex >= 0 ? selectedIndex : undefined,
        onChoose: () => { setActive(null); setEditing(null); setOverlap(false); },
        renderControls: (index) => {
          const edit = work.edits[index];
          if (!edit || adding) return null;
          return controls(edit,false);
        },
      }} />
    {selection && !adding && editing === null && !pending && <div
      className={`speech-selection-action${selection.above ? " above" : ""}`}
      style={{ left: `clamp(5rem, ${selection.x}px, 100% - 5rem)`, top: selection.y }}
      onMouseDown={event=>event.preventDefault()}>
      {[false,...(replace?[true]:[])].map(correction=><button type="button" key={String(correction)} className="btn primary sm"
        onClick={()=>{setCorrectSelection(correction);setAdding(selection);setActive(null);setSelection(null);setOverlap(false);window.getSelection()?.removeAllRanges();}}>
        {correction ? (ru?"Исправить текст":"Correct text") : "+ "+t("air.speechAddRemark")}
      </button>)}
    </div>}
    {adding && (correctSelection && replace
      ? <TranscriptCorrection original={text.slice(adding.start,adding.end)} value={text.slice(adding.start,adding.end)} cancel={closeForm} pending={pending}
          apply={value=>replace({...adding,original:text.slice(adding.start,adding.end)},value)} />
      : <RemarkForm original={text.slice(adding.start, adding.end)} pending={pending}
          onCancel={closeForm} onSave={(fields) => void store(adding, fields)} />)}
    {overlap && <div className="alert" role="alert">{t(work.edits.length >= 200 ? "air.speechRemarkLimit" : "air.overlap")}</div>}
    <p className="small muted">{ru ? "Выделите фразу в тексте, чтобы добавить замечание или исправить расшифровку." : "Select a phrase to add a note or correct the transcript."}</p>
    {raw !== text && <RawSpeakingTranscript text={raw} />}
    {recording && <audio hidden controls preload="none" ref={player} src={recording} className="w-full"
      onTimeUpdate={event=>{ if(stopAt.current!==null && event.currentTarget.currentTime >= stopAt.current) {
        event.currentTarget.pause(); stopAt.current=null;
      }}}/>}
    {!!work.edits.length && <div className="speech-decisions">
      <div className="speech-actions">
        {["all",...SPEAKING_MANUAL_CATEGORIES].map(category=>{
          const count=work.edits.filter(e=>category==="all"||e.category===category).length;
          return <button type="button" className={`btn sm ${filter===category?"tinted":"secondary"}`} disabled={!count || pending}
            key={category} aria-pressed={filter===category} data-category={category}
            onClick={()=>{setFilter(category);setEditing(null);setOverlap(false);}}>
            {category==="all"?(ru?"Все":"All"):t(`air.cat.${category as SpeakingManualCategory}`)} · {count}</button>;
        })}
      </div>
      {work.edits.filter(e=>filter==="all" || e.category===filter).map(edit=>
        <article className="speech-decision" data-category={edit.category} key={edit.start}>
          <strong>{t(`air.cat.${edit.category}`)}{edit.type==="improvement" ? (ru?" · Без зачёта":" · No penalty") : ""}</strong>
          <div><span className="speech-remark-quote">{edit.original}</span>{edit.corrected && <> → <b>{edit.corrected}</b></>}</div>
          {edit.explanation && <div>{edit.explanation}</div>}
          {controls(edit,true)}
        </article>)}
    </div>}
  </div>;
}
