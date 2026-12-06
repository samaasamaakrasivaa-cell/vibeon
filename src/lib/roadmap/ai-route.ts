"use server";
// Маршрут v2 с ИИ: «Что я понял» (по комплекту разбора и аккаунту) → анкета учителя → маршрут из участков и точек →
// правки в диалоге (с версиями) → подсказки к точке и утверждённое учителем. Имена и контакты в ИИ не уходят.
import { checkpointKind } from "../checkpoints/definition";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";
import { db } from "../db";
import { requireUser } from "../auth/session";
import { getT } from "../i18n/server";
import { llmFor } from "../ai/gateway";
import { modelLabel, modelsFor } from "../ai/models";
import { prompt } from "../ai/prompts";
import { hasCourseOutlineStudentRecords } from "../ai/course-outline-privacy";
import { scrubWithMap } from "../ai/check-core";
import { SHARE_DEFAULT, type Share, type SelfStudy, cleanSelf, BRIEF_KEYS, cleanArticle, cleanInsight, cleanRecs, cleanRoute, compactStages, REC_LISTS, REC_TEXTS, ROUTE_TYPE, runJson, settleHours, toStages, type Insight, type Point, type PointOk } from "../ai/route-core";
import { aiCode, aiCtx } from "../ai/ctx";
import { goalLevel, hoursTo, LEVELS, ROUTE_TYPES, type Stage } from "./cefr";
import { courseOutcomesForRoute } from "./course-outcomes";
import { cleanRoadmapDraft, RoadmapStageOrderError } from "./draft-order";
import { paceKey, PACES, parsePace, selfBudget } from "./math";
import { lessonMinOf } from "./progress";
import { accountStats, testPack } from "./pack";
import { sylTopic, topicsBetween } from "../grammar/syllabus";
import { dossier } from "../lessons/dossier";
import type { RoadmapForm } from "./actions";

type R = { ok: true; id?: string; note?: string } | { ok: false; error: string };
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const refresh = (sid: string) => { revalidatePath(`/teacher/students/${sid}`); revalidatePath("/student/route"); revalidatePath("/student/schedule"); revalidatePath("/student"); };

/** Анкета учителя: рубрики (текст) + короткие поля. */
export type Brief = Partial<Record<(typeof BRIEF_KEYS)[number], string>> & {
  marks?: Record<string, "strong" | "norm" | "weak">; order?: string[]; breaks?: string; variant?: "br" | "am" | "any"; exam?: string;
};
export type InsightSaved = Insight & { model?: string; label?: string; at?: string; edited?: boolean; confirmed?: boolean; confirmedAt?: string; extra?: string };
export type ChatMsg = { role: "teacher" | "ai"; text: string; at: string; files?: string[] };
export type RoadmapMeta = { share: Share; shareSetByTeacher?: boolean; done: number[] };

function cleanBrief(b: Brief): Brief {
  const out: Brief = {};
  for (const k of BRIEF_KEYS) { const v = str(b?.[k], 4000); if (v) out[k] = v; }
  const marks = Object.fromEntries(Object.entries(b?.marks ?? {}).filter(([k, v]) => /^[a-z]{4,12}$/.test(k) && ["strong", "norm", "weak"].includes(v)));
  if (Object.keys(marks).length) out.marks = marks as Brief["marks"];
  const pr = (b?.order ?? []).filter((x) => /^[a-z]{4,12}$/.test(x)).slice(0, 6);
  if (pr.length) out.order = pr;
  if (str(b?.breaks, 300)) out.breaks = str(b.breaks, 300);
  if (b?.variant && ["br", "am", "any"].includes(b.variant)) out.variant = b.variant;
  if (str(b?.exam, 40)) out.exam = str(b.exam, 40);
  return out;
}

async function own(studentId: string) {
  const me = await requireUser("TEACHER");
  const s = await db.student.findUnique({ where: { id: studentId } });
  if (!s || s.teacherId !== me.id) throw new Error("not found");
  return { me, s };
}

/** Черновик маршрута ученика (создаётся с анкетой, если маршрута ещё нет). */
async function roadmapOf(studentId: string, f: RoadmapForm) {
  const cur = await db.roadmap.findFirst({ where: { studentId }, orderBy: { createdAt: "desc" } });
  if (cur) return cur;
  const type = ROUTE_TYPES[f.type] ? f.type : "ge";
  return db.roadmap.create({ data: { studentId, type, goal: str(f.goal, 80) || ROUTE_TYPES[type].goals[0], fromLevel: f.fromLevel || null, pace: f.pace || "2:20", mood: f.mood || "plan" } });
}

