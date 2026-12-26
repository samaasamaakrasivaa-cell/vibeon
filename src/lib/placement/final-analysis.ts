import "server-only";
import { createHash } from "node:crypto";

import { PL_LEVELS, STEPS, finalHint, type PLevel, type PState, type Summary, type V6Topic } from "./engine";
import { manualCreditForFinalApproval } from "./manual-credit";
import { RUB_V1, RUB_V2, assessedSkill } from "./rubric";
import { readWsAssessment, wsAssessmentSource } from "./ws-assessment";

export type FinalEvidence = { id: string; skill: string; label: string; result: string };
export type FinalAnalysisInput = { lang: "ru" | "en"; evidence: FinalEvidence[] };
export type FinalAnalysis = {
  level: string;
  rationale: string;
  points: { kind: "strength" | "growth"; evidence: string; observation: string; practice: string }[];
};

export function finalEvidence(summary: Summary, state: PState, review: Record<string, unknown>): FinalEvidence[] {
  const result: FinalEvidence[] = [];
  const add = (skill: string, label: string, value: string) =>
    result.push({ id: String(result.length + 1), skill, label, result: value });
  for (const [level, row] of Object.entries(summary.core)) {
    if (row.grammar[1]) add("Grammar", level, row.grammar.join("/"));
    if (row.vocabulary[1]) add("Vocabulary", level, row.vocabulary.join("/"));
  }
  const topics = new Map<string, { skill: string; topic: string; level: string; right: number; n: number; typing: number[]; choice: number[]; controlled: number[] }>();
  for (const { id, ph } of state.core) {
    const item = state.items[id], answer = state.answers[id];
    if (!answer || (item?.skill !== "grammar" && item?.skill !== "vocabulary")) continue;
    const key = [item.skill, item.level, item.topic_id].join("/");
    const count = topics.get(key) ?? { skill: item.skill === "grammar" ? "Grammar" : "Vocabulary",
      topic: item.topic_ru || item.topic_en, level: item.level, right: 0, n: 0, typing: [0, 0], choice: [0, 0], controlled: [0, 0] };
    const format = item.type === "mcq" ? count.choice : count.typing;
    const correct = Number(answer.ok === true);
    count.right += correct;
    count.n++;
    format[0] += correct;
    format[1]++;
    if (ph === "c" || ph === "r") {
      count.controlled[0] += correct;
      count.controlled[1]++;
    }
    topics.set(key, count);
  }
  for (const skill of ["Grammar", "Vocabulary"]) {
    const rows = [...topics.values()].filter((topic) => topic.skill === skill);
    const gaps = rows.filter((topic) => topic.right < topic.n).sort((a, b) => (b.n - b.right) - (a.n - a.right));
    const strengths = rows.filter((topic) => topic.right === topic.n).sort((a, b) => b.n - a.n);
    for (const { topic, level, right, n, choice, typing, controlled } of [...gaps.slice(0, 8), ...strengths.slice(0, 4)]) {
      const detail = [`total ${right}/${n}`, choice[1] && `choice ${choice.join("/")}`, typing[1] && `produced/corrected ${typing.join("/")}`,
        controlled[1] && `later recheck ${controlled.join("/")}`].filter(Boolean).join("; ");
      add(skill, `${topic} · ${level}`, detail);
    }
  }
  for (const [skill, rows] of [["Reading", summary.reading], ["Listening", summary.listening]] as const) {
    for (const [level, row] of Object.entries(rows)) if (row[1]) add(skill, level, row.join("/"));
  }
  for (const { kind, id, marks, rubric } of state.wsPrev ?? []) {
    const task = state.items[id];
    const set = rubric === 1 ? RUB_V1 : RUB_V2;
    if (!task || task.type !== kind || !marks) continue;
    for (const criterion of set[kind]) {
      const value = marks[criterion.id];
      if (Number.isInteger(value)) add(kind === "writing" ? "Writing" : "Speaking", `Earlier task (saved marks) · ${task.level} · ${criterion.name_ru}`, `${value}/${set.max}`);
    }
  }
  for (const { kind, level } of state.xs ?? []) {
    if (PL_LEVELS.includes(level)) {
      const skill = { core: "Grammar", vocab: "Vocabulary", reading: "Reading", listening: "Listening", writing: "Writing", speaking: "Speaking" }[kind];
      if (skill) add(skill, `Additional assignment · ${level}`, "assignment recorded; use its result only when present in test evidence");
    }
  }
  for (const [skill, kind] of [["Writing", "writing"], ["Speaking", "speaking"]] as const) {
    const task = state.items?.[state[kind]?.id ?? ""];
    const source = wsAssessmentSource(state, kind, RUB_V2);
    const { confirmation } = readWsAssessment(review, source);
    if (!source.hasAnswer || !task || !confirmation) continue;
    for (const criterion of RUB_V2[kind]) {
      const value = confirmation.marks[criterion.id];
      if (Number.isInteger(value)) add(skill, `${task.level} · ${criterion.name_ru}`, `${value}/${RUB_V2.max}`);
    }
  }
  return result;
}

