import "server-only";
// «Комплект разбора» для маршрута: всё, что известно после placement test, в одном систематизированном виде,
// плюс статистика аккаунта (уроки, домашки, время на платформе, срезы). Его читает учитель (блок «Результаты теста»)
// и ИИ — первым шагом, до анкеты. Имён и контактов внутри нет.
import { db } from "../db";
import { trackOf } from "../placement/bank";
import { rubricOf } from "../placement/rubric";
import type { PState, Section } from "../placement/engine";
import { draftTexts, R_TEXT, type RSaved } from "../placement/report";
import { reportData } from "../placement/report-data";
import { stateOf } from "../placement/run";

type Err = { q: string; given: string; right: string; explain: string };
export type TestPack = {
  max?: number;
  attemptId: string; date: string; level: string | null; status: string;
  skills: { key: string; name: string; step: string | null; pct: number | null; date?: string }[];
  grammarTopics: { id?: string; name: string; level: string; c: number; n: number; verdict: "own" | "part" | "gap" | null; additional?: { c: number; n: number } }[];
  grammarErrors: { topic: string; level: string; items: Err[] }[];
  vocabErrors: { topic: string; level: string; items: Err[] }[];
  families: { name: string; c: number; n: number }[];
  reading: { level: string; c: number; n: number }[]; listening: { level: string; c: number; n: number }[];
  writing: { level: string; max: number; marks: { name: string; v: number | null; note: string }[]; note: string; text: string } | null;
  speaking: { level: string; max: number; marks: { name: string; v: number | null; note: string }[]; note: string } | null;
  report: { strong: string; work: string; plan: string; comment: string; level: string; sent: boolean };
};

const avgPct = (xs: (number | null)[], max = 3) => { const v = xs.filter((x): x is number => typeof x === "number"); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length / max) * 100) : null; };

/** Письмо и говорение в процентах — средний балл учителя по критериям (0–5 или прежние 0–3). Для полосок навыков. */
export function wsPercent(review: unknown) {
  const rv = (review ?? {}) as { writing?: Record<string, number>; speaking?: Record<string, number>; lesson?: { marks: Record<string, number> } | null };
  const set = rubricOf(rv as never);
  const w = avgPct(set.writing.map((c) => rv.writing?.[c.id] ?? null), set.max);
  const sm = set.speaking.every((c) => typeof rv.lesson?.marks[c.id] === "number") ? rv.lesson!.marks : rv.speaking ?? rv.lesson?.marks;
  const s = avgPct(set.speaking.map((c) => sm?.[c.id] ?? null), set.max);
  return { ...(w !== null ? { writing: w } : {}), ...(s !== null ? { speaking: s } : {}) };
}

const SKILLS = [
  ["grammar", "core", "Грамматика"], ["vocabulary", "vocab", "Лексика"], ["reading", "reading", "Чтение"],
  ["listening", "listening", "Аудирование"], ["writing", "writing", "Письмо"], ["speaking", "speaking", "Говорение"],
] as const;

function hasCompletedEvidence(st: PState, kind: Section) {
  if (st.sdates && !st.sdates[kind]) return false;
  switch (kind) {
    case "core":
    case "vocab":
      return st.core.some(({ id }) => st.items[id]?.skill === (kind === "core" ? "grammar" : "vocabulary") && st.answers[id]);
    case "reading":
    case "listening":
      return (kind === "reading" ? st.rdone : st.ldone).length > 0;
    case "writing":
      return !!st.writing?.text.trim();
    case "speaking":
      return Object.values(st.speaking?.rec ?? {}).some(Boolean);
  }
}