/** Параметры маршрута из формы (тип, цель, точка A, срок, темп). */
function routeParams(f: RoadmapForm, fallbackFrom: string) {
  const type = ROUTE_TYPES[f.type] ? f.type : "ge";
  const goal = str(f.goal, 80) || ROUTE_TYPES[type].goals[0];
  const from = (LEVELS as readonly string[]).includes(f.fromLevel) ? f.fromLevel : fallbackFrom;
  const pace = /^[1-7]:\d{1,3}$/.test(f.pace) || PACES.some((p) => paceKey(p) === f.pace) ? f.pace : "2:20";
  return { type, goal, from, pace, gl: goalLevel(type, goal) };
}

/** Всё, что ИИ читает об ученике: комплект разбора, динамика, анкета ученика, параметры маршрута. Без имён и контактов. */
async function context(studentId: string, teacherId: string, f: RoadmapForm, brief: Brief) {
  const s = await db.student.findUniqueOrThrow({ where: { id: studentId } });
  const [pack, account, lessonMin] = await Promise.all([testPack(studentId, teacherId), accountStats(studentId), lessonMinOf(studentId)]);
  const p = routeParams(f, pack?.level?.match(/[ABC][12]\+?/)?.[0] ?? s.level?.match(/[ABC][12]\+?/)?.[0] ?? "B1");
  const pc = parsePace(p.pace);
  const days = f.mood === "slack" ? 5 : 7;
  const weeksLeft = f.deadline ? Math.max(1, Math.round((new Date(`${f.deadline}-01T00:00:00Z`).getTime() - Date.now()) / (7 * 864e5))) : null;
  // самостоятельная работа считается от уроков по расписанию и норм (см. selfBudget); «может лениться» — 5 дней из 7
  const normTotal = Math.max(0, hoursTo(goalLevel(p.type, p.goal)) - hoursTo(p.from));
  const budget = selfBudget(pc.lessons, lessonMin, normTotal, weeksLeft);
  const selfH = f.mood === "slack" ? budget.selfH * (5 / 7) : f.mood === "more" ? budget.selfH * 1.2 : budget.selfH;
  const weekly = budget.lessonH + selfH;
  const form = Object.fromEntries(Object.entries((s.form ?? {}) as Record<string, unknown>)
    .filter(([k, v]) => typeof v === "string" && v.trim() && !/phone|mail|tel|contact|parent|payer|name|birth|source|price|nick|tg|telegram/i.test(k))
    .map(([k, v]) => [k, String(v).slice(0, 400)]));
  const age = s.birthday ? Math.floor((Date.now() - s.birthday.getTime()) / (365.25 * 864e5)) : null;
  // нормы часов между подуровнями от точки A до цели
  const L = LEVELS as readonly string[];
  const a = L.indexOf(p.from), b = L.indexOf(p.gl);
  const hours_guide = a >= 0 && b > a ? Object.fromEntries(L.slice(a, b).map((x, i) => [`${x} → ${L[a + i + 1]}`, hoursTo(L[a + i + 1]) - hoursTo(x)])) : {};
  const route = {
    type: ROUTE_TYPE[p.type] ?? "general", goal: p.goal, goal_level: p.gl, from_level: p.from,
    deadline: f.deadline ?? null,
    weeks_until_deadline: f.deadline ? Math.max(0, Math.round((new Date(`${f.deadline}-01T00:00:00Z`).getTime() - Date.now()) / (7 * 864e5))) : null,
    pace: { lessons_per_week: pc.lessons, lesson_minutes: lessonMin, self_study_minutes_per_week: Math.round(selfH * 60), active_days: days },
    teacher_notes: str(f.note, 1500),
  };
  const lead = f.leadCourseId ? await db.course.findFirst({ where: { id: f.leadCourseId, teacherId }, select: { title: true, units: { orderBy: { order: "asc" }, select: { title: true, outcomes: true } } } }) : null;
  const self_study_budget = { minutes_per_week: Math.round(selfH * 60), lessons_per_week: pc.lessons, lesson_minutes: lessonMin, active_days: days };
  // программа уровня: темы справочника грамматики между точкой A и целью; освоенные по тесту и досье — отдельно
  const mastered = await masteredTopics(studentId, pack);
  const level_syllabus = topicsBetween(p.from, p.gl).map((t) => ({ id: t.id, level: t.level, topic: t.en, core: t.core, mastered: mastered.has(t.id) || (t.aliases ?? []).some((x) => mastered.has(x)) }));
  const courses = lead ? {
    leading: lead.title,
    units: lead.units.map((unit, index) => ({
      title: hasCourseOutlineStudentRecords(unit.title) ? `Unit ${index + 1}` : unit.title,
      outcomes: courseOutcomesForRoute(unit.outcomes),
    })),
  } : null;
  const raw = { pack, account, student: { age, form }, route, brief, hours_guide, self_study_budget, level_syllabus, courses };
  // имена ученика не уходят в ИИ
  const names = [s.name, s.lastName].filter(Boolean) as string[];
  const scrubbed: typeof raw = JSON.parse(scrubWithMap(JSON.stringify(raw), names).text);
  return { input: scrubbed as Record<string, unknown>, weekly, p: { ...p, pace: `${pc.lessons}:${Math.round((selfH * 60) / 7)}` }, pack, selfMin: Math.round(selfH * 60), mastered };
}

