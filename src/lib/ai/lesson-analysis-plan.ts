import type { lessonModelEvidence } from "../lessons/analysis-facts";

export const LESSON_ANALYSIS_MODEL = "deepseek-v4.1-flash/latest";
export const LESSON_ANALYSIS_MONTHLY_LIMIT = 200;
export const LESSON_ANALYSIS_OUTPUT_TOKENS = 1200;
export const LESSON_ANALYSIS_ESTIMATE_RUB = 0.61;

type Evidence = ReturnType<typeof lessonModelEvidence>;
const formats = ["drill", "apply", "recall"] as const;
export type Practice = { code: string; format: (typeof formats)[number] };

const system = "Recommend up to two concrete practice plans for the next English lesson. Rank topics with observed errors before topics for consolidation. Use only given topic codes. Choose format drill for targeted short practice, apply for using the topic in context, recall for no-notes retrieval. Return only a JSON array of objects with code and format. No original text or explanations.";
const writeSystem = "Write a private lesson analysis in the language given by lang. Use only the topic counts and the teacher's note. Do not invent scores. Return JSON with summary and practice. If lang is ru, summary headings are Темы, Динамика, Замечания преподавателя, Для контрольного среза. If lang is en, they are Topics, Dynamics, Teacher points, Next check. Under the teacher-points heading, split the note into short separate points and do not paste it as one paragraph. practice is an array of at most two objects with code and format drill, apply or recall, using only given topic codes. If there are no codes, practice is [].";

export function lessonAnalysisInput(evidence: Evidence, extra?: { note?: string; lang?: "ru" | "en" }) {
  const included = [...evidence];
  const note = extra?.note?.trim().slice(0, 600) ?? "";
  const withNote = !!note;
  const prompt = withNote ? writeSystem : system;
  let topics = JSON.stringify(included);
  while (prompt.length + topics.length + note.length > (withNote ? 2200 : 950) && included.length) {
    included.pop();
    topics = JSON.stringify(included);
  }
  const content = withNote ? JSON.stringify({ lang: extra?.lang ?? "ru", topics: included, note }) : topics;
  return { included, messages: [{ role: "system", content: prompt }, { role: "user", content }] as const };
}

export function localPractice(evidence: Evidence): Practice[] {
  return evidence.slice(0, 2).map((topic) => ({
    code: topic.code,
    format: topic.incorrect > 0 ? "drill" : topic.correct > 0 ? "recall" : "apply",
  }));
}

/** The provider may propose only known topics and approved exercise formats. */
export function parseLessonPractice(text: string, evidence: Evidence): Practice[] | null {
  let value: unknown;
  try { value = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return null; }
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) return null;
  const allowed = new Set(evidence.map((item) => item.code));
  const result: Practice[] = [];
  for (const item of value) {
    if (!item || !allowed.has(item.code) || !formats.includes(item.format) || result.some((row) => row.code === item.code)) return null;
    result.push({ code: item.code, format: item.format });
  }
  return result;
}

export function parseLessonWriteup(text: string, evidence: Evidence): { summary: string | null; practice: Practice[] | null } | null {
  const practice = parseLessonPractice(text, evidence);
  if (practice) return { summary: null, practice };
  let value: unknown;
  try { value = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return null; }
  if (!value || Array.isArray(value) || typeof value !== "object") return null;
  const row = value as { summary?: unknown; practice?: unknown };
  const summary = typeof row.summary === "string" ? row.summary.trim().slice(0, 4000) : "";
  const plans = Array.isArray(row.practice) ? parseLessonPractice(JSON.stringify(row.practice), evidence) : null;
  if (!summary && !plans?.length) return null;
  return { summary: summary || null, practice: plans };
}
