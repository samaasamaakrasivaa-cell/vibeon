"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { useT } from "@/lib/i18n/client";
import { COURSE_CATEGORIES } from "@/lib/tasks/catalog";
import {
  assignLesson, createLessonTemplate, createUnit, deleteCourse, deleteLessonTemplate, deleteUnit, mergeLessons,
  placeLessons, reorderUnits, updateCourse, updateLessonMeta, updateTeacherInfo, updateUnit,
} from "@/lib/teacher/courses";
import { COVER, COVER_INK } from "./CoursesBoard";
import { CourseOutlineImport } from "./CourseOutlineImport";
import { TeacherInfo } from "../lesson/TeacherInfo";
import { AIM_KEYS, hasInfo, type TInfo } from "@/lib/tasks/teacher-info";
import type { DictKey } from "@/lib/i18n/dict";
import { ImportDialog } from "../ai/BookImport";
import { useRouter } from "next/navigation";
import { useRun } from "./useRun";

type Lesson = { id: string; title: string; subtitle: string | null; cover: string | null; durationMin: number; tasks: number; info: TInfo };
type Unit = { id: string; title: string; topics: string[]; collapsed: boolean; lessons: Lesson[] };
export type CourseData = { id: string; title: string; level: string | null; category: string; cover: string | null; color: number; units: Unit[]; studentsOn: number };
export type AssignStudent = { id: string; name: string; next: string | null };

export async function upload(file: File) {
  const fd = new FormData();
  fd.append("file", file);
  const r = await fetch("/api/upload", { method: "POST", body: fd });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "upload");
  return (await r.json()) as { url: string; name: string };
}

/** Поле, которое редактируется на месте и сохраняется при уходе с него. */
function Editable({ value, onSave, className = "", placeholder }: { value: string; onSave: (v: string) => void; className?: string; placeholder?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => { setV(value); }, [value]);
  return (
    <input className={`editable ${className}`} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
      onBlur={() => v.trim() !== value && onSave(v)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} onClick={(e) => e.preventDefault()} />
  );
}