/** Темы, которые ученик уже знает: «знает» по placement test и «освоено» в досье. */
async function masteredTopics(studentId: string, pack: Awaited<ReturnType<typeof testPack>>) {
  const own = new Set<string>((pack?.grammarTopics ?? []).filter((t) => t.verdict === "own" && t.id).map((t) => t.id!));
  try { for (const t of (await dossier(studentId)).topics) if (t.status === "own") own.add(t.key); } catch { /* досье может быть пустым */ }
  return own;
}

/** Базовые темы программы: ядро уровня, которое ИИ не разложил по точкам, добавляется точками в участки «новый уровень». */
function fillSyllabus(d: ReturnType<typeof cleanRoute>, mastered: Set<string>) {
  const covered = new Set(d.segments.flatMap((s) => s.points.flatMap((p) => p.topics ?? [])));
  for (const s of d.segments) {
    if (s.kind !== "level") continue;
    const m = s.title.match(/([ABC][12]\+?)\s*(?:→|->|—|–)\s*([ABC][12]\+?)/);
    if (!m) continue;
    const miss = topicsBetween(m[1], m[2], { coreOnly: true }).filter((t) => !covered.has(t.id) && !mastered.has(t.id) && !(t.aliases ?? []).some((a) => mastered.has(a) || covered.has(a)));
    // по две темы одного раздела грамматики в точку
    const byGroup = new Map<string, typeof miss>();
    for (const t of miss) byGroup.set(t.group, [...(byGroup.get(t.group) ?? []), t]);
    for (const ts of byGroup.values()) for (let i = 0; i < ts.length; i += 2) {
      const part = ts.slice(i, i + 2);
      s.points.push({ title: part.map((t) => t.en).join("; "), level: part[0].level.replace("+", ""), hours: 4 * part.length, why: `Из программы уровня ${part[0].level} (справочник грамматики).`, focus: part.map((t) => t.ru).join("; "), hours_why: `тема программы уровня, в тесте не проверена как освоенная → ${4 * part.length} ч`, topics: part.map((t) => t.id) });
      part.forEach((t) => covered.add(t.id));
    }
    s.hours = s.points.reduce((a, p) => a + p.hours, 0);
  }
  return d;
}

/** Анкета сохраняется сама (с задержкой) — ничего не теряется до «Создать черновик». */
export async function saveBrief(studentId: string, f: RoadmapForm, brief: Brief): Promise<R> {
  await own(studentId);
  const r = await roadmapOf(studentId, f);
  await db.roadmap.update({ where: { id: r.id }, data: { brief: json(cleanBrief(brief)) } });
  return { ok: true };
}

/** «Что я понял»: ИИ читает комплект разбора и аккаунт, делает вывод и предзаполняет анкету. */
export async function routeInsight(studentId: string, f: RoadmapForm, brief: Brief): Promise<R> {
  const { me } = await own(studentId);
  const { t } = await getT();
  const r = await roadmapOf(studentId, f);
  const b = cleanBrief(brief);
  const { input, pack } = await context(studentId, me.id, f, b);
  if (!pack && !(await db.checkpoint.count({ where: { studentId, status: "done" } }))) return { ok: false, error: t("rm2.needTest") };
  try {
    const run = await runJson(llmFor("route", await aiCtx(me)), modelsFor("route"), prompt("route-insight"), input, cleanInsight, { tag: "route-insight", maxTokens: 5000, temperature: 0.2 });
    const saved: InsightSaved = { ...run.data, model: run.model, label: modelLabel(run.model), at: new Date().toISOString() };
    await db.roadmap.update({ where: { id: r.id }, data: { insight: json(saved), brief: json(b) } });
    refresh(studentId);
    return { ok: true };
  } catch (e) { console.error("[ai:route-insight]", e); return { ok: false, error: t(`ai.err.${aiCode(e)}`) }; }
}

