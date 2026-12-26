"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useImageUpload } from "../courses/useImageUpload";
import { randomId } from "./rid";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { LangSwitch } from "../LangSwitch";
import { Brand, LogoMark } from "../Logo";
import { KeyCtx, TaskCard, type TaskData } from "../tasks/TaskView";
import { FittingTextarea } from "../tasks/AnswerText";
import { SectionPicker } from "./SectionPicker";
import { useRun } from "../courses/useRun";
import { MAX_BUILDER_SECTIONS } from "@/lib/tasks/builder-validation";
import { topicLabel } from "@/lib/tasks/tags";
import { tagLesson } from "@/lib/tasks/tag-actions";

/** «Разметить темы»: ИИ ставит метки заданиям урока без метки. */
function TagLessonButton({ lessonId }: { lessonId: string }) {
  const { t } = useT();
  const { run, pending } = useRun();
  const [n, setN] = useState<number | null>(null);
  return (
    <button className="btn plain sm" disabled={pending} title={t("tg.lessonHint")} aria-label={t("tg.lesson")} onClick={() => run(async () => { const r = await tagLesson(lessonId); if (r.ok) setN(r.n); return r; })}>
      <Icon name="target" size="sm" /><span className="hide-md">{pending ? t("tg.lessonBusy") : n !== null ? t("tg.lessonDone", { n }) : t("tg.lesson")}</span>
    </button>
  );
}
import { TaskEditor } from "./TaskEditor";
import { ExerciseAttachment } from "./ExerciseAttachment";
import type { ExerciseDraft } from "@/lib/tasks/exercise-attachment";
import { Catalog } from "./Catalog";
import { BookDialog, ImportDialog } from "../ai/BookImport";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import { emptyTaskFields, GROUPS, MAX_SECTION_TITLE, numbered, RTIPS, RUBRICS, TYPES, rubricKey, sectionTitle, type Rubric, type TaskType } from "@/lib/tasks/catalog";
import { thumbSvg } from "@/lib/tasks/thumbs";
import { archiveBuilderSection, assignLesson, deleteTask, placeTasks, resetShare, saveTask, setFavourites, setRubrics, setShare, toggleStudentSees, updateLessonMeta, updateTeacherInfo } from "@/lib/teacher/courses";
import { TeacherInfo } from "../lesson/TeacherInfo";
import type { TInfo } from "@/lib/tasks/teacher-info";

type Part = "lesson" | "homework" | "words";
export type BTask = TaskData & { section: Part; rubricId: string | null; hidden: boolean };
export type BuilderData = {
  id: string; title: string; subtitle: string; cover: string | null; durationMin: number; outcomes: string[]; rubrics: Rubric[]; teacherInfo: TInfo;
  course: { id: string; title: string; cover: string | null }; unitNo: number; lessonNo: number;
  tasks: BTask[]; fav: string[]; share: { on: boolean; token: string | null }; appUrl: string;
  students: { id: string; name: string; next: string | null }[];
};

function BuilderTaskMenu({ children }: { children: React.ReactNode }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);
  const closeWithFocus = () => { trigger.current?.focus(); setOpen(false); };
  const label = t("cls.moreTaskActions");
  return (
    <div ref={root} className="relative"
      onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") { event.stopPropagation(); closeWithFocus(); }
      }}>
      <button ref={trigger} type="button" className="iconbtn" title={label} aria-label={label} aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
        <span aria-hidden="true">⋯</span>
      </button>
      {open && <div className="bld-movemenu" role="group" aria-label={label}
        onClick={(event) => { if ((event.target as Element).closest("button")) closeWithFocus(); }}>
        {children}
      </div>}
    </div>
  );
}

