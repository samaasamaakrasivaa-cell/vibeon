"use client";
import { previewRevision } from "@/lib/teacher/courses";
import type { Impact, RevisionChoice } from "@/lib/teacher/card-revision";
import { supportsMaterialAnswer } from "@/lib/tasks/image-answer";
import { invalidErrorLine } from "@/lib/tasks/homework-shape";
import { useEffect, useRef, useState } from "react";
import { Catalog } from "./Catalog";
import { VideoClip } from "./VideoClip";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { isMultipleChoice } from "@/lib/checkpoints/multiple-choice";
import { CheckpointMultipleChoicePreview } from "@/components/checkpoints/CheckpointExercise";
import { wordSetExampleFields } from "@/lib/tasks/parse";
import wordSetStyles from "./WordSetEditor.module.css";
import { WordSetEditor } from "./WordSetEditor";
import { cleanOpts } from "@/lib/tasks/import-json";
import { isFreeSort, columnLists } from "@/lib/tasks/free-columns";
import { prefix } from "@/lib/tasks/wordset";
import { WordSetEditorContext } from "../tasks/WordSetCard";
import { KeyCtx, TaskCard, type TaskData } from "../tasks/TaskView";
import { upload } from "../courses/CourseView";
import { useT } from "@/lib/i18n/client";
import { EXERCISE_TEXT_LIMIT, EXERCISE_UNREADABLE, type ExerciseDraft } from "@/lib/tasks/exercise-attachment";
import { validateBuilderTask, testQuestionsNeedingKeys, MAX_BUILDER_CONTENT, MAX_BUILDER_TITLE } from "@/lib/tasks/builder-validation";
import { HELP, HOWTO, isHomeworkContext, isTaskTimerSeconds, MAX_TASK_TIMER_SECONDS, PRESET, SAMPLE, TYPES, type TaskOptions, type TaskType } from "@/lib/tasks/catalog";
import { thumbSvg } from "@/lib/tasks/thumbs";
import { videoEmbed } from "@/lib/tasks/parse";
import { fileToTask, helpTask } from "@/lib/ai/actions";
import { getBuilderPrefs, saveMyTitle } from "@/lib/teacher/courses";
import { extractFile } from "../ai/BookImport";
import { PictureGenBar, VoiceScript, usePictureGen } from "./AiMedia";
import { TopicTag } from "./TopicTag";

const CONTENT_TYPES: TaskType[] = ["gap", "drag", "dropdown", "test", "tf", "pairs", "columns", "picture", "sentence", "textorder", "letters", "essay", "open", "record", "speak", "errors", "mark", "transform", "translate", "dictation", "crossword", "wordset", "vocab", "info", "text", "note"];
/** Где в содержании работает оформление (жирный, курсив, цвет, маркер): тексты, вопросы, утверждения, строки с пропусками. */
const FMT_TYPES: TaskType[] = ["text", "mark", "info", "note", "vocab", "speak", "open", "essay", "record", "gap", "drag", "dropdown", "test", "tf"];
const RECORDING_LIMITS = [30, 60, 90, 120, 150, 180, 240, 300, 360, 420, 480, 540, MAX_TASK_TIMER_SECONDS];
const FMT_COLORS = ["blue", "red", "green", "purple", "orange"] as const;
const CHECK_TYPES = (t: TaskType) => !!TYPES[t].checkable;
/** Смена типа: внутри одной «семьи» содержание подходит без правок и сохраняется; иначе поле очищается. */
const FAMILIES: TaskType[][] = [
  ["speak", "open", "essay", "record", "text", "note", "vocab", "dictation", "textorder", "mark"], // текст / строки
  ["gap", "drag"],
  ["letters", "crossword", "picture"],
];
const famOf = (x: TaskType) => FAMILIES.findIndex((f) => f.includes(x));
const KEEP_OPTS = ["nonum", "teacherOnly", "hidden", "help", "teacherKey"] as const;
let MY_TITLES: Record<string, string[]> | null = null; // свои формулировки: помним между открытиями редактора
/** Useful phrases — у заданий, где ученик работает с текстом, пишет или говорит (не у медиа, заметок и разделителей). */
const HELP_TYPES = (x: TaskType) => !["divider", "vocab", "info", "note", "image", "audio", "video", "link", "wordset", "picture"].includes(x);