/** Учитель поправил «Что я понял»: текст вывода и список пробелов (порядок, удаление). */
export async function saveInsight(studentId: string, patch: { summary: string; gaps: Insight["gaps"]; blockers?: string[]; strengths?: string[]; extra?: string; confirmed?: boolean }): Promise<R> {
  await own(studentId);
  const r = await db.roadmap.findFirst({ where: { studentId }, orderBy: { createdAt: "desc" } });
  if (!r?.insight) return { ok: false, error: "no insight" };
  const cur = r.insight as InsightSaved;
  const gaps = (patch.gaps ?? []).slice(0, 20).map((g, i) => ({ topic: str(g.topic, 160), level: str(g.level, 8), priority: i + 1, why: str(g.why, 400) })).filter((g) => g.topic);
  await db.roadmap.update({ where: { id: r.id }, data: { insight: json({ ...cur, summary: str(patch.summary, 3000), gaps,
    ...(patch.blockers ? { blockers: patch.blockers.map((x) => str(x, 400)).filter(Boolean).slice(0, 12) } : {}),
    ...(patch.strengths ? { strengths: patch.strengths.map((x) => str(x, 400)).filter(Boolean).slice(0, 12) } : {}), edited: cur.edited || str(patch.summary, 3000) !== cur.summary || JSON.stringify(gaps.map((g) => g.topic)) !== JSON.stringify(cur.gaps.map((g) => g.topic)), extra: str(patch.extra, 4000), confirmed: !!patch.confirmed, confirmedAt: patch.confirmed ? cur.confirmedAt ?? new Date().toISOString() : undefined }) } });
  refresh(studentId);
  return { ok: true };
}

const pushVersion = (versions: unknown, r: { stages: unknown; aiDraft: unknown }, note: string) =>
  [{ at: new Date().toISOString(), note, stages: r.stages, aiDraft: r.aiDraft }, ...((versions as unknown[]) ?? [])].slice(0, 20);

/** Сохранить черновик ИИ в маршрут: часы считает платформа, подсказки и утверждённое в точках сохраняются. */
async function saveDraft(rid: string, run: { data: ReturnType<typeof cleanRoute>; model: string; ms: number; fallbackFrom?: string }, weekly: number, gl: string, prev: Stage[], extra: Prisma.RoadmapUpdateInput) {
  const d = settleHours(run.data, weekly, hoursTo);
  const stages = toStages(d, gl, prev);
  const lastCp = d.segments[d.segments.length - 1]?.checkpoint?.pass_rule;
  const aiDraft = { model: run.model, label: modelLabel(run.model), fallbackFrom: run.fallbackFrom ?? null, ms: run.ms, start: d.start, goal: d.goal, weekly_hours: d.weekly_hours, total_hours: d.total_hours, forecast_weeks: d.forecast_weeks, deadline_check: d.deadline_check, risks: d.risks, pace_options: d.pace_options, student_message: d.student_message, changes: d.changes, self_study: d.self_study, at: new Date().toISOString(), v: 2 };
  const cur = await db.roadmap.findUnique({ where: { id: rid }, select: { meta: true, criteria: true } });
  const meta = cur?.meta as RoadmapMeta | null;
  const prevCrit = ((cur?.criteria as unknown[]) ?? []).map((x) => String(x));
  const doneText = new Set((meta?.done ?? []).map((i) => prevCrit[i]).filter(Boolean));
  // галочки «показать ученику»: ИИ предлагает, но выбор учителя сохраняется; отметки критериев сбрасываются при новых критериях
  const crit = d.goal.criteria.length ? d.goal.criteria : [d.goal.explanation, lastCp].filter(Boolean) as string[];
  const newMeta: RoadmapMeta = { share: meta?.shareSetByTeacher ? meta.share : d.share, shareSetByTeacher: !!meta?.shareSetByTeacher, done: crit.map((c, i) => (doneText.has(c) ? i : -1)).filter((i) => i >= 0) };
  await db.roadmap.update({ where: { id: rid }, data: { ...extra, meta: json(newMeta), stages: json(stages), criteria: json(crit), summary: d.teacher_summary || null, aiDraft: json(aiDraft), builtAt: new Date(), approvedAt: null } });
  return d;
}

