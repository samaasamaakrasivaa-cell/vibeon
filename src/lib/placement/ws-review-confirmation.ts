import "server-only";

import { readStored } from "../storage";
import type { PState } from "./engine";
import { RUB_V2 } from "./rubric";
import { doneOf } from "./run";
import { readWsAssessment, updateWsAssessment, wsAssessmentSource } from "./ws-assessment";

type Skill = "writing" | "speaking";
type Review = Record<string, unknown>;
export type WsReviewFields = { mark: number | null; comment: string };
export type WsReviewVersion = { fingerprint: string; generation: number | null; confirmed: boolean; approvedCriteria: string[] };

export function wsReviewVersion(state: PState, review: Review, kind: Skill): WsReviewVersion | undefined {
  const source = wsAssessmentSource(state, kind, RUB_V2);
  if (!source.fingerprint || !source.hasAnswer || !doneOf(state).includes(kind)) return undefined;
  const current = readWsAssessment(review, source);
  return { fingerprint: source.fingerprint, generation: current.generation, confirmed: !!current.confirmation, approvedCriteria: Object.keys(current.criteria) };
}

export function wsReviewLocked(state: PState, review: unknown, kind: Skill) {
  return !!wsReviewVersion(state, (review ?? {}) as Review, kind)?.confirmed;
}

async function availableSpeaking(state: PState) {
  const refs = Object.values(state.speaking?.rec ?? {});
  if (!refs.length || new Set(refs).size !== refs.length) return false;
  for (const ref of refs) {
    const [key, mime, extra] = ref.split("|");
    if (!key || extra !== undefined || !/^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|aac)$/.test(mime ?? "")) return false;
    if (!(await readStored(key))?.size) return false;
  }
  return true;
}

export async function applyWsCriterionDecision(state: PState, review: Review, kind: Skill, expected: WsReviewVersion,
  teacherId: string, id: string, decision: WsReviewFields | null, note?: string
) {
  const current = wsReviewVersion(state, review, kind);
  if (!current || current.fingerprint !== expected.fingerprint || current.generation !== expected.generation ||
      current.confirmed !== expected.confirmed) return review;
  if (decision && kind === "speaking" && !await availableSpeaking(state)) return review;
  const source = wsAssessmentSource(state, kind, RUB_V2);
  const synced = updateWsAssessment(review, source, { type: "sync" });
  const { generation } = readWsAssessment(synced, source);
  if (generation === null) return review;
  const next = updateWsAssessment(synced, source, { type: "criterion", generation, id, note,
    decision: decision ? { ...decision, teacherId, at: new Date().toISOString() } : null });
  return next === synced ? review : next;
}