export function finalEvidenceId(ref: unknown, evidence: FinalEvidence[]): string {
  const ids = new Set(evidence.map(({ id }) => id));
  const source = ref && typeof ref === "object" && "id" in ref ? (ref as { id: unknown }).id : ref;
  const raw = typeof source === "number" && Number.isSafeInteger(source) ? String(source)
    : typeof source === "string" ? source.trim() : "";
  if (ids.has(raw)) return raw;
  const leading = raw.match(/^(?:id|#)?\s*(\d+)\b/i);
  if (leading && ids.has(leading[1])) return leading[1];
  const norm = raw.toLowerCase().replace(/\s+/g, " ");
  if (!norm) return "";
  const hits = evidence.filter((fact) => {
    const skill = fact.skill.toLowerCase();
    const label = fact.label.toLowerCase();
    const full = `${skill} · ${label}`;
    return norm === full || norm === `${skill}: ${label}` || norm === `${skill} - ${label}`
      || (norm === label && evidence.filter((item) => item.label.toLowerCase() === label).length === 1);
  });
  return hits.length === 1 ? hits[0].id : "";
}

function finalLevel(value: unknown) {
  if (typeof value !== "string") return undefined;
  const compact = value.trim().toUpperCase().replace(/\s+/g, "").replace("PLUS", "+").replace("ПЛЮС", "+");
  return STEPS.find((step) => step.toUpperCase() === compact);
}

function finalKind(value: unknown): FinalAnalysis["points"][number]["kind"] | "" {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "strength" || raw === "strengths" || raw === "strong" || raw.startsWith("сильн")) return "strength";
  if (raw === "growth" || raw === "improve" || raw === "improvement" || raw === "priority" || raw.startsWith("зон") || raw.startsWith("рост")) return "growth";
  return "";
}

const textOf = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export function parseFinalAnalysis(raw: unknown, input: FinalAnalysisInput): FinalAnalysis {
  const value = raw as { level?: unknown; rationale?: unknown; summary?: unknown; points?: unknown; items?: unknown } | null;
  const level = finalLevel(value?.level);
  const listed = Array.isArray(value?.points) ? value.points : Array.isArray(value?.items) ? value.items : null;
  if (!level || !listed) {
    throw new Error("Invalid Placement level analysis");
  }
  const points: FinalAnalysis["points"] = [];
  const used = new Set<string>();
  for (const point of listed) {
    if (!point || typeof point !== "object") continue;
    const row = point as Record<string, unknown>;
    const evidence = finalEvidenceId(row.evidence, input.evidence);
    const kind = finalKind(row.kind);
    const observation = textOf(row.observation ?? row.text);
    const practice = textOf(row.practice ?? row.exercise ?? row.action);
    if (!evidence || used.has(evidence) || !kind || !observation || (kind === "growth" && !practice)) continue;
    used.add(evidence);
    points.push({ kind, evidence, observation: observation.slice(0, 280),
      practice: kind === "growth" ? practice.slice(0, 300) : "" });
    if (points.length === 6) break;
  }
  if (points.length < Math.min(3, input.evidence.length)) throw new Error("Incomplete Placement analysis");
  const rationale = textOf(value?.rationale ?? value?.summary);
  if (!rationale) throw new Error("Missing Placement level rationale");
  return { level, rationale: rationale.slice(0, 650), points };
}

function repairTruncatedJson(slice: string) {
  let body = slice.replace(/,\s*"(?:[^"\\]|\\.)*$/, "");
  body = body.replace(/,\s*\{[^\]}]*$/, "");
  body = body.replace(/,\s*$/, "");
  const braces = (body.match(/\{/g)?.length ?? 0) - (body.match(/\}/g)?.length ?? 0);
  const brackets = (body.match(/\[/g)?.length ?? 0) - (body.match(/\]/g)?.length ?? 0);
  if (braces < 0 || brackets < 0 || braces + brackets > 8) throw new Error("AI: no JSON in answer");
  return body + "]".repeat(brackets) + "}".repeat(braces);
}