/** «Создать черновик»: маршрут из участков и точек по выводу, анкете и комплекту разбора. */
export async function buildRoadmap(studentId: string, f: RoadmapForm, brief: Brief = {}): Promise<R> {
  const { me } = await own(studentId);
  const { t } = await getT();
  const r0 = await roadmapOf(studentId, f);
  const b = cleanBrief(brief);
  const { input, weekly, p, selfMin, mastered } = await context(studentId, me.id, f, b);
  const ins = r0.insight as InsightSaved | null;
  if (ins) input.insight = { summary: ins.summary, blockers: ins.blockers, strengths: ins.strengths, gaps: ins.gaps, skills: ins.skills, dynamics: ins.dynamics, confirmed_by_teacher: !!ins.confirmed, teacher_additions: ins.extra ?? "" };
  try {
    const run = await runJson(llmFor("route", await aiCtx(me)), modelsFor("route"), prompt("route"), input, (j) => cleanRoadmapDraft(j, selfMin), { tag: "route", maxTokens: 10000, timeoutMs: 280000 });
    fillSyllabus(run.data, mastered);
    const courseIds = (await db.course.findMany({ where: { teacherId: me.id, id: { in: f.courseIds ?? [] } }, select: { id: true } })).map((c) => c.id);
    const lead = f.leadCourseId && courseIds.includes(f.leadCourseId) ? f.leadCourseId : null;
    const units = lead ? await db.unit.findMany({ where: { courseId: lead }, orderBy: { order: "asc" }, select: { title: true, outcomes: true } }) : [];
    await saveDraft(r0.id, run, weekly, p.gl, (r0.stages as Stage[]) ?? [], {
      type: p.type, goal: p.goal, fromLevel: p.from, deadline: f.deadline ? new Date(`${f.deadline}-01T00:00:00Z`) : null, showDate: !!f.deadline && !!f.showDate, pace: p.pace,
      mood: ["plan", "more", "slack"].includes(f.mood) ? f.mood : "plan", note: str(f.note, 2000) || null, courseIds, leadCourseId: lead, units: json(units),
      brief: json(b), versions: json(r0.builtAt ? pushVersion(r0.versions, r0, "before rebuild") : r0.versions ?? []),
      chat: json(r0.builtAt ? [...((r0.chat as ChatMsg[]) ?? []), { role: "ai", text: t("rm2.rebuilt"), at: new Date().toISOString() }] : []),
    });
    await db.checkpoint.updateMany({ where: { studentId, roadmapId: null, kind: { not: checkpointKind } }, data: { roadmapId: r0.id } });
    refresh(studentId);
    return { ok: true, id: r0.id };
  } catch (e) {
    console.error("[ai:route]", e);
    return { ok: false, error: e instanceof RoadmapStageOrderError ? t("rm2.stageOrderError") : t(`ai.err.${aiCode(e)}`) };
  }
}

/** Диалог под черновиком: учитель просит изменить — ИИ обновляет маршрут и пишет, что изменил. Прежняя версия сохраняется. */
/** Диалог с ИИ по готовому маршруту. Вложения (скрин, фото разворота учебника, PDF) приходят текстом после распознавания. */
export async function refineRoadmap(roadmapId: string, text: string, files: { name: string; text: string }[] = []): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  const { me } = await own(r.studentId);
  const { t } = await getT();
  const att = (Array.isArray(files) ? files : []).slice(0, 4).map((x) => ({ name: str(x?.name, 120) || "file", text: str(x?.text, 15000) })).filter((x) => x.text);
  const msg = str(text, 3000) || (att.length ? t("rm2.useFiles") : "");
  if (!msg) return { ok: false, error: t("rm2.emptyMsg") };
  const f: RoadmapForm = { type: r.type, goal: r.goal, fromLevel: r.fromLevel ?? "", courseIds: r.courseIds, leadCourseId: r.leadCourseId, deadline: r.deadline ? r.deadline.toISOString().slice(0, 7) : null, showDate: r.showDate, pace: r.pace ?? "2:20", mood: r.mood ?? "plan", note: r.note ?? "" };
  const { input, weekly, p, selfMin } = await context(r.studentId, me.id, f, (r.brief ?? {}) as Brief);
  const ins = r.insight as InsightSaved | null;
  if (ins) input.insight = { summary: ins.summary, blockers: ins.blockers, gaps: ins.gaps, teacher_additions: ins.extra ?? "" };
  const chat = (r.chat as ChatMsg[]) ?? [];
  const previous = (r.stages as Stage[]) ?? [];
  input.current_route = compactStages(previous);
  input.dialog = chat.slice(-8).map((m) => ({ role: m.role, text: m.text.slice(0, 800) }));
  input.teacher_request = msg;
  if (att.length) input.attachments = att;
  const names = att.length ? { files: att.map((x) => x.name) } : {};
  const now = new Date().toISOString();
  try {
    const run = await runJson(llmFor("route", await aiCtx(me)), modelsFor("route"), prompt("route"), input, (j) => cleanRoadmapDraft(j, selfMin, previous), { tag: "route-refine", maxTokens: 10000, timeoutMs: 280000 });
    const d = await saveDraft(r.id, run, weekly, p.gl, previous, {
      versions: json(pushVersion(r.versions, r, msg.slice(0, 120))),
      chat: json([...chat, { role: "teacher", text: msg, at: now, ...names }, { role: "ai", text: run.data.changes || t("rm2.updated"), at: new Date().toISOString() }].slice(-60)),
    });
    refresh(r.studentId);
    return { ok: true, note: d.changes };
  } catch (e) {
    console.error("[ai:route-refine]", e);
    if (e instanceof RoadmapStageOrderError) return { ok: false, error: t("rm2.stageOrderError") };
    await db.roadmap.update({ where: { id: r.id }, data: { chat: json([...chat, { role: "teacher", text: msg, at: now, ...names }].slice(-60)) } });
    return { ok: false, error: t(`ai.err.${aiCode(e)}`) };
  }
}