/** Берём последний подтверждённый источник для каждого навыка независимо. */
export async function testPack(studentId: string, teacherId: string): Promise<TestPack | null> {
  const attempts = await db.placementAttempt.findMany({
    where: { studentId, teacherId, status: "reviewed" },
    orderBy: [{ reviewedAt: { sort: "desc", nulls: "last" } }, { submittedAt: { sort: "desc", nulls: "last" } }, { id: "desc" }],
    include: { student: true },
  });
  const latest = attempts[0];
  if (!latest) return null;
  const track = trackOf(stateOf(latest.state).track);
  const comparable = attempts.map((attempt) => ({ attempt, state: stateOf(attempt.state) }))
    .filter(({ state }) => trackOf(state.track) === track);
  const sources = SKILLS.map(([, kind]) => {
    // Для нового формата дата раздела важнее даты перепроверки всей попытки.
    return comparable.filter(({ state }) => hasCompletedEvidence(state, kind))
      .sort((a, b) => (b.state.sdates?.[kind] ?? b.attempt.submittedAt?.getTime() ?? b.attempt.createdAt.getTime()) -
        (a.state.sdates?.[kind] ?? a.attempt.submittedAt?.getTime() ?? a.attempt.createdAt.getTime()))[0];
  });
  const unique = new Map([latest, ...sources.flatMap((source) => source ? [source.attempt] : [])].map((attempt) => [attempt.id, attempt]));
  const packs = new Map(await Promise.all([...unique.values()].map(async (attempt) =>
    [attempt.id, await readTestPack(attempt, stateOf(attempt.state))] as const)));
  const base = packs.get(latest.id)!;
  const [grammar, vocabulary, reading, listening, writing, speaking] = sources.map((source) => source && packs.get(source.attempt.id));
  return {
    ...base,
    skills: base.skills.map((skill, i) => {
      const source = sources[i];
      const recorded = source && packs.get(source.attempt.id)?.skills[i];
      return recorded ? { ...recorded, date: recorded.date ?? packs.get(source.attempt.id)?.date } : { ...skill, step: null, pct: null, date: undefined };
    }),
    grammarTopics: grammar?.grammarTopics ?? [], grammarErrors: grammar?.grammarErrors ?? [], families: grammar?.families ?? [],
    vocabErrors: vocabulary?.vocabErrors ?? [], reading: reading?.reading ?? [], listening: listening?.listening ?? [],
    writing: writing?.writing ?? null, speaking: speaking?.speaking ?? null,
  };
}

async function readTestPack(a: Parameters<typeof reportData>[0] & { checkpointId: string | null }, st: PState): Promise<TestPack> {
  const r = await reportData(a, st, "student");
  const cp = a.checkpointId ? await db.checkpoint.findUnique({ where: { id: a.checkpointId }, select: { results: true } }) : null;
  const pct: Record<string, number> = { ...(((cp?.results ?? {}) as { skills?: Record<string, number> }).skills ?? {}), ...wsPercent(a.review) };
  const S = r.input.skills;
  const skills = SKILLS.map(([key, rk, name]) => {
    const at = st.sdates?.[rk];
    return { key, name, step: S[rk] ?? null, pct: pct[key] ?? null,
      date: at && Number.isFinite(new Date(at).getTime()) ? new Date(at).toISOString().slice(0, 10) : undefined };
  });
  // ошибки по темам: сначала темы, где ошибок больше
  const group = (vocab: boolean) => {
    const m = new Map<string, { topic: string; level: string; items: Err[] }>();
    for (const x of r.d.core) {
      if (!st.answers[x.id] || x.ok || x.vocab !== vocab) continue;
      const key = `${x.level}:${x.topic}`;
      const g = m.get(key) ?? { topic: x.topic, level: x.level, items: [] };
      g.items.push({ q: x.q, given: x.dk ? "«Не знаю»" : x.given, right: x.right, explain: x.explain ?? "" });
      m.set(key, g);
    }
    return [...m.values()].sort((p, q) => q.items.length - p.items.length);
  };
  // Используем тот же пересчитанный результат, что и разбор ответов.
  const detail = r.input.grammarDetail;
  const topics = new Map<string, TestPack["grammarTopics"][number]>();
  for (const topic of [...(detail?.topics ?? []), ...(detail?.base ?? [])]) topics.set(topic.id, topic);
  for (const { level, checked, unchecked } of detail?.samples ?? []) {
    for (const topic of checked) if (!topics.has(topic.id)) topics.set(topic.id, { ...topic, level, verdict: null });
    for (const { name } of unchecked ?? []) if (![...topics.values()].some((t) => t.name === name && t.level === level)) {
      topics.set(`${level}:${name}`, { name, level, c: 0, n: 0, verdict: null });
    }
  }
  for (const row of r.d.core) {
    const item = st.items[row.id];
    if (row.ph !== "z" || !st.answers[row.id] || item?.skill !== "grammar") continue;
    const topic = topics.get(item.topic_id) ?? { id: item.topic_id, name: row.topic, level: row.level, c: 0, n: 0, verdict: null };
    const additional = topic.additional ?? { c: 0, n: 0 };
    additional.n++;
    additional.c += Number(row.ok);
    topics.set(item.topic_id, { ...topic, additional });
  }
  const grammarTopics = [...topics.values()];
  const text = (kind: "reading" | "listening") => r.d[kind === "reading" ? "reading" : "listening"].map((x) => ({ level: x.level, c: x.questions.filter((q) => q.ok).length, n: x.questions.length }));
  // отчёт: тексты учителя (с правками) поверх черновика системы — вариант «для ученика», русский
  const saved = (r.saved ?? {}) as RSaved;
  const cfg = saved.student;
  const draft = draftTexts(r.input, "student", "ru");
  const tx = Object.fromEntries(R_TEXT.map((b) => [b, (cfg?.texts?.[`ru:${b}`] ?? cfg?.texts?.[`${cfg?.lang ?? "ru"}:${b}`] ?? draft[b] ?? "").trim()]));
  return {
    attemptId: a.id, date: r.date.slice(0, 10), level: a.level ?? r.input.level, status: a.status, skills, grammarTopics,
    grammarErrors: group(false), vocabErrors: group(true),
    families: r.input.families.map((f) => ({ name: f.name, c: f.c, n: f.n })),
    reading: text("reading"), listening: text("listening"),
    max: r.max,
    writing: r.writing ? { level: r.writing.level, max: r.max, marks: r.writing.marks.map((x) => ({ name: x.name, v: x.v, note: x.note })), note: r.writing.note, text: (r.writing.text ?? "").slice(0, 2500) } : null,
    speaking: r.speaking ? { level: r.speaking.level, max: r.max, marks: r.speaking.marks.map((x) => ({ name: x.name, v: x.v, note: x.note })), note: r.speaking.note } : null,
    report: { strong: tx.strong ?? "", work: tx.work ?? "", plan: tx.plan ?? "", comment: (tx.comment || r.input.comment || "").trim(), level: tx.level ?? "", sent: !!saved.sent },
  };
}