export function TaskEditor({ lessonId, initial, onSave, onClose, onDelete, pending, error, attachmentAnswers, previewHelpBelow, focusContent, checkpoint, earlierHomework, extraFields }: {
  lessonId: string; initial: TaskData; onSave: (t: TaskData, revision?: RevisionChoice) => void; onClose: () => void; pending: boolean; error: string | null; attachmentAnswers?: ExerciseDraft["answers"];
  previewHelpBelow?: boolean; onDelete?: () => void; focusContent?: boolean; checkpoint?: boolean; earlierHomework?: boolean; extraFields?: (task: TaskData) => React.ReactNode;
}) {
  const { t, lang } = useT();
  const L = (x?: [string, string]) => (x ? (lang === "en" ? x[0] : x[1]) : "");
  const [asTeacher, setAsTeacher] = useState(true); // превью: как учитель (с ответами) или как ученик
  const [task, setTask] = useState<TaskData>(initial);
  const o = task.options;
  const setO = (p: Partial<TaskOptions>) => setTask((x) => ({ ...x, options: { ...x.options, ...p } }));
  const ta = useRef<HTMLTextAreaElement>(null);
  const tt = useRef<HTMLTextAreaElement>(null); // формулировка
  useEffect(() => { if (focusContent) ta.current?.focus(); }, [focusContent]);
  const lastField = useRef<"title" | "content">("content"); // B / I / цвет — к тому полю, где курсор был последним
  // свои сохранённые формулировки (кнопки-подсказки у каждого типа задания)
  const [mine, setMine] = useState<Record<string, string[]>>(MY_TITLES ?? {});
  useEffect(() => { getBuilderPrefs().then((p) => { if (p) { MY_TITLES = p.titles; setMine(p.titles); } }).catch(() => {}); }, []);
  const [keyOn, setKeyOn] = useState(!!initial.options.teacherKey);
  const [limitOn, setLimitOn] = useState(!!initial.options.limitWords);
  const [dragImg, setDragImg] = useState<number | null>(null);
  const [overImg, setOverImg] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [upErr, setUpErr] = useState<string | null>(null);
  const [ai, setAi] = useState<"help" | "file" | "examples" | null>(null);
  const [aiErr, setAiErr] = useState<string | null>(null);
  const [undo, setUndo] = useState<string | null>(null);
  const [retype, setRetype] = useState(false);
  const type = task.type;
  // A ref captures the original draft once; user edits are never mistaken for
  // a new baseline when the surrounding lesson refreshes.
  const original = useRef(initial).current;
  const dirty = JSON.stringify(task) !== JSON.stringify(original);
  const closeAllowed = () => {
    if (pending || uploading || ai) return false;
    return !dirty || confirm(t("bld.discardDraftQ"));
  };
  const cancel = () => { if (closeAllowed()) onClose(); };
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const lists = columnLists(type === "freecolumns" ? task.content : "");
  const structured = type==="wordset" && !checkpoint && task.content.startsWith(prefix);
  const exampleFields = !structured && type === "wordset" && asTeacher && !checkpoint ? wordSetExampleFields(task.content) : null;
  const editExample = exampleFields && ((index: number) => {
    const field = exampleFields[index];
    if (!field) return null;
    return <label className="field">
      <span className="flabel">{t("bld.wordExample")}</span>
      <input className="input" lang="en" value={field.value} onChange={event => {
        const value = event.target.value;
        setTask({ ...task, content: task.content.slice(0, field.start) + (value ? field.prefix + value : "") + task.content.slice(field.end) });
      }} />
    </label>;
  });
  // «Слово к картинке»: картинки ИИ для слов без картинки (хук вызывается всегда — правило хуков)
  const picWords = task.content.split("\n").map((w) => w.trim()).filter(Boolean);
  const setPic = (i: number, url: string) => setTask((x) => { const pics = [...(x.options.pics ?? [])]; pics[i] = url; return { ...x, options: { ...x.options, pics } }; });
  const pg = usePictureGen({ words: picWords, pics: picWords.map((_, i) => o.pics?.[i]), onPic: setPic });
  // «Сменить тип задания»: формулировка остаётся; содержание — если формат совместим; заметка, ставшая заданием, снова видна ученику
  const changeType = (to: TaskType) => {
    if (to === type) { setRetype(false); return; }
    const keep = famOf(to) >= 0 && famOf(to) === famOf(type);
    const opts: TaskOptions = Object.fromEntries(KEEP_OPTS.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) as TaskOptions;
    if (type === "note" && to !== "note") delete opts.teacherOnly;
    if (to === "note") opts.teacherOnly = true;
    if (isFreeSort(to)) delete opts.teacherKey;
    if (to === "drag") opts.mode = "drag";
    if (!keep && task.content.trim() && !confirm(t("bld.retypeLose"))) return;
    setTask((x) => ({ ...x, type: to, content: keep ? x.content : "", options: opts }));
    setRetype(false);
  };
  const isGap = type === "gap" || type === "drag";
  const canSetRecordingLimit = !checkpoint && (type === "record" || (type === "speak" && !o.aiTalk));
  const invalidRecordingLimit = canSetRecordingLimit && o.limitSec !== undefined && !isTaskTimerSeconds(o.limitSec);
  const errorLine = !checkpoint && type === "errors" ? invalidErrorLine(task.content) : 0;
  const invalidVideo = type === "video" && !!o.src && !videoEmbed(o.src);
  const savedLimit = initial.options.limitSec;
  const recordingLimits = isTaskTimerSeconds(savedLimit) && !RECORDING_LIMITS.includes(savedLimit)
    ? [...RECORDING_LIMITS, savedLimit].sort((a, b) => a - b)
    : RECORDING_LIMITS;
  const recordingLimitLabel = (duration: number) => {
    const minutes = Math.floor(duration / 60);
    const seconds = duration % 60;
    return [
      minutes ? t("bld.recordLimitMinutes", { n: minutes }) : "",
      seconds ? t("bld.recordLimitSeconds", { n: seconds }) : "",
    ].filter(Boolean).join(" ");
  };
  const checkpointMulti = checkpoint && type === "test" && (o.multi || isMultipleChoice(task.content));
  // Existing published legacy material may open and be saved unchanged.
  // New/revised content and type changes must pass the same validator as JSON.
  const needsValidation = !checkpoint && (attachmentAnswers !== undefined || initial.id === "new" || task.content !== original.content || type !== original.type);
  const validation = needsValidation ? validateBuilderTask(type, task.content, o, lang) : { ok: true as const, content: task.content };
  const invalidKey = !validation.ok;
  const missingSource = invalidKey && task.content.includes(EXERCISE_UNREADABLE);
  const oversizedAttachment = attachmentAnswers !== undefined && task.content.length > EXERCISE_TEXT_LIMIT;
  const oversizedContent = !checkpoint && task.content.length > MAX_BUILDER_CONTENT;
  const oversizedTitle = !checkpoint && task.title.length > MAX_BUILDER_TITLE;
  const missingChoiceKeys = invalidKey && type === "test" ? testQuestionsNeedingKeys(task.content) : [];

  const [impact,setImpact]=useState<Impact>();
  const [checking,setChecking]=useState(false);
  const [previewFailed,setPreviewFailed]=useState(false);
  const [clear,setClear]=useState<number[]>([]);
  const [homework,setHomework]=useState(false);
  const [blank,setBlank]=useState(false);
  useEffect(()=>{setImpact(undefined);setPreviewFailed(false);setClear([]);setHomework(false);setBlank(false);},[task]);
  const save = async () => {
    if(!validation.ok || checking) return;
    const next={...task,content:validation.content};
    if(checkpoint || original.id==="new" || !dirty) return onSave(next);
    if(impact) {
      setImpact(undefined);
      return onSave(next,{proof:impact.proof,clear,homework,blank});
    }
    setChecking(true);
    setPreviewFailed(false);
    try {
      const result=await previewRevision(lessonId,original.id,original,next);
      if(!result) setPreviewFailed(true);
      else if("direct" in result) onSave(next);
      else setImpact(result);
    } catch { setPreviewFailed(true); }
    finally {setChecking(false);}
  };

  /** Панель разметки: [ ] — пропуск, ✓ — верный вариант, 1. — нумерация строк. */
  // оформление выделенного текста: **жирный**, *курсив*, __подчёркнутый__, ==маркер==, {blue}цвет{/}
  const fmt = (open: string, close = open) => {
    const isTitle = lastField.current === "title" && !!tt.current;
    const el = isTitle ? tt.current : ta.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b, value } = el;
    const put = (next: string, s0: number, s1: number) => {
      setTask((x) => (isTitle ? { ...x, title: next } : { ...x, content: next }));
      requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s0, s1); });
    };
    const sel = value.slice(a, b);
    const isColor = open.startsWith("{");
    const anyColor = /^\{\w+\}$/;
    // уже оформлено так же — повторное нажатие снимает оформление: маркеры внутри выделения…
    if (sel.length > open.length + close.length && (isColor ? anyColor.test(sel.slice(0, sel.indexOf("}") + 1)) && sel.endsWith(close) : sel.startsWith(open) && sel.endsWith(close)) && !(open === "*" && sel.startsWith("**") && !sel.startsWith("***"))) {
      const o = isColor ? sel.indexOf("}") + 1 : open.length;
      const inner = sel.slice(o, sel.length - close.length);
      const was = isColor ? sel.slice(0, o) : open;
      if (isColor && was !== open) return put(value.slice(0, a) + open + inner + close + value.slice(b), a, a + open.length + inner.length + close.length); // другой цвет — заменить
      return put(value.slice(0, a) + inner + value.slice(b), a, a + inner.length);
    }
    // …или вокруг него
    const before = value.slice(0, a), after = value.slice(b);
    const cm = isColor ? /\{\w+\}$/.exec(before) : null;
    const hasOpen = isColor ? !!cm : before.endsWith(open) && !(open === "*" && before.endsWith("**") && !before.endsWith("***"));
    if (sel && hasOpen && after.startsWith(close)) {
      const ol = isColor ? cm![0].length : open.length;
      if (isColor && cm![0] !== open) return put(before.slice(0, -ol) + open + sel + after, a - ol + open.length, a - ol + open.length + sel.length);
      return put(before.slice(0, -ol) + sel + after.slice(close.length), a - ol, a - ol + sel.length);
    }
    const txt = sel || "text";
    put(before + open + txt + close + after, a + open.length, a + open.length + txt.length);
  };
  /** «Снять оформление» с выделенного (или со всего поля, если ничего не выделено). */
  const unfmt = () => {
    const isTitle = lastField.current === "title" && !!tt.current;
    const el = isTitle ? tt.current : ta.current;
    if (!el) return;
    let { selectionStart: a, selectionEnd: b } = el;
    const value = el.value;
    if (a === b) { a = 0; b = value.length; }
    // захватываем маркеры, стоящие вплотную к выделению
    while (a > 0 && /[*_=]/.test(value[a - 1])) a--;
    while (b < value.length && /[*_=]/.test(value[b])) b++;
    const m1 = /\{\w+\}$/.exec(value.slice(0, a)); if (m1) a -= m1[0].length;
    const m2 = /^\{\/\w*\}/.exec(value.slice(b)); if (m2) b += m2[0].length;
    const plain = value.slice(a, b).replace(/\*\*|__|==|\{\/?\w*\}/g, "").replace(/(^|[\s(])\*(?=\S)/g, "$1").replace(/(\S)\*(?=[\s.,!?;:)]|$)/g, "$1");
    const next = value.slice(0, a) + plain + value.slice(b);
    setTask((x) => (isTitle ? { ...x, title: next } : { ...x, content: next }));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a, a + plain.length); });
  };
  const wrap = (kind: "gap" | "star" | "num") => {
    const el = ta.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b, value } = el;
    let next = value, cur = b;
    if (kind === "gap") { const sel = value.slice(a, b) || "word"; next = value.slice(0, a) + `[${sel}]` + value.slice(b); cur = a + sel.length + 2; }
    if (kind === "star") { next = value.slice(0, b) + "*" + value.slice(b); cur = b + 1; }
    if (kind === "num") {
      const s = value.lastIndexOf("\n", a - 1) + 1, e = value.indexOf("\n", b) < 0 ? value.length : value.indexOf("\n", b);
      const block = value.slice(s, e).split("\n").map((l, i) => `${i + 1}. ${l.replace(/^\s*\d+[.)]\s*/, "")}`).join("\n");
      next = value.slice(0, s) + block + value.slice(e); cur = s + block.length;
    }
    setTask((x) => ({ ...x, content: next }));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(cur, cur); });
  };

  const doUpload = async (files: FileList | null, cb: (urls: string[]) => void) => {
    if (!files?.length) return;
    setUploading(true); setUpErr(null);
    try { cb((await Promise.all([...files].map(upload))).map((r) => r.url)); }
    catch (e) { setUpErr(String((e as Error).message)); }
    finally { setUploading(false); }
  };

  // «Помочь с ИИ» дописывает поле; «Из файла» — распознаёт файл и раскладывает в разметку задания
  const help = async () => {
    setAi("help"); setAiErr(null);
    const r = await helpTask(lessonId, { type: task.type, title: task.title, content: task.content }).catch(() => ({ ok: false as const, error: t("ai.err.fail") }));
    setAi(null);
    if (r.ok) { setUndo(task.content); setTask((x) => ({ ...x, content: r.content })); } else setAiErr(r.error);
  };
  const fromFile = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    setAi("file"); setAiErr(null);
    try {
      const text = await extractFile(f);
      const r = await fileToTask(task.type, text);
      if (r.ok) { setUndo(task.content); setTask((x) => ({ ...x, content: x.content.trim() ? `${x.content.trimEnd()}\n${r.content}` : r.content })); } else setAiErr(r.error);
    } catch (e) { const c = String((e as Error).message); setAiErr(["limit", "tariff", "off", "fail", "type", "size"].includes(c) ? t(`ai.err.${c}` as "ai.err.fail") : c); }
    finally { setAi(null); }
  };

  const IconOpt = ({ k, icon, label }: { k: keyof TaskOptions; icon: Parameters<typeof Icon>[0]["name"]; label: string }) => (
    <button type="button" className={`optbtn ${o[k] ? "on" : ""}`} aria-pressed={!!o[k]} title={label} onClick={() => setO({ [k]: !o[k] } as Partial<TaskOptions>)}>
      <Icon name={icon} size="sm" /><span>{label}</span>
    </button>
  );

  return (
    <>
    {/* «Сменить тип задания» — тот же каталог с картинками, что при добавлении; ✓ — содержание сохранится */}
    {retype && <Catalog fav={[]} current={type} title={t("bld.retype")} hint={t("bld.retypeHint")} mark={(k) => k !== type && famOf(k) >= 0 && famOf(k) === famOf(type)} onClose={() => setRetype(false)} onPick={changeType} />}
    <Dialog open onClose={onClose} beforeClose={closeAllowed} locked={pending || uploading || !!ai} wide>
      <div className={type === "wordset" ? `ted ${wordSetStyles.editor}` : "ted"}>
        <div className="ted-l">
          <div className="mb-4 flex items-center gap-3">
            <span className="ted-thumb" dangerouslySetInnerHTML={{ __html: thumbSvg(type) }} />
            <h2 className="grow">{lang === "en" ? TYPES[type].en : TYPES[type].ru}</h2>
            {!earlierHomework && type !== "divider" && <button type="button" className="btn secondary sm" onClick={() => setRetype(true)} title={t("bld.retypeHint")}><Icon name="move" size="sm" />{t("bld.retype")}</button>}
          </div>

          {earlierHomework && <p className="hint">{t("cls.homeworkEditSource")}</p>}
          {attachmentAnswers === "suggested" && <p className="hint">{t("ai.exerciseSuggested")}</p>}
          {attachmentAnswers === "source" && <p className="hint">{t("ai.exerciseSourceKey")}</p>}
          {attachmentAnswers === "review" && <p className="hint">{t("ai.exerciseReviewKey")}</p>}
          {type !== "divider" && (
            <div className="field">
              <span className="flabel">{t("bld.instruction")}</span>
              <textarea ref={tt} className="input ted-title" rows={Math.min(8, Math.max(1, task.title.split("\n").length))} value={task.title} onFocus={() => (lastField.current = "title")} onChange={(e) => setTask({ ...task, title: e.target.value })} placeholder={type === "info" ? t("bld.infoTitlePh") : PRESET[type]?.[0]} autoFocus={!focusContent} aria-label={t("bld.instruction")} />
              <span className="hint">{t("bld.titleHint")}</span>
              {!["divider", "image", "audio", "video", "link", "note"].includes(type) && <TopicTag lessonId={lessonId} task={task} tags={o.tags} onTags={(tg) => setO({ tags: tg })} onTitle={(x) => setTask((v) => ({ ...v, title: x }))} />}
              <div className="flex flex-wrap gap-1.5">
                {PRESET[type]?.filter(Boolean).map((p) => (
                  <button key={p} type="button" className={`pchip ${task.title === p ? "on" : ""}`} onClick={() => setTask({ ...task, title: p })}>{p}</button>
                ))}
                {(mine[type] ?? []).map((p) => (
                  <span key={p} className={`pchip ted-mytitle ${task.title === p ? "on" : ""}`}>
                    <button type="button" className="plain" onClick={() => setTask({ ...task, title: p })} title={p}>★ {p.length > 60 ? `${p.slice(0, 60).replace(/\n+/g, " ")}…` : p.replace(/\n+/g, " ")}</button>
                    <button type="button" className="x" aria-label={t("bld.myTitleDel")} title={t("bld.myTitleDel")} onClick={() => void saveMyTitle(type, p, true).then((r) => { if (r.ok && r.titles) { const n = { ...mine, [type]: r.titles }; MY_TITLES = n; setMine(n); } })}>✕</button>
                  </span>
                ))}
                {(() => {
                  const cur = task.title.trim();
                  const can = !!cur && !PRESET[type]?.includes(cur) && !(mine[type] ?? []).includes(cur);
                  return (
                    <button type="button" className="pchip add" disabled={!can} title={can ? t("bld.myTitleSaveHint") : t("bld.myTitleSaveNo")}
                      onClick={() => void saveMyTitle(type, cur).then((r) => { if (r.ok && r.titles) { const n = { ...mine, [type]: r.titles }; MY_TITLES = n; setMine(n); } })}>☆ {t("bld.myTitleSave")}</button>
                  );
                })()}
              </div>
            </div>
          )}

          {type==="wordset" && !checkpoint && <WordSetEditor title={task.title} options={task.options} working={busy=>setAi(busy?"examples":null)} en={lang==="en"} value={task.content} fresh={initial.id==="new"}
            update={content=>setTask(current=>current.type==="wordset" && current.content===task.content?{...current,content}:current)} />}
          {type === "freecolumns" && <>
            <p className="small">{lang === "ru" ? "Без ключа и оценок. По одной строке на пункт. Ученик может добавить свои идеи." : "No key or grades. One entry per line. Students can add their own ideas."}</p>
            <label>{lang === "ru" ? "Названия колонок" : "Column names"}
              <textarea className="tedta" placeholder={"Keep\nDitch\nIt depends"} value={lists.names}
                onChange={e => setTask({ ...task, content: e.target.value + "\n---\n" + lists.items })} /></label>
            <label>{lang === "ru" ? "Предложенные варианты" : "Suggested ideas"}
              <textarea className="tedta" value={lists.items}
                onChange={e => setTask({ ...task, content: lists.names + "\n---\n" + e.target.value })} /></label>
          </>}
          {type === "freerank" && <label>{lang === "ru" ? "Варианты по одному на строке · без ключа" : "One option per line · no key"}
            <textarea className="tedta" value={task.content} placeholder={SAMPLE.freerank}
              onChange={e => setTask({ ...task, content: e.target.value })} /></label>}
          {(type === "freecolumns" || type === "freerank") && <>
            <button type="button" className="btn secondary sm" disabled={invalidKey} onClick={() => {
              const data = { type, title: task.title, content: task.content, options: cleanOpts(o, type) };
              const link = document.createElement("a");
              link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
              link.download = type + ".json";
              link.click();
              setTimeout(() => URL.revokeObjectURL(link.href), 1000);
            }}>{lang === "ru" ? "Скачать задание JSON" : "Download exercise JSON"}</button>
          </>}
          {!structured && CONTENT_TYPES.includes(type) && (
            <div className="field mt-4">
              <span className="flabel">{t("bld.content")}</span>
              <div className="tedbox">
                <textarea ref={ta} className="tedta" value={task.content} onFocus={() => (lastField.current = "content")} onChange={(e) => setTask({ ...task, content: e.target.value })} spellCheck={false} placeholder={checkpointMulti ? "Correct sentence.*\nAnother sentence.\nThird sentence.*\nFourth sentence." : SAMPLE[type] ?? (L(HELP[type]) || t("bld.contentPh"))} aria-label={t("bld.content")} />
                <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
                  {(isGap || type === "dropdown" || type === "errors") && <button type="button" className="pchip" onClick={() => wrap("gap")} title={t("bld.mkGap")}>[ ]</button>}
                  {(type === "dropdown" || type === "test" || type === "errors") && <button type="button" className="pchip" onClick={() => wrap("star")} title={t("bld.mkRight")}>✓</button>}
                  <button type="button" className="pchip" onClick={() => wrap("num")} title={t("bld.mkNum")}>1.</button>
                  {FMT_TYPES.includes(type) && (
                    <span className="tedfmt" role="group" aria-label={t("bld.fmt")} onMouseDown={(e) => e.preventDefault()}>
                      <button type="button" className="pchip" onClick={() => fmt("**")} title={t("bld.fmtB")}><b>B</b></button>
                      <button type="button" className="pchip" onClick={() => fmt("*")} title={t("bld.fmtI")}><i>I</i></button>
                      <button type="button" className="pchip" onClick={() => fmt("__")} title={t("bld.fmtU")}><u>U</u></button>
                      <button type="button" className="pchip" onClick={() => fmt("==")} title={t("bld.fmtMark")}><mark className="tk-mark">ab</mark></button>
                      {FMT_COLORS.map((c) => <button key={c} type="button" className="pchip tedcol" onClick={() => fmt(`{${c}}`, "{/}")} title={t("bld.fmtColor")} aria-label={`${t("bld.fmtColor")}: ${c}`}><span className={`tk-c-${c}`}>A</span></button>)}
                      <button type="button" className="pchip" onClick={unfmt} title={t("bld.fmtClear")} aria-label={t("bld.fmtClear")}><s>T</s><sub>x</sub></button>
                    </span>
                  )}
                  <span className="grow" />
                  {undo !== null && <button type="button" className="pchip" onClick={() => { setTask((x) => ({ ...x, content: undo })); setUndo(null); }}>↶ {t("ai.undo")}</button>}
                  <label className={`pchip ${ai ? "opacity-60" : ""}`} title={t("ai.fromFileHint")}><Icon name="clip" size="sm" />{ai === "file" ? t("ai.reading") : t("bld.fromFile")}
                    <input type="file" hidden disabled={!!ai} accept=".docx,.pptx,.pdf,.txt,.md,image/png,image/jpeg,image/webp" onChange={(e) => { void fromFile(e.target.files); e.target.value = ""; }} /></label>
                  <button type="button" className="pchip ai" disabled={!!ai} onClick={help}><Icon name="spark" size="sm" />{ai === "help" ? t("ai.thinking") : t("bld.helpAi")}</button>
                </div>
              </div>
              {aiErr && <div className="alert mt-1">{aiErr}</div>}
              {HELP[type] && <span className="hint">{L(HELP[type])}</span>}
              {HOWTO[type] && <details className="how"><summary>ⓘ {t("bld.howto")}</summary>{L(HOWTO[type])}</details>}
            </div>
          )}

          {/* Материалы */}
          {(type === "image" || (!checkpoint && (type === "text" || type === "textorder"))) && (() => {
            const imgs = o.images ?? [];
            const many = type !== "text";
            const setImgs = (n: NonNullable<TaskOptions["images"]>) => setO({ images: n });
            const move = (from: number, to: number) => { if (from === to || to < 0 || to >= imgs.length) return; const n = [...imgs]; const [v] = n.splice(from, 1); n.splice(to, 0, v); setImgs(n); };
            return (
              <div className="field mt-4">
                <span className="flabel">{type === "text" ? t("bld.textPic") : type === "textorder" ? t("bld.orderPics") : t("bld.images")}</span>
                <div className="ted-imgs">
                  {imgs.map((im, i) => (
                    // зажать и перетащить — поменять порядок; стрелки — то же для телефона
                    <div key={im.src + i} className={`ted-img ${overImg === i && dragImg !== null && dragImg !== i ? "over" : ""}`} draggable={many}
                      onDragStart={() => setDragImg(i)} onDragOver={(e) => { e.preventDefault(); setOverImg(i); }} onDragLeave={() => setOverImg(null)}
                      onDrop={() => { if (dragImg !== null) move(dragImg, i); setDragImg(null); setOverImg(null); }} onDragEnd={() => { setDragImg(null); setOverImg(null); }}>
                      {many && <span className="grip" title={t("bld.imgDrag")}><Icon name="move" size="sm" /></span>}
                      <img src={im.src} alt="" className="h-12 w-16 shrink-0 rounded-lg object-contain" draggable={false} />
                      <input className="input" value={im.caption ?? ""} placeholder={t("bld.caption")} onChange={(e) => setImgs(imgs.map((x, j) => (j === i ? { ...x, caption: e.target.value } : x)))} />
                      <div className="seg shrink-0" role="group" aria-label={t("bld.imgSize")} title={t("bld.imgSize")}>
                        {([["s", "S", "bld.imgSmall"], ["l", "L", "bld.imgFull"]] as const).map(([size, label, name]) =>
                          <button key={size} type="button" title={t(name)} aria-label={t(name)} aria-pressed={size === (im.size ?? "l")}
                            onClick={() => setImgs(imgs.map((x, j) => (j === i ? { ...x, size } : x)))}>{label}</button>)}
                      </div>
                      {many && imgs.length > 1 && <>
                        <button type="button" className="iconbtn" aria-label="up" disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                        <button type="button" className="iconbtn" aria-label="down" disabled={i === imgs.length - 1} onClick={() => move(i, i + 1)}>↓</button>
                      </>}
                      <button type="button" className="iconbtn" aria-label={t("common.delete")} onClick={() => setImgs(imgs.filter((_, j) => j !== i))}>✕</button>
                    </div>
                  ))}
                  {many && imgs.length > 1 && <span className="hint">{t("bld.imgDragHint")}</span>}
                  <label className="upl">
                    <Icon name="plus" />{uploading ? t("bld.uploading") : many ? t("bld.uploadImages") : t("bld.uploadImage")}
                    <input type="file" accept="image/*" multiple={many} hidden onChange={(e) => doUpload(e.target.files, (urls) => setImgs([...(many ? imgs : []), ...urls.map((src) => ({ src }))]))} />
                  </label>
                  {many && imgs.length > 1 && (
                    <div className="seg self-start">
                      <button type="button" aria-pressed={o.layout !== "stack"} onClick={() => setO({ layout: undefined })}>{t("bld.carousel")}</button>
                      <button type="button" aria-pressed={o.layout === "stack"} onClick={() => setO({ layout: "stack" })}>{t("bld.stack")}</button>
                    </div>
                  )}
                  {type === "image" && !checkpoint && <label className="setting"><span>{t("bld.imageAnswer")}</span><span className="switch"><input type="checkbox" checked={!!o.answer} onChange={(e) => setO({ answer: e.target.checked || undefined, ...(!e.target.checked ? { limitWords: undefined, aipre: undefined } : {}) })} /><span /></span></label>}
                </div>
              </div>
            );
          })()}
          {(type === "video" || type === "audio") && (
            <div className="field mt-4">
              <label htmlFor="te-src" className="flabel">{type === "video" ? t("bld.videoLink") : t("bld.audioLink")}</label>
              <input id="te-src" className="input" value={o.src ?? ""} onChange={(e) => {
                const src = e.target.value;
                setO({ src: type === "video" ? src.trim().replace(/^https?:\/\//i, scheme => scheme.toLowerCase()) : src });
              }} placeholder={type === "video" ? "https://youtu.be/… · rutube.ru/video/… · vk.com/video…" : "https://…/audio.mp3"} />
              <label className="upl">
                <Icon name="plus" />{uploading ? t("bld.uploading") : t("bld.orFile")}
                <input type="file" accept={type === "video" ? "video/*" : "audio/*"} hidden onChange={(e) => doUpload(e.target.files, (u) => setO({ src: u[0] }))} />
              </label>
              {type === "video" && o.src && <VideoClip key={o.src} src={o.src} start={o.clipStart} end={o.clipEnd} onChange={(x) => setO(x)} />}
              <label htmlFor="te-script" className="flabel mt-2">{t("bld.script")}</label>
              <textarea id="te-script" className="textarea" value={o.script ?? ""} onChange={(e) => setO({ script: e.target.value })} />
              {type === "audio" && <VoiceScript script={o.script ?? ""} onSrc={(u) => setO({ src: u })} />}
            </div>
          )}
          {extraFields?.(task)}
          {checkpoint && type === "dictation" && <label className="field mt-4">
            {lang === "ru" ? "Записи диктанта, по одной HTTPS-ссылке на строку" : "Dictation recordings, one HTTPS URL per line"}
            <textarea className="textarea" value={o.checkpointAudio?.join("\n") ?? ""} onChange={event => {
              setO({ checkpointAudio: event.target.value.split("\n") });
            }} />
            <span className="small muted">{lang === "ru" ? "Пустое поле включает серверную озвучку." : "Leave empty to use server speech."}</span>
          </label>}
          {type === "link" && (
            <div className="mt-4 grid gap-3">
              <div className="field"><label htmlFor="te-url">URL</label><input id="te-url" className="input" value={o.url ?? ""} onChange={(e) => setO({ url: e.target.value })} placeholder="https://" /></div>
              <div className="field"><label htmlFor="te-lab">{t("bld.linkLabel")}</label><input id="te-lab" className="input" value={o.label ?? ""} onChange={(e) => setO({ label: e.target.value })} /></div>
            </div>
          )}
          {type === "picture" && (
            <div className="field mt-4">
              <span className="flabel">{t("bld.picPerWord")}</span>
              {picWords.length > 0 && <PictureGenBar g={pg} />}
              {picWords.map((w, i) => (
                <div key={i} className="flex items-center gap-2">
                  {pg.busy.has(i) ? <span className="flex h-12 w-16 items-center justify-center rounded-lg bg-fill text-text3 aimedia-wait"><Icon name="spark" size="sm" /></span>
                    : o.pics?.[i] ? <img src={o.pics[i]} alt="" className="h-12 w-16 rounded-lg object-cover" /> : <span className="flex h-12 w-16 items-center justify-center rounded-lg bg-fill text-text3"><Icon name="image" size="sm" /></span>}
                  <span className="grow font-semibold">{w}{pg.lib.has(i) && <span className="pill grey ml-2">{t("pg2.fromLib")}</span>}</span>
                  {o.pics?.[i] && <button type="button" className="btn plain sm" disabled={pg.busy.has(i)} onClick={() => pg.one(i, true)} title={t("pg2.otherHint")}><Icon name="spark" size="sm" />{t("pg2.other")}</button>}
                  <label className="btn secondary sm">{t("bld.choose")}<input type="file" accept="image/*" hidden onChange={(e) => doUpload(e.target.files, (u) => setPic(i, u[0]))} /></label>
                </div>
              ))}
            </div>
          )}
          {type === "text" && (
            <label className="mt-4 flex items-center gap-2"><input type="checkbox" checked={!!o.markable} onChange={(e) => setO({ markable: e.target.checked || undefined, markRequired: undefined })} /><span className="small font-semibold">{t("bld.optMarkable")}</span></label>
          )}
          {type === "textorder" && (() => {
            const rows = task.content.split("\n").map((l) => l.trim()).filter(Boolean);
            const fx = new Set(o.fixed ?? []);
            if (!rows.length) return null;
            return (
              <div className="field mt-4">
                <span className="flabel">{t("bld.fixed")}</span>
                <div className="flex flex-col gap-1.5">
                  {rows.map((r, i) => (
                    <button key={i} type="button" className={`ted-pin ${fx.has(i) ? "on" : ""}`} aria-pressed={fx.has(i)}
                      onClick={() => { const n = new Set(fx); if (n.has(i)) n.delete(i); else n.add(i); setO({ fixed: n.size ? [...n].sort((a, b) => a - b) : undefined }); }}>
                      <span className="ted-pin-n">{i + 1}</span><span className="grow">{r}</span><Icon name="pin" size="sm" />
                    </button>
                  ))}
                </div>
                <span className="hint">{t("bld.fixedHint")}</span>
              </div>
            );
          })()}
          {HELP_TYPES(type) && (
            <details className="ted-help mt-4" open={!!(o.help?.vocab || o.help?.grammar)}>
              <summary><Icon name="eye" size="sm" /> {t("bld.help")}</summary>
              <span className="hint">{t("bld.helpHint")}</span>
              <label className="setting"><span className="small font-semibold">{t("bld.helpShow")}</span><span className="switch"><input type="checkbox" checked={!o.help?.hidden} onChange={(e) => setO({ help: { ...o.help, hidden: !e.target.checked || undefined } })} /><span /></span></label>
              <label className="flabel mt-2" htmlFor="te-hv">{t("bld.helpVocab")}</label>
              <textarea id="te-hv" className="textarea" rows={3} value={o.help?.vocab ?? ""} onChange={(e) => setO({ help: { ...o.help, vocab: e.target.value } })} placeholder={"to be keen on\nas far as I know"} />
              <label className="flabel mt-2" htmlFor="te-hg">{t("bld.helpGrammar")}</label>
              <textarea id="te-hg" className="textarea" rows={3} value={o.help?.grammar ?? ""} onChange={(e) => setO({ help: { ...o.help, grammar: e.target.value } })} placeholder={"I'd rather + infinitive\nIf I were you, I'd…"} />
            </details>
          )}
          {type !== "divider" && !isFreeSort(type) && (
            <div className="ted-key mt-4">
              <label className="setting"><span className="small font-semibold"><Icon name="eyeoff" size="sm" /> {t("bld.key")}</span><span className="switch"><input type="checkbox" checked={keyOn} onChange={(e) => { setKeyOn(e.target.checked); if (!e.target.checked) setO({ teacherKey: undefined }); }} /><span /></span></label>
              {keyOn && <>
                <span className="hint">{t("bld.keyHint")}</span>
                <textarea className="textarea mt-1" rows={3} value={o.teacherKey ?? ""} onChange={(e) => setO({ teacherKey: e.target.value })} placeholder={t("bld.keyPh")} aria-label={t("bld.key")} />
              </>}
            </div>
          )}
          {upErr && <div className="alert mt-2">{t("bld.uploadErr")}: {upErr}</div>}

          {!checkpoint && supportsMaterialAnswer(type) && <label className="setting">
            <span>{lang === "ru" ? "Поле для ответа" : "Answer field"}</span>
            <span className="switch"><input type="checkbox" checked={o.answer === true} onChange={e => {
              if (!e.target.checked) setLimitOn(false);
              setO(e.target.checked ? { answer: true } : { answer: undefined, limitWords: undefined, aipre: undefined });
            }} /><span /></span>
          </label>}
          {/* Опции */}
          {type !== "divider" && (
            <div className="mt-5 border-t border-sep pt-4">
              <div className="small mb-2 font-bold tracking-wide text-text3">{t("bld.options").toUpperCase()}</div>
              <div className="flex flex-wrap gap-2">
                {!checkpoint && !earlierHomework && <IconOpt k="teacherOnly" icon="eyeoff" label={t("bld.eyeOff")} />}
                <IconOpt k="nonum" icon="levelI" label={t("bld.optNonum")} />
                {CHECK_TYPES(type) && <IconOpt k="noreveal" icon="lock" label={t("bld.optNoreveal")} />}
                {(TYPES[type].teacherCheck || type === "transform" || type === "translate") && <IconOpt k="check" icon="check" label={t("bld.optTeacher")} />}
                {(type === "essay" || type === "open" || type === "transform" || type === "translate" || ((type === "image" || supportsMaterialAnswer(type)) && o.answer)) && <IconOpt k="aipre" icon="spark" label={t("bld.optAipre")} />}
              </div>
              <div className="mt-3 flex flex-col gap-2">
                {!checkpoint && (CHECK_TYPES(type) || TYPES[type].teacherCheck || type === "speak" ||
                  type === "mark" || (type === "text" && o.markable)) && (
                  <label className="field">
                    <span className="flabel">{lang === "ru" ? "Что понадобится для домашки" : "Homework requirements"}</span>
                    <select className="input w-full min-w-0" value={o.homeworkContext ?? ""}
                      onChange={e => setO({ homeworkContext: isHomeworkContext(e.target.value) ? e.target.value : undefined })}>
                      <option value="">{lang === "ru" ? "Определить автоматически" : "Detect automatically"}</option>
                      <option value="audio">{lang === "ru" ? "Нужно прослушать аудио" : "Audio required"}</option>
                      <option value="video">{lang === "ru" ? "Нужно посмотреть видео" : "Video required"}</option>
                      <option value="reading">{lang === "ru" ? "Нужен общий текст" : "Shared reading required"}</option>
                      {(type === "open" || type === "dictation") &&
                        <option value="independent">{lang === "ru" ? "Короткие независимые строки" : "Short independent items"}</option>}
                      <option value="uncertain">{lang === "ru" ? "Требуется уточнение" : "Needs clarification"}</option>
                    </select>
                    <span className="hint">{lang === "ru"
                      ? "Уточните, если задание связано с другим материалом. Это влияет только на подбор заданий."
                      : "Set this if the task depends on other material. This only affects task suggestions."}</span>
                  </label>
                )}
                {isGap && (
                  <div className="setting">
                    <span className="small font-semibold text-text2">{t("bld.student")}</span>
                    <div className="seg">
                      <button type="button" aria-pressed={!(type === "drag" || o.mode === "drag")} onClick={() => { setTask((x) => ({ ...x, type: "gap", options: { ...x.options, mode: "gap" } })); }}>{t("bld.types")}</button>
                      <button type="button" aria-pressed={type === "drag" || o.mode === "drag"} onClick={() => setO({ mode: "drag" })}>{t("bld.drags")}</button>
                    </div>
                  </div>
                )}
                {CHECK_TYPES(type) && (
                  <div className="setting">
                    <span className="small font-semibold text-text2">{t("bld.checking")}</span>
                    <div className="seg">
                      <button type="button" aria-pressed={o.checkMode === "instant"} onClick={() => setO({ checkMode: "instant" })}>{t("bld.instant")}</button>
                      <button type="button" aria-pressed={o.checkMode !== "instant"} onClick={() => setO({ checkMode: "button" })}>{t("bld.button")}</button>
                    </div>
                  </div>
                )}
                {isGap && (
                  <>
                    <label className="setting"><span>{t("bld.split")}</span><span className="switch"><input type="checkbox" checked={!!o.split} onChange={(e) => setO({ split: e.target.checked })} /><span /></span></label>
                    {o.split && <div className="setting"><span className="small muted">{t("bld.seriesSize")}</span><input className="input" style={{ width: 90 }} inputMode="numeric" value={o.seriesSize ?? ""} placeholder="5" onChange={(e) => setO({ seriesSize: Number(e.target.value.replace(/\D/g, "")) || undefined })} /></div>}
                  </>
                )}
                {type === "tf" && <label className="setting"><span>{t("bld.ns")}</span><span className="switch"><input type="checkbox" checked={!!o.ns} onChange={(e) => setO({ ns: e.target.checked })} /><span /></span></label>}
                {(type === "essay" || ((type === "image" || supportsMaterialAnswer(type)) && o.answer)) && <label className="setting"><span>{t("bld.wordLimitOn")}</span><span className="switch"><input type="checkbox" checked={limitOn} onChange={(e) => { setLimitOn(e.target.checked); if (!e.target.checked) setO({ limitWords: undefined }); }} /><span /></span></label>}
                {(type === "essay" || ((type === "image" || supportsMaterialAnswer(type)) && o.answer)) && limitOn && <div className="setting"><span className="small muted">{t("bld.wordLimit")}</span><input className="input" style={{ width: 90 }} inputMode="numeric" value={o.limitWords ?? ""} placeholder="150" autoFocus onChange={(e) => setO({ limitWords: Number(e.target.value.replace(/\D/g, "")) || undefined })} /></div>}
                {type === "letters" && <div className="setting"><span>{t("bld.timer")}</span><input className="input" style={{ width: 90 }} inputMode="numeric" value={o.limitSec ?? ""} placeholder="—" onChange={(e) => setO({ limitSec: Number(e.target.value.replace(/\D/g, "")) || undefined })} /></div>}
                {canSetRecordingLimit && <label className="setting">
                  <span>{t("bld.recordLimit")}</span>
                  <select className="select" style={{ width: "auto", maxWidth: "100%" }}
                    aria-label={t("bld.recordLimit")} aria-invalid={invalidRecordingLimit || undefined}
                    value={invalidRecordingLimit ? "invalid" : o.limitSec ?? ""}
                    onChange={event => setO({ limitSec: event.target.value === "" ? undefined : Number(event.target.value) })}>
                    {invalidRecordingLimit && <option value="invalid" disabled>{t("bld.recordLimitSelect")}</option>}
                    <option value="">{t("bld.recordLimitNone")}</option>
                    {recordingLimits.map(duration => <option key={duration} value={duration}>{recordingLimitLabel(duration)}</option>)}
                  </select>
                </label>}
                {(type === "video" || type === "audio") && <label className="setting"><span>{t("bld.showScript")}</span><span className="switch"><input type="checkbox" checked={!!o.showScript} onChange={(e) => setO({ showScript: e.target.checked })} /><span /></span></label>}
                {type === "speak" && <label className="setting"><span>{t("bld.aiTalkOn")}<br /><span className="small muted">{t("bld.aiTalkHint")}</span></span><span className="switch"><input type="checkbox" checked={!!o.aiTalk} onChange={(e) => setO({ aiTalk: e.target.checked || undefined })} /><span /></span></label>}
                {type === "speak" && o.aiTalk && (
                  <div className="flex flex-col gap-2 rounded-xl bg-fill p-3">
                    <b className="small">{t("tk.aiTalk")}</b>
                    <div className="field"><label htmlFor="te-aip" className="small muted">{t("bld.aiPrompt")}</label><input id="te-aip" className="input" value={o.aiPrompt ?? ""} placeholder={t("bld.aiPromptPh")} onChange={(e) => setO({ aiPrompt: e.target.value })} /></div>
                    <div className="field"><label htmlFor="te-aig" className="small muted">{t("ai.goal")}</label><input id="te-aig" className="input" value={o.aiGoal ?? ""} placeholder={t("bld.aiGoalPh")} onChange={(e) => setO({ aiGoal: e.target.value })} /></div>
                    <div className="field"><label htmlFor="te-aiw" className="small muted">{t("ai.useWords")}</label><input id="te-aiw" className="input" value={o.aiWords ?? ""} placeholder="outcome, worthwhile, give it a go" onChange={(e) => setO({ aiWords: e.target.value })} /></div>
                    <div className="setting"><span>{t("bld.aiMins")}</span><input className="input" style={{ width: 90 }} inputMode="numeric" value={o.aiMins ?? ""} placeholder="—" onChange={(e) => setO({ aiMins: Number(e.target.value.replace(/\D/g, "")) || undefined })} /></div>
                  </div>
                )}
                {type === "test" && <label className="setting"><span>{t("bld.multi")}</span><span className="switch"><input type="checkbox" checked={!!o.multi} onChange={(e) => setO({ multi: e.target.checked })} /><span /></span></label>}
              </div>
            </div>
          )}
        </div>

        <div className="ted-r">
          {/* как увидит ученик (без ответов) и как учитель (с подсказками правильных ответов) */}
          {invalidKey ? <p className="hint">{t("ai.exercisePreviewReview")}</p> : <>
          <div className="seg mb-2" role="group" aria-label={t("bld.previewAs")}>
            <button type="button" aria-pressed={!asTeacher} onClick={() => setAsTeacher(false)}>{t("bld.studentSees")}</button>
            <button type="button" aria-pressed={asTeacher} onClick={() => setAsTeacher(true)}>{t("bld.teacherSees")}</button>
          </div>
          <div className="ted-prev"><WordSetEditorContext.Provider value={editExample}><KeyCtx.Provider value={asTeacher}>{checkpointMulti ? <CheckpointMultipleChoicePreview key={task.content} title={task.title} content={task.content} teacher={asTeacher} />
              : !asTeacher && (task.options.teacherOnly || task.options.hidden || ("hidden" in task && task.hidden === true)) ? <p className="hint">{t("bld.emptyStudent")}</p> : <TaskCard key={asTeacher ? "t" : "s"} task={validation.ok && validation.content !== task.content ? { ...task, content: validation.content } : task} index={0} helpBelow={previewHelpBelow} teacherPreview={asTeacher} />}</KeyCtx.Provider></WordSetEditorContext.Provider></div>
          </>}
        </div>
      </div>
      {error && <div className="alert mt-3" role="alert">{error}</div>}
      <div className="actions">
        {onDelete && <button type="button" className="btn danger" disabled={pending || uploading} onClick={onDelete}>{t("bld.delTask")}</button>}
        <button className="btn secondary" onClick={cancel} disabled={pending || uploading || !!ai}>{t("common.cancel")}</button>
        {missingSource && <p className="small text-bad" role="status">{t("ai.exerciseSourceMissing")}</p>}
        {invalidKey && <p className="small text-bad" role="status">{missingChoiceKeys.length
          ? t("ai.exerciseQuestionsNeedKey", { numbers: missingChoiceKeys.slice(0, 15).join(", ") }) : !validation.ok ? validation.error : t("ai.exerciseKeyInvalid")}</p>}
        {oversizedAttachment && <p className="small text-bad" role="status">{t("ai.exerciseTextSize")}</p>}
        {oversizedContent && <p className="small text-bad" role="alert">{t("bld.taskContentTooLong", { max: MAX_BUILDER_CONTENT })}</p>}
        {oversizedTitle && <p className="small text-bad" role="alert">{t("bld.taskTitleTooLong", { max: MAX_BUILDER_TITLE })}</p>}
        {invalidRecordingLimit && <p className="small text-bad" role="status">{t("bld.recordLimitInvalidChoice")}</p>}
        {!checkpoint && (type === "mark" || type === "text" && o.markable) && <label className="small flex items-center gap-2">
          <input type="checkbox" checked={o.markRequired ?? type === "mark"} onChange={e => setO({ markRequired: e.target.checked })} />
          {lang === "ru" ? "Обязательно выделить слово в домашке" : "Require a highlight in homework"}
        </label>}
        {!!errorLine && <span role="alert" className="small text-bad">{lang === "ru" ? "Проверьте строку" : "Check line"} {errorLine} · She [go / goes*] to work.</span>}
        {previewFailed && <p className="alert" role="alert">{t("cls.homeworkEditChanged")}</p>}
        {impact && <div className="alert" role="status" style={{maxHeight:"32vh",overflowY:"auto",flex:"1 1 100%"}}>
          <strong>{L(["This shared card is in use","Общая карточка уже используется"])}</strong>
          <p>{lang==="ru" ? `Открытых ответов для переноса — ${impact.open}. Останутся в истории — ${impact.frozen}. Изменится шаблон урока. Оценки и отзывы не пересчитываются.` :
            `Open responses to carry over — ${impact.open}. History only — ${impact.frozen}. Updates the lesson template. Grades and reviews stay unchanged.`}</p>
          <p>{L(["Original work stays with the previous version. Unmatched rows start empty.","Прежние ответы сохранятся со старой версией. Несопоставимые пункты начнутся пустыми."])}</p>
          {impact.uncertain && <strong>{L(["Structure changed. Only unique matching prompts transfer.","Структура изменилась. Перенесутся только однозначно совпавшие вопросы."])}</strong>}
          {!!impact.changed.length && <p>{L(["Changed keys. Keep answers unless you select a row below.","Ключи изменились. По умолчанию ответы сохранятся."])}</p>}
          {!blank && impact.changed.map(n=><label key={n} className="flex gap-2"><input type="checkbox" checked={clear.includes(n)}
            onChange={e=>setClear(e.target.checked?[...clear,n]:clear.filter(x=>x!==n))}/>
            {lang==="ru"?`Пункт ${n} — очистить только несовпавший ответ`:`Item ${n} — clear only a mismatched answer`}</label>)}
          {!!impact.fixedHomework && <p>{lang==="ru"?`ДЗ на прежней версии — ${impact.fixedHomework}.`:`Homework staying on the previous version — ${impact.fixedHomework}.`}</p>}
          {!!impact.homework && <label className="flex gap-2"><input type="checkbox" checked={homework} onChange={e=>setHomework(e.target.checked)}/>
            {lang==="ru"?`Обновить открытые ДЗ (${impact.homework})`:`Update open assignments (${impact.homework})`}</label>}
          {!!impact.open && <label className="flex gap-2"><input type="checkbox" checked={blank} onChange={e=>setBlank(e.target.checked)}/>
            {L(["Start a separate attempt without copying drafts","Начать отдельную попытку без переноса черновиков"])}</label>}
        </div>}
        <button className="btn primary" disabled={checking || pending || !!errorLine || uploading || !!ai || invalidKey || oversizedAttachment || oversizedContent || oversizedTitle || invalidRecordingLimit || invalidVideo} onClick={save}>{impact ? L(["Save new version","Сохранить новую версию"]) : t("bld.saveTask")}</button>
      </div>
    </Dialog>
    </>
  );
}