/** Вернуть прежнюю версию черновика (текущая сама уходит в версии). */
export async function restoreVersion(roadmapId: string, i: number): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  await own(r.studentId);
  const vs = (r.versions as { at: string; note: string; stages: unknown; aiDraft: unknown }[]) ?? [];
  const v = vs[i];
  if (!v) return { ok: false, error: "version" };
  const rest = vs.filter((_, k) => k !== i);
  await db.roadmap.update({ where: { id: r.id }, data: { stages: json(v.stages), aiDraft: json(v.aiDraft), approvedAt: null, versions: json(pushVersion(rest, r, "before restore")) } });
  refresh(r.studentId);
  return { ok: true };
}

function findPoint(stages: Stage[], pointId: string) {
  for (const s of stages) { const p = (s.points ?? []).find((x) => x.id === pointId); if (p) return p; }
  return null;
}

/** Подсказки к точке: что подсадить вокруг главной грамматики (видит только учитель). */
export async function suggestPoint(roadmapId: string, pointId: string): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  const { me } = await own(r.studentId);
  const { t } = await getT();
  const stages = (r.stages as Stage[]) ?? [];
  const p = findPoint(stages, pointId);
  if (!p) return { ok: false, error: "point" };
  const b = (r.brief ?? {}) as Brief;
  const input = {
    point: { title: p.title, level: p.level, why: p.why, focus: p.focus, syllabus_topics: (p.topics ?? []).map((id) => sylTopic(id)?.en).filter(Boolean) },
    student: { level: r.fromLevel, goal: r.goal, interests: b.interests ?? "", background: b.background ?? "", goal_details: b.goal ?? "" },
    materials: b.materials ?? "", already_approved: p.ok ?? {},
  };
  try {
    const run = await runJson(llmFor("route", await aiCtx(me)), modelsFor("route"), prompt("route-point"), input, cleanRecs, { tag: "route-point", maxTokens: 2500 });
    p.recs = run.data;
    await db.roadmap.update({ where: { id: r.id }, data: { stages: json(stages) } });
    refresh(r.studentId);
    return { ok: true };
  } catch (e) { console.error("[ai:route-point]", e); return { ok: false, error: t(`ai.err.${aiCode(e)}`) }; }
}

/** Учитель утверждает / дописывает содержимое точки — это видно ученику. Можно поправить название и часы. */
export async function savePoint(roadmapId: string, pointId: string, patch: { ok?: PointOk; title?: string; hours?: number }): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  await own(r.studentId);
  const stages = (r.stages as Stage[]) ?? [];
  const p = findPoint(stages, pointId);
  if (!p) return { ok: false, error: "point" };
  if (patch.ok) {
    const ok: PointOk = {};
    const o = ok as Record<string, unknown>;
    for (const k of REC_LISTS) { const v = (patch.ok[k] ?? []).map((x) => str(x, 160)).filter(Boolean).slice(0, 30); if (v.length) o[k] = v; }
    for (const k of REC_TEXTS) { const v = str(patch.ok[k], 800); if (v) o[k] = v; }
    if (str(patch.ok.note, 2000)) ok.note = str(patch.ok.note, 2000);
    if (str(patch.ok.theme, 120)) ok.theme = str(patch.ok.theme, 120);
    const mats = (patch.ok.materials ?? []).map((m) => ({ title: str(m.title, 200), url: safeUrl(m.url) })).filter((m) => m.title || m.url).slice(0, 10);
    if (mats.length) ok.materials = mats;
    p.ok = ok;
  }
  if (patch.title !== undefined && str(patch.title, 160)) p.title = str(patch.title, 160);
  if (patch.hours !== undefined && patch.hours >= 1 && patch.hours <= 60) p.hours = Math.round(patch.hours);
  // часы участка = сумма точек
  for (const s of stages) if (s.points?.length) { s.hours = s.points.reduce((a, x) => a + x.hours, 0); s.grammar = s.points.map((x) => x.title); }
  await db.roadmap.update({ where: { id: r.id }, data: { stages: json(stages) } });
  refresh(r.studentId);
  return { ok: true };
}