export function CourseView({ c, students }: { c: CourseData; students: AssignStudent[] }) {
  const { t, lang } = useT();
  const { pending, error, run } = useRun();
  const router = useRouter();
  const [units, setUnits] = useState(c.units);
  useEffect(() => { setUnits(c.units); }, [c.units]);
  const [drag, setDrag] = useState<{ kind: "unit" | "lesson"; id: string } | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [assign, setAssign] = useState<Lesson | null>(null);
  const [edit, setEdit] = useState(false);
  const [importOutline, setImportOutline] = useState(false);
  const [open, setOpen] = useState<string | null>(null); // развёрнутый урок: сведения, цели, ход урока
  const [newIn, setNewIn] = useState<string | null>(null); // «+ Урок»: окно нового урока в этом юните
  const [impTo, setImpTo] = useState<{ id: string; tasks: number } | null>(null); // загрузить файл урока, не открывая конструктор
  const [f, setF] = useState({ title: c.title, level: c.level ?? "", category: c.category });
  const fileRef = useRef<HTMLInputElement>(null);
  const lessonsTotal = units.reduce((a, u) => a + u.lessons.length, 0);
  const minutes = units.reduce((a, u) => a + u.lessons.reduce((b, l) => b + l.durationMin, 0), 0);
  let n = 0;

  const dropUnit = (beforeId: string) => {
    if (drag?.kind !== "unit" || drag.id === beforeId) return;
    const ids = units.map((u) => u.id);
    const from = ids.indexOf(drag.id), to = ids.indexOf(beforeId);
    const next = [...units]; const [x] = next.splice(from, 1); next.splice(to, 0, x);
    setUnits(next); setDrag(null);
    run(() => reorderUnits(c.id, next.map((u) => u.id)));
  };
  const dropLesson = (unitId: string, beforeId: string | null) => {
    if (drag?.kind !== "lesson") return;
    const lesson = units.flatMap((u) => u.lessons).find((l) => l.id === drag.id)!;
    const next = units.map((u) => ({ ...u, lessons: u.lessons.filter((l) => l.id !== drag.id) }));
    const target = next.find((u) => u.id === unitId)!;
    const at = beforeId ? target.lessons.findIndex((l) => l.id === beforeId) : target.lessons.length;
    target.lessons.splice(at < 0 ? target.lessons.length : at, 0, lesson);
    setUnits(next); setDrag(null);
    run(() => placeLessons(unitId, target.lessons.map((l) => l.id)));
  };

  return (
    <>
      <div className="chead">
        <div className="ccover" style={{ background: c.cover ? `center / cover url(${c.cover})` : COVER[c.color % 6], color: COVER_INK[c.color % 6] }}>
          {!c.cover && <Icon name="book" />}
          <button type="button" className="coverbtn" aria-label={t("crs.cover")} title={t("crs.cover")} onClick={() => fileRef.current?.click()}><Icon name="image" size="sm" /></button>
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={async (e) => { const file = e.target.files?.[0]; if (file) { const r = await upload(file); run(() => updateCourse(c.id, { cover: r.url })); } }} />
        </div>
        <div className="flex-1">
          <div className="small font-bold tracking-wide text-accent">{t("crs.course").toUpperCase()}</div>
          <h1 className="mt-1">{c.title}</h1>
          <div className="mt-3 flex flex-wrap gap-2">
            {c.level && <span className="metapill"><Icon name="chart" size="sm" />{c.level}</span>}
            <span className="metapill"><Icon name="book" size="sm" />{t("crs.units", { n: units.length })}</span>
            <span className="metapill"><Icon name="cal" size="sm" />{t("crs.lessons", { n: lessonsTotal })}</span>
            <span className="metapill"><Icon name="clock" size="sm" />≈ {Math.round(minutes / 60)} {t("crs.h")}</span>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button className="btn primary" disabled={pending} onClick={() => run(() => createUnit(c.id, ""))}><Icon name="plus" size="sm" />{t("crs.newUnit")}</button>
            <button className="btn secondary sm" onClick={() => setEdit(true)}><Icon name="pencil" size="sm" />{t("crs.edit")}</button>
            <button type="button" className="btn secondary sm" onClick={() => setImportOutline(true)}><Icon name="down" size="sm" />{t("crs.outline.open")}</button>
            <span className="small muted inline-flex items-center gap-1"><Icon name="users" size="sm" />{t("crs.studentsOn", { n: c.studentsOn })}</span>
          </div>
        </div>
      </div>

      <div className="alert ok my-4 flex items-center gap-2" style={{ background: "var(--accent-bg)", color: "var(--accent-text)" }}>
        <Icon name="info" size="sm" />{t("crs.dragHint")}
      </div>
      {checked.length >= 2 && (
        <div className="mb-4 flex items-center gap-3">
          <button className="btn primary sm" disabled={pending} onClick={() => confirm(t("crs.mergeQ")) && run(() => mergeLessons(checked), () => setChecked([]))}>{t("crs.merge", { n: checked.length })}</button>
          <button className="btn plain sm" onClick={() => setChecked([])}>{t("common.cancel")}</button>
        </div>
      )}
      {error && <div className="alert mb-4">{error}</div>}

      {units.map((u, ui) => (
        <section key={u.id} className={`unit ${drag?.id === u.id ? "opacity-50" : ""}`} onDragOver={(e) => e.preventDefault()} onDrop={() => (drag?.kind === "unit" ? dropUnit(u.id) : dropLesson(u.id, null))}>
          <div className="unithead" draggable onDragStart={() => setDrag({ kind: "unit", id: u.id })}>
            <span className="draghandle">⋮⋮</span>
            <button className="iconbtn" aria-label="collapse" onClick={() => run(() => updateUnit(u.id, { collapsed: !u.collapsed }))} style={{ transform: u.collapsed ? "rotate(-90deg)" : "none" }}>▾</button>
            <span className="unitbadge"><small>UNIT</small><b>{ui + 1}</b></span>
            <div className="min-w-0 flex-1">
              <Editable className="text-[19px] font-bold" value={u.title} onSave={(v) => run(() => updateUnit(u.id, { title: v }))} />
              {/* основные темы юнита — через запятую; видны в выборе урока, у ученика и в маршруте к цели */}
              <Editable className="unit-topics" value={u.topics.join(", ")} placeholder={t("crs.unitTopicsPh")} onSave={(v) => run(() => updateUnit(u.id, { outcomes: v.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) }))} />
            </div>
            <span className="small muted whitespace-nowrap">{t("crs.lessons", { n: u.lessons.length })}</span>
            <button className="btn secondary sm" disabled={pending} onClick={() => setNewIn(u.id)}><Icon name="plus" size="sm" />{t("crs.lesson")}</button>
            <button className="iconbtn" title={t("crs.delUnit")} aria-label={t("crs.delUnit")} onClick={() => confirm(t("crs.delUnitQ", { name: u.title })) && run(() => deleteUnit(u.id))}>✕</button>
          </div>
          {!u.collapsed && (
            <div className="py-2">
              {u.lessons.length === 0 && <p className="hint px-5 py-2 m-0">{t("crs.noLessons")}</p>}
              {u.lessons.map((l) => {
                n++;
                return (
                  <div key={l.id} className={`lrow-wrap ${open === l.id ? "open" : ""}`}>
                  <div className={`lrow ${drag?.id === l.id ? "dragging" : ""}`} draggable onDragStart={(e) => { e.stopPropagation(); setDrag({ kind: "lesson", id: l.id }); }}
                    onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.stopPropagation(); dropLesson(u.id, l.id); }}>
                    <span className="draghandle">⋮⋮</span>
                    <input type="checkbox" className="check" checked={checked.includes(l.id)} onChange={(e) => setChecked(e.target.checked ? [...checked, l.id] : checked.filter((x) => x !== l.id))} aria-label={t("crs.select")} />
                    <span className="ln">{n}</span>
                    {/* картинка урока: нажать — загрузить (видна в выборе урока и у ученика в «Мои уроки») */}
                    <LessonCover id={l.id} cover={l.cover} run={run} />
                    <button type="button" className="lrow-main" onClick={() => setOpen(open === l.id ? null : l.id)} aria-expanded={open === l.id}>
                      <b>{l.title}</b>
                      <span className="lrow-meta">
                        {(l.info.info || l.subtitle) && <span className="lrow-theme">{(l.info.info || l.subtitle || "").split("\n")[0]}</span>}
                        {l.info.level && <span className="pill blue">{l.info.level}</span>}
                        <span className="text-text3">{l.durationMin} {t("dash.min")} · {t("crs.tasks", { n: l.tasks })}</span>
                      </span>
                    </button>
                    <div className="lacts">
                      <button type="button" className={`iconbtn lrow-more ${open === l.id ? "on" : ""}`} title={t("crs.details")} aria-label={t("crs.details")} onClick={() => setOpen(open === l.id ? null : l.id)}><Icon name="chevd" size="sm" /></button>
                      <button type="button" className="iconbtn" title={t("crs.importLesson")} aria-label={t("crs.importLesson")} onClick={() => setImpTo({ id: l.id, tasks: l.tasks })}><Icon name="down" size="sm" /></button>
                      <Link href={`/builder/${l.id}`} className="btn secondary sm"><Icon name="pencil" size="sm" />{t("crs.builder")}</Link>
                      <button className="btn plain sm" onClick={() => setAssign(l)}><Icon name="send" size="sm" />{t("crs.assign")}</button>
                      <button className="iconbtn" title={t("common.delete")} aria-label={t("common.delete")} onClick={() => confirm(t("crs.delLessonQ", { name: l.title })) && run(() => deleteLessonTemplate(l.id))}><Icon name="close" size="sm" /></button>
                    </div>
                  </div>
                  {open === l.id && (
                    <div className="lrow-det">
                      <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
                        <label className="field"><span className="flabel">{t("crs.lessonTitle")}</span><Editable className="input" value={l.title} onSave={(v) => run(() => updateLessonMeta(l.id, { title: v }))} /></label>
                        <label className="field"><span className="flabel">{t("crs.duration")}</span>
                          <select className="select" value={l.durationMin} onChange={(e) => run(() => updateLessonMeta(l.id, { durationMin: +e.target.value }))}>{[30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} {t("dash.min")}</option>)}</select>
                        </label>
                      </div>
                      <TeacherInfo info={l.info} open onSave={(v) => run(() => updateTeacherInfo(l.id, v))} />
                    </div>
                  )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ))}

      {newIn && <NewLesson unitId={newIn} onClose={() => setNewIn(null)} />}

      <div className="mt-8 border-t border-sep pt-4">
        <button className="btn plain" style={{ color: "var(--bad)" }} onClick={() => confirm(t("crs.delCourseQ", { name: c.title })) && run(() => deleteCourse(c.id))}>{t("crs.delCourse")}</button>
      </div>

      {importOutline && <CourseOutlineImport courseId={c.id} onClose={() => setImportOutline(false)} onSaved={() => {
        setImportOutline(false);
        router.refresh();
      }} />}
      {impTo && <ImportDialog lessonId={impTo.id} section="lesson" rubricId={null} hasTasks={impTo.tasks > 0} onDone={() => router.refresh()} onClose={() => setImpTo(null)} />}
      <Dialog open={!!assign} onClose={() => setAssign(null)} title={`${t("crs.assign")}: ${assign?.title ?? ""}`}>
        <p className="muted mt-0">{t("crs.assignLead")}</p>
        {students.length === 0 ? <p className="hint">{t("inviteT.none")}</p> : (
          <div className="pick" style={{ maxHeight: 320 }}>
            {students.map((s) => (
              <button key={s.id} type="button" disabled={!s.next || pending} onClick={() => assign && run(() => assignLesson(assign.id, s.id), () => setAssign(null))}>
                <span className="grow text-left"><b className="block">{s.name}</b><span className="small muted">{s.next ? t("crs.nextAt", { d: s.next }) : t("prof.noNext")}</span></span>
              </button>
            ))}
          </div>
        )}
        {error && <div className="alert mt-3">{error}</div>}
      </Dialog>

      <Dialog open={edit} onClose={() => setEdit(false)} title={t("crs.edit")}>
        <div className="flex flex-col gap-3">
          <div className="field"><label htmlFor="ce-t">{t("crs.title")}</label><input id="ce-t" className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="field"><label htmlFor="ce-l">{t("prof.level")}</label><input id="ce-l" className="input" value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })} /></div>
            <div className="field"><label htmlFor="ce-c">{t("crs.category")}</label>
              <select id="ce-c" className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
                {COURSE_CATEGORIES.map((x) => <option key={x[0]} value={x[0]}>{lang === "en" ? x[1] : x[2]}</option>)}
              </select>
            </div>
          </div>
          {c.cover && <button className="btn plain sm self-start" onClick={() => run(() => updateCourse(c.id, { cover: null }))}>{t("crs.removeCover")}</button>}
        </div>
        <div className="actions">
          <button className="btn secondary" onClick={() => setEdit(false)}>{t("common.cancel")}</button>
          <button className="btn primary" disabled={pending} onClick={() => run(() => updateCourse(c.id, f), () => setEdit(false))}>{t("common.save")}</button>
        </div>
      </Dialog>
    </>
  );
}