export function Builder({ d }: { d: BuilderData }) {
  const { t, lang } = useT();
  const { pending, error, run, setError } = useRun();
  const [part, setPart] = useState<Part>("lesson");
  const [rubrics, setRub] = useState(d.rubrics);
  useEffect(() => { setRub(d.rubrics); }, [d.rubrics]);
  const [active, setActive] = useState(d.rubrics[0]?.id ?? null);
  const pendingImportedRubric = useRef<string|null>(null);
  const [addSec, setAddSec] = useState(false); // «Новая секция»: своё название или готовое
  const [secName, setSecName] = useState("");
  const [sectionError, setSectionError] = useState<string | null>(null);
  const [removeSection, setRemoveSection] = useState<Rubric | null>(null);
  const [removeCard, setRemoveCard] = useState<BTask | null>(null);
  const inDest = (x: BTask, sec: Part, rid: string | null) => x.section === sec && (sec !== "lesson" || x.rubricId === rid || (!x.rubricId && rid === d.rubrics[0]?.id));
  const moveTo = (task: BTask, sec: Part, rid: string | null) => {
    go(() => placeTasks(d.id, sec, rid, [...d.tasks.filter((x) => x.id !== task.id && inDest(x, sec, rid)).map((x) => x.id), task.id]));
  };
  useEffect(() => { if (pendingImportedRubric.current && rubrics.some(r => r.id === pendingImportedRubric.current)) { setActive(pendingImportedRubric.current); pendingImportedRubric.current = null; } else if (!rubrics.some((r) => r.id === active)) setActive(rubrics[0]?.id ?? null); }, [rubrics, active]);
  // перешли на другой раздел — показать его с начала, а не там, где был прошлый
  const firstShow = useRef(true);
  useEffect(() => { if (firstShow.current) { firstShow.current = false; return; } window.scrollTo({ top: 0 }); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  const [studentView, setStudentView] = useState(false);
  const [catalog, setCatalog] = useState<{ index: number } | null>(null);
  const [editing, setEditing] = useState<{ task: BTask; index?: number; position?: { index: number; before?: string; after?: string }; attachmentAnswers?: ExerciseDraft["answers"] } | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [imp, setImp] = useState<"file" | "book" | null>(null);
  const [attachment, setAttachment] = useState<{
    lessonId: string; format: "json" | "source"; section: Part; rubricId: string | null;
    position: { index: number; before?: string; after?: string };
  } | null>(null);
  const router = useRouter();
  const coverUpload = useImageUpload(async (url) => {
    const result = await updateLessonMeta(d.id, { cover: url });
    if (!result.ok) throw new Error(result.error);
    router.refresh();
  });
  // Only a successful server response may set the green saved status.
  // Keep the failure independently of the editor's transient error state.
  const [saveState, setSaveState] = useState<"saved" | "saving" | "failed">("saved");
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  const [importedCount,setImportedCount]=useState<number|null>(null);
  const savingRef = useRef(false);

  const list = d.tasks.filter((x) => x.section === part && (part !== "lesson" || x.rubricId === active || (!x.rubricId && active === rubrics[0]?.id)));
  const visible = studentView ? list.filter((x) => !x.hidden && !x.options?.teacherOnly) : list; // «вид ученика» — без скрытых и без заметок для учителя
  const count = (p: Part) => d.tasks.filter((x) => x.section === p).length;
  const ri = rubrics.findIndex((r) => r.id === active);
  const cur = rubrics[ri];
  const key = cur ? rubricKey(cur.title) : null;
  const L = (x: [string, string]) => (lang === "en" ? x[0] : x[1]);
  const go = (fn: () => Promise<Awaited<ReturnType<typeof saveTask>>>, after?: () => void): Promise<boolean> => {
    if (savingRef.current) {
      // Do not launch overlapping writes from stale section/card snapshots.
      setSaveFailure(t("bld.saveBusy"));
      return Promise.resolve(false);
    }
    savingRef.current = true;
    setSaveState("saving");
    setSaveFailure(null);
    return new Promise(resolve => {
      run(fn, () => {
        savingRef.current = false;
        setSaveState("saved");
        after?.();
        resolve(true);
      }, false, failure => {
        savingRef.current = false;
        setSaveState("failed");
        setSaveFailure(failure === "Error" ? t("bld.saveFailed") : failure);
        resolve(false);
      });
    });
  };

  const saveRubrics = (next: Rubric[], after?: () => void) => {
    if (next.length > MAX_BUILDER_SECTIONS) {
      setSectionError(t("bld.secCountLimit", { max: MAX_BUILDER_SECTIONS }));
      return false;
    }
    if (next.some(rubric => sectionTitle(rubric.title).length > MAX_SECTION_TITLE)) {
      setSectionError(t("bld.secTitleTooLong", { max: MAX_SECTION_TITLE }));
      return false;
    }
    setSectionError(null);
    void go(() => setRubrics(d.id, next), () => { setRub(next); after?.(); });
    return true;
  };
  const newTask = (type: TaskType, index: number) => {
    setError(null);
    setEditing({ index, task: { id: "new", ...emptyTaskFields(type), section: part, rubricId: part === "lesson" ? active : null, hidden: false } });
  };
  const move = (i: number, dir: -1 | 1) => {
    const ids = list.map((x) => x.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    go(() => placeTasks(d.id, part, part === "lesson" ? active : null, ids));
  };
  const plus = (index: number) => !studentView && (
    <div className="bplus"><button type="button" onClick={() => setCatalog({ index })} aria-label={t("bld.addTask")} title={t("bld.addTask")}>+</button></div>
  );
  const attachHere = (format: "json" | "source", index: number) => {
    setAttachment({
      lessonId: d.id, format, section: part, rubricId: part === "lesson" ? active : null,
      position: { index, before: list[index]?.id, after: list[index - 1]?.id },
    });
    setCatalog(null);
  };
  const title = part === "lesson" ? (cur?.title ?? "") : part === "homework" ? t("nav.homework") : t("bld.newWords");

  return (
    <div className="bld">
      <header className="apptop flexbar">
        <div className="atl">
          <Link href={`/teacher/courses/${d.course.id}`} className="atl" aria-label="VibeOn"><LogoMark /><Brand /></Link>
          <span className="hdiv" /><span className="hsub">{t("bld.name")}</span>
        </div>
        <div className="bld-title">
          <small>{d.course.title} · Unit {d.unitNo} · Lesson {d.lessonNo}</small>
          <input className="editable text-center font-bold" defaultValue={d.title} key={d.title} onBlur={(e) => e.target.value.trim() !== d.title && go(() => updateLessonMeta(d.id, { title: e.target.value }))} aria-label={t("crs.title")} />
        </div>
        <div className="atr">
          {/* импорт виден всегда; на узком экране — только значок */}
          <button className="btn plain sm" title={t("bld.import")} aria-label={t("bld.import")} onClick={() => {setImportedCount(null);setImp("file");}}><Icon name="down" size="sm" /><span className="hide-md">{t("bld.import")}</span></button>
          <button className="btn plain sm" title={t("bld.coursebook")} aria-label={t("bld.coursebook")} onClick={() => setImp("book")}><Icon name="book" size="sm" /><span className="hide-md">{t("bld.coursebook")}</span></button>
          <TagLessonButton lessonId={d.id} />
          <span className="small hide-md" role="status" style={{ color: saveState === "failed" ? "var(--bad)" : saveState === "saved" && !saveFailure ? "var(--ok)" : "var(--text3)" }}>{saveState === "saving" ? t("common.saving") : saveState === "failed" || saveFailure ? t("bld.notSaved") : `✓ ${t("common.saved")}`}</span>
          {/* превью урока глазами учителя (с ответами и заметками) или ученика */}
          <div className="seg" role="group" aria-label={t("bld.previewAs")}>
            <button type="button" aria-pressed={!studentView} onClick={() => setStudentView(false)}>{t("bld.teacherSees")}</button>
            <button type="button" aria-pressed={studentView} onClick={() => setStudentView(true)}>{t("bld.studentSees")}</button>
          </div>
          <LangSwitch lang={lang} label={t("common.language")} />
          <button className="btn plain sm" onClick={() => setShareOpen(true)}><Icon name="link" size="sm" /><span className="hide-md">{t("bld.share")}</span></button>
          <button className="btn primary sm" onClick={() => setStartOpen(true)}><Icon name="flagI" size="sm" />{t("bld.start")}</button>
        </div>
      </header>

      <Dialog open={!!removeCard || !!removeSection} onClose={() => { setRemoveCard(null); setRemoveSection(null); }} locked={pending}
        title={removeSection ? L([`Remove section “${removeSection.title}”?`, `Удалить секцию «${removeSection.title}»?`]) : t("bld.delTaskQ")}>
        <p>{L(["The selected material will disappear from the Builder and current lesson material. Previously assigned homework and saved student answers and reviews will remain.",
          "Выбранный материал исчезнет из конструктора и материала урока. Уже выданная домашняя работа, сохранённые ответы и проверки учеников останутся доступны."])}</p>
        <div className="flex flex-wrap gap-2 justify-end">
          <button type="button" className="btn secondary" disabled={pending} onClick={() => { setRemoveSection(null); setRemoveCard(null); }}>{t("common.cancel")}</button>
          {removeSection && rubrics.length > 1 && <button type="button" className="btn secondary" disabled={pending} onClick={async () => {
            const next = rubrics.filter(r => r.id !== removeSection.id);
            if (await go(() => setRubrics(d.id, next, true), () => setRub(next))) setRemoveSection(null);
          }}>{L(["Remove section; keep exercises", "Удалить секцию, перенести задания"])}</button>}
          {removeSection ? <button type="button" className="btn primary" disabled={pending} onClick={async () => {
            if (await go(() => archiveBuilderSection(d.id, removeSection.id))) setRemoveSection(null);
          }}>{L(["Remove section and exercises", "Удалить секцию и задания"])}</button>
            : removeCard && <button type="button" className="btn primary" disabled={pending} onClick={async () => {
              if (await go(() => deleteTask(removeCard.id, true))) setRemoveCard(null);
            }}>{L(["Remove exercise", "Удалить задание"])}</button>}
        </div>
        {saveFailure && <p className="alert mt-3" role="alert">{saveFailure}</p>}
      </Dialog>
      {saveFailure && <div className="alert mx-4 mt-2" role="alert">{saveFailure}</div>}
      {importedCount!==null&&<div className="impsum ok mx-4 mt-2" role="status"><Icon name="check" size="sm"/>{L(["Imported: ","Импортировано: "])}{importedCount}<button className="btn plain sm ml-auto" onClick={()=>setImportedCount(null)}>{L(["Dismiss","Закрыть"])}</button></div>}
      <div className="bld-grid">
        <nav className="bld-rail" aria-label={t("bld.parts")}>
          {([["lesson", "book", t("bld.lesson")], ["homework", "inbox", t("nav.homework")], ["words", "cards", t("bld.newWords")]] as const).map(([p, ic, label]) => (
            <button key={p} type="button" aria-current={part === p ? "page" : undefined} onClick={() => setPart(p)}>
              <Icon name={ic} /><span>{label}</span><small>{count(p)}</small>
            </button>
          ))}
        </nav>

        <main className="bld-main">
          <div className="mb-4 flex items-start gap-2">
            {part === "lesson" && cur && !studentView ? (
              <FittingTextarea key={cur.id + cur.title} className="editable h1 bld-sec-title" defaultValue={cur.title}
                onChange={() => setSectionError(null)} onBlur={(event) => {
                  const title = sectionTitle(event.currentTarget.value);
                  if (title && title !== cur.title) saveRubrics(rubrics.map(rubric => rubric.id === cur.id ? { ...rubric, title } : rubric));
                }} aria-label={t("bld.rubric")} />
            ) : <h1 className="bld-sec-title">{title}</h1>}
            {part === "lesson" && cur && !studentView && (
              <button className="iconbtn shrink-0" title={t("bld.delRubric")} aria-label={t("bld.delRubric")} onClick={() => { setSaveFailure(null); if (cur) setRemoveSection(cur); }}><Icon name="close" size="sm" /></button>
            )}
          </div>
          {sectionError && !addSec && <div className="alert mb-3" role="alert">{sectionError}</div>}
          {part === "words" && !studentView && <p className="hint mt-0">{t("bld.wordsHint")}</p>}
          {part === "homework" && !studentView && <p className="hint mt-0">{t("bld.hwHint")}</p>}

          {plus(0)}
          {visible.length === 0 && (
            <div className="tk-empty" style={{ cursor: "pointer" }} onClick={() => !studentView && setCatalog({ index: 0 })}>
              <Icon name="plus" />{studentView ? t("bld.emptyStudent") : t("bld.emptySection")}
            </div>
          )}
          {visible.map((task, i) => {
            const sees = !task.hidden && !task.options?.teacherOnly;
            const visibilityLabel = t(sees ? "bld.eyeOn" : "bld.eyeOff");
            const tags = task.options?.tags;
            const topic = !studentView && (tags?.topic || tags?.topicName)
              ? topicLabel(tags.topic, tags.topicName, lang) : "";
            const actions = studentView ? (
              <span className="bld-acts gap-1.5" title={t("bld.studentBtns")}>
                <span className="iconbtn" aria-hidden="true"><Icon name="pointer" size="sm" /></span>
                <span className="btn secondary sm" aria-disabled="true"><Icon name="qmark" size="sm" />{t("cls.unclear")}</span>
              </span>
            ) : (
              <div className="bld-acts">
                <button type="button" className="iconbtn" title={t("bld.editTask")} aria-label={t("bld.editTask")} disabled={pending} onClick={() => { setError(null); setEditing({ task }); }}><Icon name="pencil" size="sm" /></button>
                <button type="button" className="iconbtn" disabled={i === 0} title={t("bld.taskUp")} aria-label={t("bld.taskUp")} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className="iconbtn" disabled={i === visible.length - 1} title={t("bld.taskDown")} aria-label={t("bld.taskDown")} onClick={() => move(i, 1)}>↓</button>
                <button type="button" className="iconbtn" title={t("common.delete")} aria-label={t("common.delete")} onClick={() => { setSaveFailure(null); setRemoveCard(task); }}><Icon name="close" size="sm" /></button>
                <BuilderTaskMenu>
                  <button type="button" aria-pressed={!sees} onClick={() => go(() => toggleStudentSees(task.id))}>
                    <Icon name={sees ? "eye" : "eyeoff"} size="sm" />{visibilityLabel}
                  </button>
                  <div className="small muted px-2 pb-1 mt-1">{t("bld.moveTo")}</div>
                  {rubrics.map((r) => !inDest(task, "lesson", r.id) && <button key={r.id} type="button" onClick={() => moveTo(task, "lesson", r.id)}><Icon name="book" size="sm" />{r.title}</button>)}
                  {task.section !== "homework" && <button type="button" onClick={() => moveTo(task, "homework", null)}><Icon name="home" size="sm" />{t("nav.homework")}</button>}
                  {task.section !== "words" && <button type="button" onClick={() => moveTo(task, "words", null)}><Icon name="cards" size="sm" />{t("bld.newWords")}</button>}
                </BuilderTaskMenu>
              </div>
            );
            return (
              <div key={task.id}>
                <div className={task.hidden || task.options?.teacherOnly ? "tk-teacheronly" : ""}>
                  <KeyCtx.Provider value={!studentView}><TaskCard
                    task={task}
                    teacherPreview={!studentView}
                    index={visible.filter((x, j) => j <= i && numbered(x)).length - 1}
                    toolbar={actions}
                    footer={topic ? <div className="bld-task-topic"><span className="tchip" title={t("tg.topic")}>{topic}</span></div> : undefined}
                  /></KeyCtx.Provider>
                </div>
                {plus(i + 1)}
              </div>
            );
          })}

          {part === "lesson" && rubrics.length > 0 && (
            <div className="bld-foot">
              <button className="btn secondary" disabled={ri <= 0} onClick={() => setActive(rubrics[ri - 1]?.id)}><Icon name="chevl" size="sm" />{rubrics[ri - 1]?.title ?? ""}</button>
              <div className="flex min-w-0 max-w-full items-start gap-2">
                <SectionPicker sections={rubrics} active={active} onPick={setActive} />
                {!studentView && <button className="btn tinted" aria-label={t("bld.addRubric")} title={t("bld.addRubric")} onClick={() => { const r = { id: randomId(), title: t("bld.newRubric") }; saveRubrics([...rubrics, r], () => setActive(r.id)); }}>+</button>}
              </div>
              <button className="btn secondary" disabled={ri >= rubrics.length - 1} onClick={() => setActive(rubrics[ri + 1]?.id)}>{rubrics[ri + 1]?.title ?? ""}<Icon name="right" size="sm" /></button>
            </div>
          )}
        </main>

        <aside className="bld-side">
          {/* шапка: учебник, урок, подзаголовок */}
          <div className="bs-head">
            {/* картинка урока: своя (загружает учитель) или обложка курса */}
            <div className="bs-cover" style={(d.cover || d.course.cover) ? { background: `center / cover url(${d.cover || d.course.cover})` } : undefined}>
              {!d.cover && !d.course.cover && <Icon name="image" size="lg" />}
              {!studentView && (
                <span className="bs-cover-acts">
                  <button type="button" className="bs-cover-btn" disabled={coverUpload.busy || pending} onClick={() => coverUpload.inputRef.current?.click()} title={t("bld.coverSet")} aria-label={t("bld.coverSet")}><Icon name="image" size="sm" />{d.cover ? t("bld.coverChange") : t("bld.coverAdd")}</button>
                  {d.cover && <button type="button" className="bs-cover-btn" disabled={coverUpload.busy || pending} onClick={() => { coverUpload.clearError(); go(() => updateLessonMeta(d.id, { cover: null })); }} aria-label={t("bld.coverDel")} title={t("bld.coverDel")}><Icon name="close" size="sm" /></button>}
                </span>
              )}
              <input ref={coverUpload.inputRef} type="file" accept="image/*" hidden onChange={coverUpload.onChange} />
            </div>
            {!studentView && coverUpload.feedback}
          </div>

          {/* секции урока: список, перетаскивание, добавление своей или готовой */}
          <section className="bs-group">
            <div className="bs-label"><span>{t("bld.sections")}</span>
              {!studentView && <button type="button" className="bs-plus" aria-label={t("bld.addRubric")} title={t("bld.addRubric")} aria-expanded={addSec} onClick={() => setAddSec((x) => !x)}><Icon name="plus" size="sm" /></button>}
            </div>
            <div className="bs-list">
              {rubrics.map((r, i) => (
                <button key={r.id} type="button" className={`bs-row ${part === "lesson" && r.id === active ? "on" : ""}`} onClick={() => { setPart("lesson"); setActive(r.id); }}
                  draggable={!studentView} onDragStart={(e) => e.dataTransfer.setData("text/rubric", r.id)} onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { const from = rubrics.findIndex((x) => x.id === e.dataTransfer.getData("text/rubric")); if (from >= 0 && from !== i) { const n = [...rubrics]; const [x] = n.splice(from, 1); n.splice(i, 0, x); saveRubrics(n); } }}>
                  <span className="ln">{i + 1}</span><span className="grow">{r.title}</span><span className="bs-count">{d.tasks.filter((x) => x.section === "lesson" && (x.rubricId === r.id || (!x.rubricId && i === 0))).length}</span>
                </button>
              ))}
              {!studentView && !addSec && <button type="button" className="bs-row bs-addrow" onClick={() => setAddSec(true)}><span className="ln"><Icon name="plus" size="sm" /></span><span className="grow">{t("bld.addRubric")}</span></button>}
            </div>
            {!studentView && addSec && (() => {
              const add = (title: string) => {
                const x = sectionTitle(title);
                if (!x) return;
                const r = { id: randomId(), title: x };
                saveRubrics([...rubrics, r], () => {
                  setPart("lesson"); setActive(r.id); setSecName(""); setAddSec(false);
                });
              };
              const ready = RUBRICS.filter((x) => !rubrics.some((r) => r.title.toLowerCase() === x.toLowerCase()));
              return (
                <div className="bs-new">
                  <FittingTextarea className="input w-full" autoFocus value={secName} placeholder={t("bld.secName")} aria-label={t("bld.secName")}
                    onChange={(e) => { setSecName(e.target.value); setSectionError(null); }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(secName); } if (e.key === "Escape") { setAddSec(false); setSecName(""); setSectionError(null); } }} />
                  {sectionError && <div className="alert" role="alert">{sectionError}</div>}
                  {ready.length > 0 && <>
                    <div className="bs-hint">{t("bld.secPick")}</div>
                    <div className="flex flex-wrap gap-1.5">{ready.map((x) => <button key={x} type="button" className="pchip" disabled={pending} onClick={() => add(x)}>{x}</button>)}</div>
                  </>}
                  <div className="flex gap-2">
                    <button type="button" className="btn primary sm" disabled={pending || !secName.trim()} onClick={() => add(secName)}>{t("bld.secAdd")}</button>
                    <button type="button" className="btn plain sm" onClick={() => { setAddSec(false); setSecName(""); setSectionError(null); }}>{t("common.cancel")}</button>
                  </div>
                </div>
              );
            })()}
          </section>

          {!studentView && key && part === "lesson" && (
            <section className="bs-group">
              <div className="bs-label"><span>{t("bld.tipsFor", { name: cur?.title ?? "" })}</span></div>
              <div className="bs-card bs-tips">
                {RTIPS[key].tips.map((x, i) => <p key={i}>{L(x)}</p>)}
                <div className="flex flex-wrap gap-1.5">
                  {RTIPS[key].tasks.map((ty) => <button key={ty} type="button" className="pchip" onClick={() => newTask(ty, list.length)}>+ {lang === "en" ? TYPES[ty].en : TYPES[ty].ru}</button>)}
                </div>
              </div>
            </section>
          )}

          <Outcomes d={d} onSave={(v) => go(() => updateLessonMeta(d.id, { outcomes: v }))} readOnly={studentView} />

          {/* длительность — единственное, чего нет в шапке и в блоке «Для учителя» */}
          <section className="bs-group">
            <div className="bs-durrow">
              <span className="bs-label m-0"><span>{t("crs.duration")}</span></span>
              {studentView ? <span className="small muted">{d.durationMin} {t("dash.min")}</span> : (
                <select className="bs-dur" value={d.durationMin} aria-label={t("crs.duration")} onChange={(e) => go(() => updateLessonMeta(d.id, { durationMin: +e.target.value }))}>
                  {[30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} {t("dash.min")}</option>)}
                </select>
              )}
            </div>
          </section>

          {/* сведения об уроке, цели и ход урока — в самом низу; ученику не показываются */}
          {!studentView && <TeacherInfo info={d.teacherInfo} open={false} onSave={(v) => go(() => updateTeacherInfo(d.id, v))} />}
        </aside>
      </div>

      {catalog && <Catalog fav={d.fav} onImport={() => attachHere("source", catalog.index)}
        onImportJson={() => attachHere("json", catalog.index)} onClose={() => setCatalog(null)}
        onPick={(ty) => { const idx = catalog.index; setCatalog(null); newTask(ty, idx); }} />}
      {attachment?.lessonId === d.id && <ExerciseAttachment lessonId={attachment.lessonId} format={attachment.format} onClose={() => setAttachment(null)}
        onInsert={async (draft) => {
          if (savingRef.current) return { ok: false, error: t("bld.saveBusy") };
          savingRef.current = true;
          setSaveState("saving"); setSaveFailure(null);
          try {
            const result = await saveTask(attachment.lessonId, null, {
              section: attachment.section, rubricId: attachment.rubricId,
              type: draft.type, title: draft.title, content: draft.content, options: draft.options ?? {},
            }, attachment.position, true);
            setSaveState(result.ok ? "saved" : "failed");
            if (result.ok) setTimeout(() => router.refresh(), 0);
            else setSaveFailure(result.error);
            return result;
          } catch {
            setSaveState("failed"); setSaveFailure(t("bld.saveFailed"));
            return { ok: false as const, error: t("bld.saveFailed") };
          } finally { savingRef.current = false; }
        }}
        onPick={(draft) => {
          setEditing({
            position: attachment.position, attachmentAnswers: draft.answers,
            task: {
              id: "new", type: draft.type, title: draft.title, content: draft.content, options: draft.options ?? {},
              section: attachment.section, rubricId: attachment.rubricId, hidden: false,
            },
          });
          setAttachment(null);
        }} />}
      {editing && (
        <TaskEditor
          lessonId={d.id}
          initial={editing.task}
          pending={pending}
          error={error}
          attachmentAnswers={editing.attachmentAnswers}
          onClose={() => { setEditing(null); setError(null); }}
          onSave={(task,revision) => go(() => saveTask(d.id, editing.task.id === "new" ? null : editing.task.id, { revision, section: editing.task.section, rubricId: editing.task.rubricId, type: task.type, title: task.title, content: task.content, options: task.options }, editing.position ?? editing.index, editing.attachmentAnswers !== undefined ? true : undefined), () => setEditing(null))}
        />
      )}
      {imp === "file" && <ImportDialog hasTasks={d.tasks.length > 0} lessonId={d.id} section={part} rubricId={part === "lesson" ? active : null} rubrics={rubrics} existingTasks={d.tasks} onClose={() => setImp(null)} onDone={result => { if (result && result.lessonId !== d.id) {router.push("/builder/"+result.lessonId);return;} if(result){setImportedCount(result.n);setPart(result.section);if(result.rubricId){pendingImportedRubric.current=result.rubricId;if(rubrics.some(r=>r.id===result.rubricId))setActive(result.rubricId);}} router.refresh(); }} />}
      {imp === "book" && <BookDialog courseId={d.course.id} onClose={() => setImp(null)} />}
      {shareOpen && <ShareDialog d={d} onClose={() => setShareOpen(false)} />}
      {startOpen && (
        <Dialog open onClose={() => setStartOpen(false)} title={t("bld.start")}>
          <p className="muted mt-0">{t("crs.assignLead")}</p>
          <div className="pick" style={{ maxHeight: 300 }}>
            {d.students.map((s) => (
              <button key={s.id} type="button" disabled={!s.next || pending} onClick={() => run(() => assignLesson(d.id, s.id), () => setStartOpen(false))}>
                <span className="grow text-left"><b className="block">{s.name}</b><span className="small muted">{s.next ? t("crs.nextAt", { d: s.next }) : t("prof.noNext")}</span></span>
              </button>
            ))}
            {d.students.length === 0 && <p className="hint p-2">{t("inviteT.none")}</p>}
          </div>
          <p className="hint mb-0">{t("bld.openClassSoon")}</p>
          {error && <div className="alert mt-3">{error}</div>}
        </Dialog>
      )}
    </div>
  );
}

