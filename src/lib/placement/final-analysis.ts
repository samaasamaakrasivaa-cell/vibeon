import "server-only";
import { createHash } from "node:crypto";

import { PL_LEVELS, STEPS, type PState, type Summary } from "./engine";
import { manualCreditForFinalApproval } from "./manual-credit";
import { RUB_V1, RUB_V2 } from "./rubric";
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