/** «+ Урок»: название (обязательно), тема, длительность, уровень и цели — по желанию, их можно заполнить позже или подтянуть из файла урока. */
function NewLesson({ unitId, onClose }: { unitId: string; onClose: () => void }) {
  const { t } = useT();
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [dur, setDur] = useState(60);
  const [level, setLevel] = useState("");
  const [info, setInfo] = useState("");
  const [aims, setAims] = useState<Record<string, string>>({});
  const [overview, setOverview] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [made, setMade] = useState<{ id: string; rubricId: string | null } | null>(null); // создали шапку и сразу грузим файл урока
  const create = async (thenBuild: boolean | "import") => {
    setBusy(true); setErr(null);
    // те же поля, что в блоке «Для учителя» в конструкторе: уровень, Lesson info, цели, ход урока
    const ti: TInfo = { level, info, aims, overview };
    const r = await createLessonTemplate(unitId, title, { durationMin: dur, info: hasInfo(ti) ? ti : undefined }).catch(() => ({ ok: false as const, error: t("pl.err.net") }));
    setBusy(false);
    if (!r.ok) { setErr(r.error); return; }
    if (thenBuild === "import" && r.id) { setMade({ id: r.id, rubricId: (r as { rubricId?: string }).rubricId ?? null }); return; }
    if (thenBuild && r.id) router.push(`/builder/${r.id}`); else { router.refresh(); onClose(); }
  };
  // файл урока: импорт сразу после создания шапки; после загрузки — в конструктор, посмотреть результат
  if (made) return <ImportDialog lessonId={made.id} section="lesson" rubricId={made.rubricId} onDone={() => {}} onClose={() => router.push(`/builder/${made.id}`)} />;
  return (
    <Dialog open onClose={onClose} title={t("crs.newLesson")} wide>
      <div className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_120px_96px]">
          <label className="field"><span className="flabel">{t("crs.lessonTitle")}</span><input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("crs.lessonTitlePh")} maxLength={160} /></label>
          <label className="field"><span className="flabel">{t("crs.duration")}</span><select className="select" value={dur} onChange={(e) => setDur(+e.target.value)}>{[30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} {t("dash.min")}</option>)}</select></label>
          <label className="field"><span className="flabel">{t("ti.level")}</span><input className="input" value={level} onChange={(e) => setLevel(e.target.value)} placeholder="B1" maxLength={20} /></label>
        </div>
        <details className="nl-aims">
          <summary>{t("ti.title")}: {t("ti.info")}, {t("ti.aims")}, {t("ti.overview")} <span className="small muted">— {t("crs.later")}</span></summary>
          <div className="flex flex-col gap-3 mt-3">
            <label className="field"><span className="flabel">{t("ti.info")}</span><textarea className="textarea" rows={2} value={info} onChange={(e) => setInfo(e.target.value)} placeholder={t("ti.infoPh")} /></label>
            <div className="flabel">{t("ti.aims")}</div>
            {AIM_KEYS.map((k) => <label key={k} className="field"><span className="small">{t(`ti.aim.${k}` as DictKey)}</span><textarea className="textarea" rows={2} value={aims[k] ?? ""} onChange={(e) => setAims((a) => ({ ...a, [k]: e.target.value }))} /></label>)}
            <label className="field"><span className="flabel">{t("ti.overview")}</span><textarea className="textarea" rows={4} value={overview} onChange={(e) => setOverview(e.target.value)} placeholder={t("ti.overviewPh")} /></label>
          </div>
        </details>
        <p className="hint m-0">{t("crs.newLessonHint")}</p>
        {err && <div className="alert">{err}</div>}
      </div>
      <div className="actions">
        <button type="button" className="btn secondary" onClick={onClose}>{t("common.cancel")}</button>
        <button type="button" className="btn secondary" disabled={busy || !title.trim()} onClick={() => void create(false)}>{t("crs.createLesson")}</button>
        <button type="button" className="btn secondary" disabled={busy || !title.trim()} onClick={() => void create("import")}><Icon name="down" size="sm" />{t("crs.createImport")}</button>
        <button type="button" className="btn primary" disabled={busy || !title.trim()} onClick={() => void create(true)}>{t("crs.createBuild")}</button>
      </div>
    </Dialog>
  );
}

/** Картинка урока в списке курса: превью; нажать — выбрать и загрузить файл. */
function LessonCover({ id, cover, run, big = false }: { id: string; cover: string | null; run: ReturnType<typeof useRun>["run"]; big?: boolean }) {
  const { t } = useT();
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button type="button" className={`lcover ${big ? "big" : ""} ${cover ? "has" : ""}`} style={cover ? { backgroundImage: `url(${cover})` } : undefined}
        title={cover ? t("crs.lessonCoverChange") : t("crs.lessonCoverAdd")} aria-label={cover ? t("crs.lessonCoverChange") : t("crs.lessonCoverAdd")} disabled={busy}
        onClick={(e) => { e.stopPropagation(); ref.current?.click(); }}>
        {!cover && <Icon name="image" size="sm" />}
      </button>
      <input ref={ref} type="file" accept="image/*" hidden onChange={async (e) => {
        const f = e.target.files?.[0]; e.target.value = "";
        if (!f) return;
        setBusy(true);
        const r = await upload(f).catch(() => null);
        setBusy(false);
        if (r) run(() => updateLessonMeta(id, { cover: r.url }));
      }} />
    </>
  );
}