const safeUrl = (u: unknown) => { const x = str(u, 1000); return /^https?:\/\//i.test(x) ? x : ""; };

/** Публичный ли адрес: внутренние сети, localhost и служебные диапазоны — нельзя. */
function publicIp(ip: string) {
  if (ip.includes(":")) return !/^(::1?|fe80:|fc|fd|::ffff:(10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i.test(ip);
  const [a, b] = ip.split(".").map(Number);
  return !(a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224);
}

/** Текст страницы по ссылке учителя: только http(s) на публичные адреса (проверка после DNS, и на каждом редиректе), до 2 МБ, 12 с. */
async function fetchArticle(url: string) {
  const { lookup } = await import("node:dns/promises");
  let u = new URL(url), r: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    if (!/^https?:$/.test(u.protocol)) throw new Error("url");
    const addrs = await lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((x) => !publicIp(x.address))) throw new Error("url");
    r = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(12000), headers: { "User-Agent": "Mozilla/5.0 (compatible; VibeOn reader)", Accept: "text/html,text/plain" } });
    const loc = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
    if (!loc) break;
    u = new URL(loc, u);
  }
  if (!r || !r.ok) throw new Error(`http ${r?.status}`);
  const html = (await r.text()).slice(0, 2_000_000);
  const title = html.match(/<title[^>]*>([^<]{1,200})<\/title>/i)?.[1]?.trim() ?? "";
  const body = (html.match(/<article[\s\S]*?<\/article>/i)?.[0] ?? html)
    .replace(/<(script|style|nav|header|footer|aside|form|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|h\d|li|div|br)>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'").replace(/&[a-z]+;/g, " ")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
  return { title, text: body };
}

/** «Моя статья»: учитель даёт файл (текст извлекается на клиенте), текст или ссылку — ИИ выбирает из неё лексику, фразовые глаголы, идиомы, примеры грамматики, вопросы и задания. */
export async function analyzeArticle(roadmapId: string, pointId: string, a: { title?: string; url?: string; text?: string }): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  const { me } = await own(r.studentId);
  const { t } = await getT();
  const stages = (r.stages as Stage[]) ?? [];
  const p = findPoint(stages, pointId);
  if (!p) return { ok: false, error: "point" };
  let text = str(a.text, 60000), title = str(a.title, 200);
  const url = safeUrl(a.url);
  if (!text && url) {
    try { const f = await fetchArticle(url); text = f.text.slice(0, 60000); title = title || f.title; }
    catch (e) { console.error("[route-article] fetch", (e as Error).message); return { ok: false, error: t("rm3.urlFail") }; }
  }
  if (text.split(/\s+/).length < 60) return { ok: false, error: t("rm3.tooShort") };
  const b = (r.brief ?? {}) as Brief;
  try {
    const run = await runJson(llmFor("route", await aiCtx(me)), modelsFor("route"), prompt("route-article"),
      { point: { title: p.title, level: p.level }, student: { level: r.fromLevel, goal: r.goal, interests: b.interests ?? "" }, article: { title, text: text.slice(0, 24000) } },
      cleanArticle, { tag: "route-article", maxTokens: 3000 });
    const art = { id: `a${Date.now().toString(36)}`, title: title || url || t("rm3.myArticle"), url, excerpt: text.slice(0, 400), at: new Date().toISOString(), recs: run.data };
    p.articles = [art, ...(p.articles ?? [])].slice(0, 6);
    await db.roadmap.update({ where: { id: r.id }, data: { stages: json(stages) } });
    refresh(r.studentId);
    return { ok: true, id: art.id };
  } catch (e) { console.error("[ai:route-article]", e); return { ok: false, error: t(`ai.err.${aiCode(e)}`) }; }
}

export async function removeArticle(roadmapId: string, pointId: string, articleId: string): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  await own(r.studentId);
  const stages = (r.stages as Stage[]) ?? [];
  const p = findPoint(stages, pointId);
  if (!p) return { ok: false, error: "point" };
  p.articles = (p.articles ?? []).filter((x) => x.id !== articleId);
  await db.roadmap.update({ where: { id: r.id }, data: { stages: json(stages) } });
  refresh(r.studentId);
  return { ok: true };
}

/** Галочки «что увидит ученик» и отметки выполненных критериев цели. */
export async function saveMeta(roadmapId: string, patch: { share?: Share; done?: number[] }): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  await own(r.studentId);
  const cur = (r.meta ?? { share: SHARE_DEFAULT, done: [] }) as RoadmapMeta;
  const n = ((r.criteria as unknown[]) ?? []).length;
  const next: RoadmapMeta = {
    share: patch.share ? { gaps: !!patch.share.gaps, self: !!patch.share.self, criteria: !!patch.share.criteria, message: !!patch.share.message } : cur.share ?? SHARE_DEFAULT,
    shareSetByTeacher: cur.shareSetByTeacher || !!patch.share,
    done: patch.done ? [...new Set(patch.done.filter((i) => Number.isInteger(i) && i >= 0 && i < n))] : cur.done ?? [],
  };
  await db.roadmap.update({ where: { id: r.id }, data: { meta: json(next) } });
  refresh(r.studentId);
  return { ok: true };
}

