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

export function parseFinalAnalysis(raw: unknown, input: FinalAnalysisInput): FinalAnalysis {
  const value = raw as Partial<FinalAnalysis> | null;
  const level = STEPS.find((candidate) => candidate === value?.level);
  if (!level || !Array.isArray(value?.points)) {
    throw new Error("Invalid Placement level analysis");
  }
  const ids = new Set(input.evidence.map(({ id }) => id));
  const points: FinalAnalysis["points"] = [];
  const used = new Set<string>();
  for (const point of value.points) {
    const ref: unknown = point?.evidence;
    const evidence = typeof ref === "string" ? ref.trim() : Number.isSafeInteger(ref) ? String(ref) : "";
    if (!point || !ids.has(evidence) || used.has(evidence) || (point.kind !== "strength" && point.kind !== "growth") ||
        typeof point.observation !== "string" || !point.observation.trim() ||
        (point.kind === "growth" && (typeof point.practice !== "string" || !point.practice.trim()))) continue;
    used.add(evidence);
    points.push({ kind: point.kind, evidence, observation: point.observation.trim().slice(0, 280),
      practice: point.kind === "growth" ? point.practice.trim().slice(0, 300) : "" });
    if (points.length === 6) break;
  }
  if (points.length < Math.min(3, ids.size)) throw new Error("Incomplete Placement analysis");
  if (typeof value.rationale !== "string" || !value.rationale.trim()) throw new Error("Missing Placement level rationale");
  return { level, rationale: value.rationale.trim().slice(0, 650), points };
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
