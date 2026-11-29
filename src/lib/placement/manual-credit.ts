import "server-only";
import { createHash } from "node:crypto";
import type { PState } from "./engine";
import { fixWords, parseFixAnswer } from "./fix-answer";

type Attempt = {
  id: string;
  mode: string;
  track: string;
  teacherId: string;
  studentId: string | null;
  status: string;
  reviewedAt: Date | null;
  showResult: boolean;
  state: PState;
  review: Record<string, unknown>;
};

type Evidence = { itemId: string; source: string };
type CreditEvent = Evidence & {
  id: string;
  proposalId: string;
  action: "confirm" | "revoke";
  teacherId: string;
  reason: string;
  at: string;
  scoreUnchanged?: true;
};
type CreditHistory = { schema: 1; events: CreditEvent[] };
type Decision = {
  id: string;
  proposal: Evidence & { id: string; attemptId: string };
  action: CreditEvent["action"];
  previousEventId: string | null;
  reason: string;
};

function historyOf(review: Attempt["review"]): CreditHistory | null {
  const value = review.manualCredit as CreditHistory | null | undefined;
  if (value == null) return { schema: 1, events: [] };
  return value.schema === 1 && Array.isArray(value.events) ? value : null;
}

/** A confirmation of an already-correct response does not invalidate the approved result. */
export function manualCreditForFinalApproval(review: Attempt["review"]) {
  const history = historyOf(review);
  if (!history?.events.some((event) => event?.scoreUnchanged === true)) return review.manualCredit;
  const events = history.events.filter((event) => event?.scoreUnchanged !== true);
  return events.length ? { ...history, events } : undefined;
}

function inReview(attempt: Attempt) {
  return attempt.status === "submitted" || attempt.status === "reviewed";
}

export function chosenOption(value: string | number | null | undefined, options: readonly string[] = []) {
  if (value == null) return null;
  if (typeof value === "number" || /^\d+$/.test(value.trim())) {
    const index = Number(value);
    if (Number.isInteger(index) && options[index]?.trim()) return index;
  }
  if (typeof value === "string" && value.trim()) {
    const index = options.findIndex((option) => option.trim() === value.trim());
    if (index >= 0) return index;
  }
  return null;
}

/** Identifies the original scored response without copying the answer into the audit history. */
export function manualCreditEvidence(attempt: Attempt, itemId: string): Evidence | null {
  const { state } = attempt;
  const answer = state.answers?.[itemId];
  if (!answer || answer.dk || answer.v == null) return null;
  const item = state.items?.[itemId], value = answer.v;
  if (!item || (item.skill !== "grammar" && item.skill !== "vocabulary") || !state.core?.some((step) => step.id === itemId)) {
    for (const id of [...(state.rdone ?? []), ...(state.ldone ?? [])]) {
      const text = state.items[id];
      if (text?.type !== "reading" && text?.type !== "listening") continue;
      const question = text.questions.find((q) => q.id === itemId);
      if (!question || chosenOption(value, question.options) === null) continue;
      const source = createHash("sha256").update(JSON.stringify([attempt.id, id, itemId, question.q, question.options, question.answer, value, answer.ok])).digest("hex");
      return { itemId, source };
    }
    return null;
  }
  if (!item.q?.trim()) return null;
  if (item.type === "mcq") {
    if (chosenOption(value, item.options) === null) return null;
  } else {
    if (typeof value !== "string" || !value.trim()) return null;
    if (item.type === "fix") {
      const parsed = parseFixAnswer(value);
      if (!parsed?.text.trim() || parsed.span[1] >= fixWords(item.q).length) return null;
    }
  }
  const source = createHash("sha256").update(JSON.stringify([
    attempt.id, itemId, item.skill, item.topic_id, item.type, item.q, item.options, item.answer, item.accept,
    item.base, item.key, item.frame, item.instruction_en, item.span, item.wrong, value, answer.ok,
  ])).digest("hex");
  return { itemId, source };
}

function lastDecision(history: CreditHistory, evidence: Evidence) {
  return history.events.findLast((event) => event.itemId === evidence.itemId && event.source === evidence.source);
}

export function manualCreditScore(attempt: Attempt, itemId: string) {
  const original = attempt.state.answers?.[itemId]?.ok ?? null;
  const evidence = manualCreditEvidence(attempt, itemId);
  const history = historyOf(attempt.review);
  const decision = evidence && history ? lastDecision(history, evidence) ?? null : null;
  return { original, effective: decision?.action === "confirm" ? true : original, decision };
}

type CreditDecision = { source: string; eventId: string | null; credited: boolean };
export function manualCreditControls(attempt: Attempt): Record<string, CreditDecision> {
  if (!inReview(attempt)) return {};
  return Object.fromEntries(Object.keys(attempt.state.answers ?? {}).flatMap((id) => {
    const evidence = manualCreditEvidence(attempt, id);
    if (!evidence) return [];
    const { decision } = manualCreditScore(attempt, id);
    return [[id, { source: evidence.source, eventId: decision?.id ?? null, credited: decision?.action === "confirm" }]];
  }));
}

export function withManualCredit(a: Omit<Attempt, "state" | "review"> & { review: unknown }, state: PState, audience: "teacher" | "student" = "teacher"): PState {
  const attempt = { ...a, state, review: (a.review ?? {}) as Attempt["review"] };
  const history = historyOf(attempt.review);
  if (!history?.events.length) return state;
  const visibleAt = attempt.review.manualCreditVisibleAt ?? (attempt.review.approvedFinal as { appliedAt?: string } | undefined)?.appliedAt
    ?? attempt.review.shownAt ?? a.reviewedAt?.toISOString();
  const events = history.events.filter((event) =>
    !event.scoreUnchanged && (audience === "teacher" || (typeof visibleAt === "string" && event.at <= visibleAt)));
  if (!events.length) return state;
  const answers = { ...state.answers };
  for (const itemId of new Set(events.map((event) => event.itemId))) {
    const evidence = manualCreditEvidence(attempt, itemId);
    if (evidence && lastDecision({ ...history, events }, evidence)?.action === "confirm" && answers[itemId]) {
      answers[itemId] = { ...answers[itemId], ok: true };
    }
  }
  return { ...state, answers };
}

/** The caller supplies an authenticated actor, a vetted proposal and the fresh attempt. */
export function decideManualCredit(attempt: Attempt, actor: { id: string; role: string }, decision: Decision, now: Date) {
  const review = attempt.review;
  if (actor.role !== "TEACHER" || actor.id !== attempt.teacherId || !inReview(attempt)) return review;
  const { proposal } = decision;
  const history = historyOf(review);
  const evidence = manualCreditEvidence(attempt, proposal.itemId);
  const reason = decision.reason.trim();
  if (!history || !evidence || evidence.source !== proposal.source || proposal.attemptId !== attempt.id ||
      !proposal.id || !decision.id || !reason || reason.length > 1000 || history.events.some((event) => event.id === decision.id)) return review;

  const previous = lastDecision(history, evidence);
  if ((previous?.id ?? null) !== decision.previousEventId) return review;
  if (decision.action === "confirm" ? previous?.action === "confirm" : previous?.action !== "confirm" || previous.proposalId !== proposal.id) return review;

  const event: CreditEvent = {
    ...evidence, id: decision.id, proposalId: proposal.id, action: decision.action, teacherId: actor.id, reason, at: now.toISOString(),
    ...(attempt.state.answers[proposal.itemId]?.ok === true ? { scoreUnchanged: true } : {}),
  };
  return { ...review, manualCredit: { ...history, events: [...history.events, event] } };
}