/** Учитель правит и утверждает контрольный срез участка. */
export async function saveCheckpoint(roadmapId: string, i: number, cp: { what: string[]; format: string; pass_rule: string; if_not_passed: string; approved: boolean }): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  await own(r.studentId);
  const stages = (r.stages as Stage[]) ?? [];
  if (!stages[i]) return { ok: false, error: "stage" };
  const old = stages[i].checkpoint ?? { tests: [], pass_rule: "" };
  stages[i].checkpoint = { ...old, what: cp.what.map((x) => str(x, 200)).filter(Boolean).slice(0, 12), format: str(cp.format, 400), pass_rule: str(cp.pass_rule, 600), if_not_passed: str(cp.if_not_passed, 400), approved: !!cp.approved };
  await db.roadmap.update({ where: { id: r.id }, data: { stages: json(stages) } });
  refresh(r.studentId);
  return { ok: true };
}

const scaleSelf = (plan: SelfStudy | null | undefined, minPerWeek: number): SelfStudy | null => {
  if (!plan || !plan.items.length) return plan ?? null;
  const had = plan.items.reduce((a, x) => a + x.minutes * x.times_per_week, 0) || minPerWeek, k = minPerWeek / had;
  const items = plan.items.map((x) => ({ ...x, minutes: Math.max(5, Math.round((x.minutes * k) / 5) * 5) }));
  return { ...plan, items, minutes_per_week: items.reduce((a, x) => a + x.minutes * x.times_per_week, 0) };
};

/** Учитель выбирает темп (уроков в неделю : минут в день самостоятельно) — рекомендации пересчитываются под эти минуты. */
export async function savePace(roadmapId: string, pace: string): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  await own(r.studentId);
  if (!/^[1-7]:\d{1,3}$/.test(pace)) return { ok: false, error: "pace" };
  const ai = (r.aiDraft ?? {}) as { self_study?: SelfStudy | null };
  await db.roadmap.update({ where: { id: r.id }, data: { pace, aiDraft: json({ ...ai, self_study: scaleSelf(ai.self_study, parsePace(pace).min * 7) }) } });
  refresh(r.studentId);
  return { ok: true };
}

/** Учитель правит рекомендации по самостоятельной работе (добавить, убрать, изменить). */
export async function saveSelf(roadmapId: string, items: SelfStudy["items"], tips: string[]): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  await own(r.studentId);
  const plan = cleanSelf({ items, tips }, 0);
  const ai = (r.aiDraft ?? {}) as Record<string, unknown>;
  await db.roadmap.update({ where: { id: r.id }, data: { aiDraft: json({ ...ai, self_study: plan }) } });
  refresh(r.studentId);
  return { ok: true };
}

/** Правка любого блока предпостроенного маршрута: главное, пробелы, риски, сообщение ученику, критерии цели. */
export async function saveDraftFields(roadmapId: string, f: { summary?: string; gaps?: string[]; risks?: string[]; message?: string; criteria?: string[] }): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  await own(r.studentId);
  const ai = (r.aiDraft ?? {}) as Record<string, unknown> & { start?: Record<string, unknown> };
  const L = (x: string[]) => x.map((y) => str(y, 400)).filter(Boolean).slice(0, 20);
  const next = { ...ai,
    ...(f.gaps ? { start: { ...(ai.start ?? {}), gaps: L(f.gaps) } } : {}),
    ...(f.risks ? { risks: L(f.risks) } : {}),
    ...(f.message !== undefined ? { student_message: str(f.message, 1500) } : {}) };
  await db.roadmap.update({ where: { id: r.id }, data: {
    aiDraft: json(next),
    ...(f.summary !== undefined ? { summary: str(f.summary, 3000) || null } : {}),
    ...(f.criteria ? { criteria: json(L(f.criteria)), meta: json({ ...((r.meta ?? {}) as object), done: [] }) } : {}),
  } });
  refresh(r.studentId);
  return { ok: true };
}

/** Отметки внутри участка: точка (тема) освоена — авто по прогрессу или вручную; «сможет после участка» — вручную. */
export async function markStage(roadmapId: string, i: number, m: { pointId?: string; done?: boolean | null; can?: number[] }): Promise<R> {
  const r = await db.roadmap.findUnique({ where: { id: roadmapId } });
  if (!r) return { ok: false, error: "not found" };
  await own(r.studentId);
  const stages = (r.stages as Stage[]) ?? [];
  const st = stages[i];
  if (!st) return { ok: false, error: "stage" };
  if (m.pointId) { const p = (st.points ?? []).find((x) => x.id === m.pointId); if (p) { if (m.done === null || m.done === undefined) delete p.done; else p.done = m.done; } }
  if (m.can) st.canDone = [...new Set(m.can.filter((k) => Number.isInteger(k) && k >= 0 && k < (st.skills ?? []).length))];
  await db.roadmap.update({ where: { id: r.id }, data: { stages: json(stages) } });
  refresh(r.studentId);
  return { ok: true };
}

export type { Point };