/** Read a model answer that may include a fence, a trailing comma, or a cut-off ending. */
export function parseFinalModelAnswer(text: string, input: FinalAnalysisInput): FinalAnalysis {
  const cleaned = text.replace(/^\uFEFF/, "").replace(/```(?:json)?/gi, "");
  const start = cleaned.search(/[[{]/);
  const end = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
  if (start < 0 || end < start) throw new Error("AI: no JSON in answer");
  const slice = cleaned.slice(start, end + 1).replace(/,\s*([}\]])/g, "$1");
  try {
    return parseFinalAnalysis(JSON.parse(slice), input);
  } catch (error) {
    if (error instanceof SyntaxError) return parseFinalAnalysis(JSON.parse(repairTruncatedJson(slice)), input);
    throw error;
  }
}

export function finalOutputSchema(input: FinalAnalysisInput) {
  const point = {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["strength", "growth"] },
      evidence: { type: "string", enum: input.evidence.map(({ id }) => id) },
      observation: { type: "string" },
      practice: { type: "string" },
    },
    required: ["kind", "evidence", "observation", "practice"],
  };
  return {
    type: "object",
    properties: {
      level: { type: "string", enum: [...STEPS] },
      rationale: { type: "string" },
      points: { type: "array", items: point },
    },
    required: ["level", "rationale", "points"],
  };
}

export type SkillId = "grammar" | "vocabulary" | "reading" | "listening" | "writing" | "speaking";
export type FinalCriterion = { name: string; mark: number; comment: string };
export type FinalBrief = {
  level: string;
  skills: { id: SkillId; level: string }[];
  grammar: { strong: string[]; review: string[] };
  vocabularyReview: string[];
  readingBands: string;
  listeningBands: string;
  writing: FinalCriterion[] | null;
  speaking: FinalCriterion[] | null;
};
export type FinalProse = {
  unevenness: string;
  grammarStrengths: string;
  grammarWeaknesses: string;
  grammarRecommendation: string;
  vocabulary: string;
  vocabularyRecommendation: string;
  reading: string;
  readingRecommendation: string;
  listening: string;
  listeningRecommendation: string;
  writingWorks: string;
  writingNext: string;
  speakingWorks: string;
  speakingNext: string;
  overall: string;
};
export type FinalSummary = { level: string; comment: string };
export type FinalSummaryInput = { lang: "ru" | "en"; brief: FinalBrief };

const SKILL_NAME: Record<"ru" | "en", Record<SkillId, string>> = {
  ru: { grammar: "Грамматика", vocabulary: "Лексика", reading: "Чтение", listening: "Аудирование", writing: "Письмо", speaking: "Говорение" },
  en: { grammar: "Grammar", vocabulary: "Vocabulary", reading: "Reading", listening: "Listening", writing: "Writing", speaking: "Speaking" },
};
const PROSE_KEYS = ["unevenness", "grammarStrengths", "grammarWeaknesses", "grammarRecommendation", "vocabulary", "vocabularyRecommendation", "reading", "readingRecommendation", "listening", "listeningRecommendation", "writingWorks", "writingNext", "speakingWorks", "speakingNext", "overall"] as const;
const stepLabel = (step: number | null | undefined) => (typeof step === "number" && step >= 0 && step < STEPS.length ? STEPS[step] : null);
const linesOf = (rows: Record<string, [number, number]> | undefined) => PL_LEVELS.filter((level) => rows?.[level]?.[1]).map((level) => `${level} ${rows![level][0]}/${rows![level][1]}`).join(", ");
const unique = (xs: string[]) => [...new Set(xs.filter(Boolean))];

function topicLines(state: PState, skill: "grammar" | "vocabulary", lang: "ru" | "en") {
  const map = new Map<string, { name: string; level: string; right: number; n: number }>();
  for (const { id } of state.core ?? []) {
    const item = state.items?.[id], answer = state.answers?.[id];
    if (!item || !("skill" in item) || item.skill !== skill || !answer) continue;
    const key = ("topic_id" in item ? item.topic_id : "") || item.topic_ru || item.id;
    const name = (lang === "en" ? item.topic_en || item.topic_ru : item.topic_ru || item.topic_en) || key;
    const row = map.get(key) ?? { name, level: item.level, right: 0, n: 0 };
    row.n += 1;
    if (answer.ok) row.right += 1;
    map.set(key, row);
  }
  const all = [...map.values()];
  const line = (topic: { name: string; level: string }) => `${topic.name} · ${topic.level}`;
  return {
    strong: unique(all.filter((topic) => topic.n > 0 && topic.right === topic.n).map(line)).slice(0, 8),
    weak: unique(all.filter((topic) => topic.right < topic.n).sort((a, b) => (b.n - b.right) - (a.n - a.right)).map(line)).slice(0, 20),
  };
}

function grammarLists(summary: Summary, state: PState, lang: "ru" | "en") {
  const v6 = summary.v6;
  if (v6 && (v6.topics.length || v6.base.length)) {
    const all = [...v6.topics, ...v6.base];
    const line = (topic: V6Topic) => `${(lang === "en" ? topic.nameEn : topic.name) || topic.name} · ${topic.level}`;
    const ranked = [...all].filter((topic) => topic.verdict === "gap" || topic.verdict === "part")
      .sort((a, b) => Number(b.verdict === "gap") - Number(a.verdict === "gap") || a.c / Math.max(1, a.n) - b.c / Math.max(1, b.n));
    return {
      strong: unique(all.filter((topic) => topic.verdict === "own").map(line)).slice(0, 8),
      review: unique(ranked.map(line)).slice(0, 20),
    };
  }
  const counted = topicLines(state, "grammar", lang);
  if (counted.strong.length || counted.weak.length) return { strong: counted.strong, review: counted.weak };
  const groups = summary.groups ?? [];
  return {
    strong: unique(groups.filter((group) => group.kind === "grammar" && group.n >= 2 && group.c / group.n >= 0.8).map((group) => `${group.name} · ${group.level}`)).slice(0, 8),
    review: unique(groups.filter((group) => group.kind === "grammar" && group.n > 0 && group.c / group.n < 0.8).map((group) => `${group.name} · ${group.level}`)).slice(0, 20),
  };
}

function criterionName(criterion: { name_ru: string; en?: string }, lang: "ru" | "en") {
  return lang === "en" && criterion.en ? criterion.en : criterion.name_ru;
}

function approvedCriteria(state: PState, review: Record<string, unknown>, kind: "writing" | "speaking", lang: "ru" | "en") {
  const task = state.items?.[state[kind]?.id ?? ""];
  if (!task || task.type !== kind || !PL_LEVELS.includes(task.level)) return null;
  const source = wsAssessmentSource(state, kind, RUB_V2);
  const { confirmation } = readWsAssessment(review, source);
  if (!source.hasAnswer || !confirmation) return null;
  const notes = (review[kind === "writing" ? "wc" : "sc"] ?? {}) as Record<string, string>;
  const criteria = RUB_V2[kind].flatMap((criterion) => {
    const mark = confirmation.marks[criterion.id];
    if (!Number.isInteger(mark)) return [];
    const comment = (confirmation.comments?.[criterion.id] || notes[criterion.id] || "").replace(/\s+/g, " ").trim().slice(0, 400);
    return [{ name: criterionName(criterion, lang), mark, comment }];
  });
  const step = assessedSkill(RUB_V2, kind, confirmation.marks, task.level, state.track === "teen", state.assessmentVersion === "v1.3");
  return { step, criteria };
}

/** Уровни навыков и списки тем уже посчитаны платформой. Модель их не выбирает. */
export function finalBrief(summary: Summary, state: PState, review: Record<string, unknown>, lang: "ru" | "en" = "ru"): FinalBrief {
  const parts = new Set(state.parts ?? ["core", "vocab", "reading", "listening", "writing", "speaking"]);
  const grammar = parts.has("core") && Object.values(summary.core ?? {}).some((row) => row?.grammar?.[1]) ? stepLabel(summary.coreStep) : null;
  const vocabulary = parts.has("vocab") ? stepLabel(summary.vstep) : null;
  const reading = parts.has("reading") ? stepLabel(summary.readStep) : null;
  const listening = parts.has("listening") ? stepLabel(summary.listenStep) : null;
  const writing = parts.has("writing") ? approvedCriteria(state, review, "writing", lang) : null;
  const speakingTask = parts.has("speaking") ? approvedCriteria(state, review, "speaking", lang) : null;
  const lesson = review.lesson as { level?: string; marks?: Record<string, number> } | null | undefined;
  const lessonStep = lesson && PL_LEVELS.includes(lesson.level as never) && lesson.marks
    ? assessedSkill(RUB_V2, "speaking", lesson.marks, lesson.level as PLevel, state.track === "teen", state.assessmentVersion === "v1.3") : null;
  const speakingStep = lessonStep ?? speakingTask?.step ?? null;
  const skills = ([
    ["grammar", grammar], ["vocabulary", vocabulary], ["reading", reading], ["listening", listening],
    ["writing", stepLabel(writing?.step)], ["speaking", stepLabel(speakingStep)],
  ] as const).flatMap(([id, level]) => level ? [{ id, level }] : []);
  const hint = finalHint(skills.map((skill) => STEPS.indexOf(skill.level as never)), state.assessmentVersion === "v1.3");
  const vocabularyReview = topicLines(state, "vocabulary", lang).weak;
  return {
    level: stepLabel(hint) ?? "",
    skills,
    grammar: grammarLists(summary, state, lang),
    vocabularyReview: unique(vocabularyReview.length ? vocabularyReview : summary.vweak ?? []).slice(0, 12),
    readingBands: linesOf(summary.reading),
    listeningBands: linesOf(summary.listening),
    writing: writing?.criteria.length ? writing.criteria : null,
    speaking: speakingTask?.criteria.length ? speakingTask.criteria : lessonStep !== null && lesson?.marks
      ? RUB_V2.speaking.flatMap((criterion) => Number.isInteger(lesson.marks?.[criterion.id]) ? [{ name: criterionName(criterion, lang), mark: lesson.marks![criterion.id], comment: "" }] : [])
      : null,
  };
}

export function briefForModel(brief: FinalBrief, lang: "ru" | "en") {
  const name = SKILL_NAME[lang];
  return {
    overall: brief.level,
    skills: brief.skills.map((skill) => ({ skill: name[skill.id], level: skill.level })),
    grammarStrong: brief.grammar.strong,
    grammarReview: brief.grammar.review,
    vocabularyReview: brief.vocabularyReview,
    readingPassedBands: brief.readingBands,
    listeningPassedBands: brief.listeningBands,
    writingCriteria: brief.writing?.map(({ name: criterion, mark, comment }) => ({ name: criterion, mark: `${mark}/${RUB_V2.max}`, comment })) ?? [],
    speakingCriteria: brief.speaking?.map(({ name: criterion, mark, comment }) => ({ name: criterion, mark: `${mark}/${RUB_V2.max}`, comment })) ?? [],
  };
}

function balanceLine(brief: FinalBrief, lang: "ru" | "en") {
  const at = (id: SkillId) => STEPS.indexOf((brief.skills.find((skill) => skill.id === id)?.level ?? "") as never);
  const passive = [at("reading"), at("listening")].filter((step) => step >= 0);
  const active = [at("writing"), at("speaking")].filter((step) => step >= 0);
  if (!passive.length || !active.length) return "";
  const passiveLevel = Math.min(...passive), activeLevel = Math.max(...active);
  if (lang === "en") {
    if (passiveLevel >= activeLevel + 1) return "Reading and listening are ahead of writing and speaking: the passive reserve needs to move into active use.";
    if (activeLevel >= passiveLevel + 1) return "Writing and speaking are ahead of reading and listening.";
    return "The skills sit close together.";
  }
  if (passiveLevel >= activeLevel + 1) return "Чтение и аудирование выше письма и говорения: пассивный запас есть, его нужно выводить в речь и письмо.";
  if (activeLevel >= passiveLevel + 1) return "Письмо и говорение выше чтения и аудирования.";
  return "Навыки близки по уровню.";
}

function bullets(title: string, items: string[]) {
  return items.length ? `${title}\n${items.map((item) => `• ${item}`).join("\n")}` : "";
}

/** Текст итога: таблица уровней и списки тем — из расчёта, формулировки — из ответа модели. */
export function composeFinalComment(brief: FinalBrief, prose: FinalProse, lang: "ru" | "en") {
  const ru = lang !== "en";
  const name = SKILL_NAME[ru ? "ru" : "en"];
  const levelOf = (id: SkillId) => brief.skills.find((skill) => skill.id === id)?.level;
  const head = (id: SkillId) => { const level = levelOf(id); return level ? `${name[id]} — ${level}` : name[id]; };
  const blocks: string[] = [];
  blocks.push([
    ru ? "Сводка" : "Summary",
    ru ? `Твой уровень — ${brief.level}.` : `Your level is ${brief.level}.`,
    brief.skills.map((skill) => `${name[skill.id]} — ${skill.level}`).join("\n"),
  ].filter(Boolean).join("\n"));
  const profile = [balanceLine(brief, ru ? "ru" : "en"), prose.unevenness].filter(Boolean).join("\n\n");
  if (profile) blocks.push(profile);
  if (levelOf("grammar") || brief.grammar.strong.length || brief.grammar.review.length) {
    blocks.push([
      head("grammar"),
      prose.grammarStrengths && (ru ? `Сильные стороны: ${prose.grammarStrengths}` : `Strengths: ${prose.grammarStrengths}`),
      bullets(ru ? "Устойчивые темы:" : "Stable topics:", brief.grammar.strong),
      prose.grammarWeaknesses && (ru ? `Слабые стороны: ${prose.grammarWeaknesses}` : `Weaknesses: ${prose.grammarWeaknesses}`),
      bullets(ru ? "Темы для повторения:" : "Topics to review:", brief.grammar.review),
      prose.grammarRecommendation && (ru ? `Рекомендация: ${prose.grammarRecommendation}` : `Recommendation: ${prose.grammarRecommendation}`),
    ].filter(Boolean).join("\n"));
  }
  const concise = (id: "vocabulary" | "reading" | "listening", body: string, recommendation: string, review: string[]) => {
    if (!levelOf(id) && !review.length && !body) return;
    blocks.push([
      head(id), body,
      bullets(ru ? "Повторить:" : "Review:", review),
      recommendation && (ru ? `Рекомендация: ${recommendation}` : `Recommendation: ${recommendation}`),
    ].filter(Boolean).join("\n"));
  };
  concise("vocabulary", prose.vocabulary, prose.vocabularyRecommendation, brief.vocabularyReview);
  concise("reading", prose.reading, prose.readingRecommendation, []);
  concise("listening", prose.listening, prose.listeningRecommendation, []);
  const productive = (id: "writing" | "speaking", criteria: FinalCriterion[] | null, works: string, next: string) => {
    if (!levelOf(id) && !criteria?.length) return;
    const lines = criteria?.map((criterion) => {
      const score = `${criterion.name} ${criterion.mark}/${RUB_V2.max}`;
      return criterion.comment ? `${score} — ${criterion.comment}` : score;
    }) ?? [];
    blocks.push([
      head(id),
      works && (ru ? `Что получается: ${works}` : `What is working: ${works}`),
      next && (ru ? `Над чем работать: ${next}` : `What to practise: ${next}`),
      lines.length ? (ru ? `Критерии:\n${lines.join("\n")}` : `Criteria:\n${lines.join("\n")}`) : "",
    ].filter(Boolean).join("\n"));
  };
  productive("writing", brief.writing, prose.writingWorks, prose.writingNext);
  productive("speaking", brief.speaking, prose.speakingWorks, prose.speakingNext);
  if (prose.overall) blocks.push((ru ? "Общая рекомендация\n" : "Overall recommendation\n") + prose.overall);
  return blocks.filter(Boolean).join("\n\n").slice(0, 8000);
}

export function parseFinalProse(raw: unknown, brief: FinalBrief): FinalProse {
  const value = (raw ?? {}) as Record<string, unknown>;
  const prose = Object.fromEntries(PROSE_KEYS.map((key) => {
    const text = value[key];
    return [key, typeof text === "string" ? text.trim().slice(0, 700) : ""];
  })) as FinalProse;
  const has = (id: SkillId) => brief.skills.some((skill) => skill.id === id);
  if (!prose.unevenness || !prose.overall) throw new Error("Incomplete Placement analysis");
  if (has("grammar") && brief.grammar.strong.length && !prose.grammarStrengths) throw new Error("Incomplete Placement analysis");
  if (has("grammar") && brief.grammar.review.length && (!prose.grammarWeaknesses || !prose.grammarRecommendation)) throw new Error("Incomplete Placement analysis");
  if (has("vocabulary") && (!prose.vocabulary || !prose.vocabularyRecommendation)) throw new Error("Incomplete Placement analysis");
  if (has("reading") && (!prose.reading || !prose.readingRecommendation)) throw new Error("Incomplete Placement analysis");
  if (has("listening") && (!prose.listening || !prose.listeningRecommendation)) throw new Error("Incomplete Placement analysis");
  if (brief.writing?.length && (!prose.writingWorks || !prose.writingNext)) throw new Error("Incomplete Placement analysis");
  if (brief.speaking?.length && (!prose.speakingWorks || !prose.speakingNext)) throw new Error("Incomplete Placement analysis");
  return prose;
}

export function finalSummarySchema() {
  const text = { type: "string" };
  return {
    type: "object",
    properties: Object.fromEntries(PROSE_KEYS.map((key) => [key, text])),
    required: [...PROSE_KEYS],
  };
}

export function parseFinalSummary(text: string, input: FinalSummaryInput): FinalSummary {
  if (!input.brief.level) throw new Error("Incomplete Placement analysis");
  const prose = parseFinalProse(readModelJson(text), input.brief);
  return { level: input.brief.level, comment: composeFinalComment(input.brief, prose, input.lang) };
}

function readModelJson(text: string): unknown {
  const cleaned = text.replace(/^\uFEFF/, "").replace(/```(?:json)?/gi, "");
  const start = cleaned.search(/[[{]/);
  const end = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
  if (start < 0 || end < start) throw new Error("AI: no JSON in answer");
  const slice = cleaned.slice(start, end + 1).replace(/,\s*([}\]])/g, "$1");
  try {
    return JSON.parse(slice);
  } catch (error) {
    if (error instanceof SyntaxError) return JSON.parse(repairTruncatedJson(slice));
    throw error;
  }
}

type ApprovedFinal = { level: string; source: string; approvedAt: string; appliedAt?: string };

export function finalApprovalSource(state: unknown, review: Record<string, unknown>, level: string) {
  const { writing, speaking, lesson, comment, points, wNote, sNote, wc, sc, wsAssessment, cambridgeDraft, rubric } = review;
  const manualCredit = manualCreditForFinalApproval(review);
  return createHash("sha256").update(JSON.stringify([
    state, level, writing, speaking, lesson, comment, points, wNote, sNote, wc, sc, wsAssessment, manualCredit, cambridgeDraft, rubric,
  ])).digest("hex");
}

export function approvedFinal(state: unknown, review: unknown): ApprovedFinal | null {
  const stored = (review ?? {}) as Record<string, unknown>;
  const approval = stored.approvedFinal as ApprovedFinal | undefined;
  return approval && approval.source === finalApprovalSource(state, stored, approval.level) ? approval : null;
}