function Outcomes({ d, onSave, readOnly }: { d: BuilderData; onSave: (v: string[]) => void; readOnly: boolean }) {
  const { t } = useT();
  const [v, setV] = useState(d.outcomes.join("\n"));
  useEffect(() => { setV(d.outcomes.join("\n")); }, [d.outcomes]);
  return (
    <section className="bs-group">
      <div className="bs-label"><span>{t("bld.outcomes")}</span></div>
      {readOnly ? <ul className="bs-card m-0 pl-8">{d.outcomes.map((x, i) => <li key={i}>{x}</li>)}</ul> : (
        <textarea className="textarea bs-out" rows={3} value={v} placeholder={t("bld.outcomesPh")} onChange={(e) => setV(e.target.value)} onBlur={() => v !== d.outcomes.join("\n") && onSave(v.split("\n"))} aria-label={t("bld.outcomes")} />
      )}
    </section>
  );
}

function ShareDialog({ d, onClose }: { d: BuilderData; onClose: () => void }) {
  const { t } = useT();
  const { pending, run } = useRun();
  const [on, setOn] = useState(d.share.on);
  const [token, setToken] = useState(d.share.token);
  const [copied, setCopied] = useState(false);
  const link = token ? `${d.appUrl}/share/${token}` : "";
  return (
    <Dialog open onClose={onClose} title={t("bld.share")}>
      <label className="setting"><span><b className="block">{t("bld.shareLink")}</b><span className="small muted">{t("bld.shareHint")}</span></span>
        <span className="switch"><input type="checkbox" checked={on} disabled={pending} onChange={(e) => { const v = e.target.checked; setOn(v); run(() => setShare(d.id, v), (r) => setToken(r.token ?? token)); }} /><span /></span>
      </label>
      {on && token && (
        <div className="mt-3 flex flex-col gap-2">
          <code className="break-all rounded-xl bg-surface2 p-3 text-[13px]">{link}</code>
          <div className="flex flex-wrap gap-2">
            <button className="btn tinted sm" onClick={async () => { try { await navigator.clipboard.writeText(link); } catch { window.prompt("", link); } setCopied(true); }}><Icon name={copied ? "check" : "link"} size="sm" />{copied ? t("inviteT.copied") : t("inviteT.copy")}</button>
            <a className="btn secondary sm" href={link} target="_blank" rel="noreferrer">{t("bld.openLink")}</a>
            <button className="btn plain sm" disabled={pending} onClick={() => run(() => resetShare(d.id), (r) => { setToken(r.token ?? null); setCopied(false); })}>{t("bld.newLink")}</button>
          </div>
        </div>
      )}
      <div className="mt-5 border-t border-sep pt-4">
        <b className="block">{t("bld.pdf")}</b>
        <span className="small muted">{t("bld.pdfHint")}</span>
        <div className="mt-2 flex gap-2">
          <a className="btn secondary sm" href={`/builder/${d.id}/print`} target="_blank" rel="noreferrer"><Icon name="dl" size="sm" />{t("bld.pdfStudent")}</a>
          <a className="btn secondary sm" href={`/builder/${d.id}/print?keys=1`} target="_blank" rel="noreferrer"><Icon name="dl" size="sm" />{t("bld.pdfKeys")}</a>
        </div>
      </div>
    </Dialog>
  );
}