export type AccountStats = {
  lessons: { total: number; last4w: number; hours4w: number };
  homework: { assigned8w: number; done8w: number };
  minutesPerWeek: number[]; // последние 4 недели, от старой к новой; самостоятельно (без уроков)
  tests: { date: string; kind: string; level: string | null; skills: Record<string, number> }[];
};

/** Динамика по аккаунту: пока данных мало, но со вторым-третьим срезом это главное для пересборки маршрута. */
export async function accountStats(studentId: string): Promise<AccountStats> {
  const s = await db.student.findUniqueOrThrow({ where: { id: studentId }, select: { userId: true } });
  const now = Date.now(), w4 = new Date(now - 28 * 864e5), w8 = new Date(now - 56 * 864e5);
  const [total, recent, hws, days, cps] = await Promise.all([
    db.lessonInstance.count({ where: { studentId, status: "DONE", isTrial: false } }),
    db.lessonInstance.findMany({ where: { studentId, status: "DONE", isTrial: false, startsAt: { gte: w4 } }, select: { durationMin: true } }),
    db.homework.findMany({ where: { lessonInstance: { studentId, startsAt: { gte: w8 } } }, select: { status: true } }),
    s.userId ? db.activityDay.findMany({ where: { userId: s.userId, day: { gte: w4.toISOString().slice(0, 10) } }, select: { day: true, minutes: true, lessonMinutes: true } }) : Promise.resolve([]),
    db.checkpoint.findMany({ where: { studentId, status: "done" }, orderBy: { takenAt: "asc" }, select: { takenAt: true, kind: true, level: true, results: true } }),
  ]);
  const weeks = [0, 0, 0, 0];
  for (const d of days) { const i = 3 - Math.floor((now - new Date(`${d.day}T12:00:00Z`).getTime()) / (7 * 864e5)); if (i >= 0 && i < 4) weeks[i] += Math.max(0, d.minutes - d.lessonMinutes); }
  return {
    lessons: { total, last4w: recent.length, hours4w: Math.round((recent.reduce((a, l) => a + l.durationMin, 0) / 60) * 10) / 10 },
    homework: { assigned8w: hws.length, done8w: hws.filter((h) => h.status === "SUBMITTED" || h.status === "REVIEWED").length },
    minutesPerWeek: weeks,
    tests: cps.map((c) => ({ date: c.takenAt?.toISOString().slice(0, 10) ?? "", kind: c.kind, level: c.level, skills: ((c.results ?? {}) as { skills?: Record<string, number> }).skills ?? {} })),
  };
}
