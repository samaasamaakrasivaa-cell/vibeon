import "server-only";
import { createHash } from "node:crypto";

import { STEPS, type PState, type Summary } from "./engine";
import { RUB_V2 } from "./rubric";
import { readWsAssessment, wsAssessmentSource } from "./ws-assessment";

export type FinalEvidence = { id: string; skill: string; label: string; result: string };
export type FinalAnalysisInput = { lang: "ru" | "en"; evidence: FinalEvidence[] };
export type FinalAnalysis = {
  level: string;
  points: { evidence: string; observation: string; practice: string }[];
};

export function finalEvidence(summary: Summary, state: PState, review: Record<string, unknown>): FinalEvidence[] {
  const result: FinalEvidence[] = [];
  const add = (skill: string, label: string, value: string) =>
    result.push({ id: String(result.length + 1), skill, label, result: value });
  for (const [level, row] of Object.entries(summary.core)) {
    if (row.grammar[1]) add("Grammar", level, row.grammar.join("/"));
    if (row.vocabulary[1]) add("Vocabulary", level, row.vocabulary.join("/"));
  }
  if (summary.v6) {
    const tested = summary.v6.topics.filter(({ n }) => n > 0);
    const topics = [...tested.filter(({ c, n }) => c < n).slice(0, 8), ...tested.filter(({ c, n }) => c === n).slice(0, 4)];
    for (const { name, level, c, n } of topics) add("Grammar", `${name} · ${level}`, `${c}/${n}`);
  } else {
    for (const group of summary.groups.filter(({ n }) => n > 0).slice(0, 12)) add("Grammar", group.name, `${group.c}/${group.n}`);
  }
  for (const [skill, rows] of [["Reading", summary.reading], ["Listening", summary.listening]] as const) {
    for (const [level, row] of Object.entries(rows)) if (row[1]) add(skill, level, row.join("/"));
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
  const points = value.points.slice(0, 6).map((point) => {
    if (!point || !ids.has(point.evidence) || typeof point.observation !== "string" || typeof point.practice !== "string" ||
        !point.observation.trim() || !point.practice.trim()) throw new Error("Invalid Placement evidence reference");
    return { evidence: point.evidence, observation: point.observation.trim().slice(0, 300), practice: point.practice.trim().slice(0, 350) };
  });
  if (new Set(points.map((point) => point.evidence)).size < Math.min(3, ids.size)) throw new Error("Incomplete Placement analysis");
  return { level, points };
}

type ApprovedFinal = { level: string; source: string; approvedAt: string; appliedAt?: string };

export function finalApprovalSource(state: unknown, review: Record<string, unknown>, level: string) {
  const { writing, speaking, lesson, comment, points, wNote, sNote, wc, sc, wsAssessment, manualCredit, cambridgeDraft, rubric } = review;
  return createHash("sha256").update(JSON.stringify([
    state, level, writing, speaking, lesson, comment, points, wNote, sNote, wc, sc, wsAssessment, manualCredit, cambridgeDraft, rubric,
  ])).digest("hex");
}

export function approvedFinal(state: unknown, review: unknown): ApprovedFinal | null {
  const stored = (review ?? {}) as Record<string, unknown>;
  const approval = stored.approvedFinal as ApprovedFinal | undefined;
  return approval && approval.source === finalApprovalSource(state, stored, approval.level) ? approval : null;
}
