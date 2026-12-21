import "server-only";
import { studentRevision } from "./revisions";
import { checkpointResult } from "./definition";
import { checkpointAssignmentState, checkpointStarted, progress, snapshot } from "./data";
import { checkpointOutcome } from "./report";
import { checkpointPassPercent } from "./settings";
import { lastPublication, storedReport } from "@/lib/placement/report-publication";
import { R_SKILLS, type RSkill } from "@/lib/placement/report";
import type { DictKey } from "@/lib/i18n/dict";

export type TestOverview = {
  id: string;
  category: "placement" | "checkpoint";
  title: DictKey;
  name?: string;
  subtitle?: string;
  state: "assigned" | "active" | "submitted" | "reviewed";
  at: Date;
  submitted?: boolean;
  dueDate?: string | null;
  level?: string | null;
  skills?: { skill: RSkill; value: string }[];
  score?: { points: number; total: number; threshold: number | null; split?: import("./master").SplitResult };
  percent?: number;
  outcome?: ReturnType<typeof checkpointOutcome>;
  interim?: string;
  revision?: "open" | "submitted";
  start?: string;
  result?: string;
};

const checkpointSkill: Record<RSkill, string> = {
  core: "grammar", vocab: "vocabulary", reading: "reading",
  listening: "listening", writing: "writing", speaking: "speaking",
};

function isPercentage(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function recordedSkills(results: unknown) {
  const percentages = (results as { skills?: Record<string, unknown> } | null)?.skills;
  return R_SKILLS.flatMap(skill => {
    const value = percentages?.[checkpointSkill[skill]];
    return isPercentage(value) ? [{ skill, value: `${value}%` }] : [];
  });
}

export function placementOverview(
  attempt: { status: string; createdAt: Date; submittedAt: Date | null; level: string | null; review: unknown },
  checkpoint: { results: unknown; takenAt: Date | null; status: string } | undefined,
  audience: "teacher" | "student",
): Pick<TestOverview, "at" | "submitted" | "level" | "skills"> {
  const report = storedReport(attempt.review);
  const publication = lastPublication(report);
  if (publication?.schema === 1 && report.sent && report.resultVisible === true && attempt.status !== "new") {
    const date = new Date(publication.sheet.date);
    const skills = publication.on.skills ? R_SKILLS.flatMap(skill => {
      const value = publication.sheet.input.skills[skill];
      return value ? [{ skill, value }] : [];
    }) : [];
    return { at: Number.isFinite(date.getTime()) ? date : attempt.submittedAt ?? attempt.createdAt,
      submitted: true, level: publication.sheet.input.level, skills };
  }
  const submittedAt = attempt.status === "new" || attempt.status === "active" ? undefined : attempt.submittedAt ?? checkpoint?.takenAt;
  if (attempt.status !== "reviewed" || (audience === "student" && publication)) {
    return { at: submittedAt ?? attempt.createdAt, submitted: !!submittedAt };
  }
  // The legacy result page uses these stored percentages from the paired entry checkpoint.
  const skills = checkpoint?.status === "done" &&
    (audience === "teacher" || !report.sent || report.student?.on?.skills !== false)
    ? recordedSkills(checkpoint.results) : [];
  return { at: submittedAt ?? attempt.createdAt, submitted: !!submittedAt, level: attempt.level, skills };
}

export function legacyCheckpointOverview(checkpoint: {
  id: string; kind: string; status: string; results: unknown; level: string | null; takenAt: Date | null; assignedAt: Date;
}): TestOverview {
  const entry = checkpoint.kind === "entry";
  const reviewed = checkpoint.status === "done";
  const percent = (checkpoint.results as { score?: unknown } | null)?.score;
  return {
    id: checkpoint.id, category: entry ? "placement" : "checkpoint",
    title: entry ? "rm.entry" : checkpoint.kind === "final" ? "rt.finalTest" : "rt.sliceTest",
    state: reviewed ? "reviewed" : checkpoint.status === "review" ? "submitted" : "assigned",
    at: checkpoint.takenAt ?? checkpoint.assignedAt, submitted: !!checkpoint.takenAt,
    level: reviewed ? checkpoint.level : undefined,
    skills: reviewed && entry ? recordedSkills(checkpoint.results) : undefined,
    percent: reviewed && !entry && isPercentage(percent) ? percent : undefined,
  };
}

function checkpointOverviewResult(data: NonNullable<ReturnType<typeof snapshot>>, answers: unknown) {
  const result = data.scores ?? checkpointResult(data.definition, progress(answers).answers, data.marks, data.multiMode);
  if (!(result.total > 0) || !Number.isFinite(result.total) ||
      !Number.isFinite(result.correct) || result.correct < 0 || result.correct > result.total) return {};
  const threshold = data.assignment ? data.assignment.passPercent : checkpointPassPercent;
  return {
    score: { points: result.correct, total: result.total, threshold, ...(result.split && {split:result.split}) },
    outcome: checkpointOutcome(result.correct, result.total, threshold, data.verdict, result.split),
  };
}

export function checkpointOverview(checkpoint: {
  id: string; status: string; results: unknown; answers: unknown; takenAt: Date | null; assignedAt: Date;
}): TestOverview | null {
  const data = snapshot(checkpoint.results);
  if (!data) return null;
  const state = checkpointAssignmentState(checkpoint.status, checkpointStarted(checkpoint.answers));
  const phases = Object.keys(data.revisions ?? {}).map(key => studentRevision(data, key)?.phase);
  const revision = phases.includes("open") ? "open" : phases.includes("submitted") ? "submitted" : undefined;
  return {
    id: checkpoint.id, category: "checkpoint", title: "rt.sliceTest", name: data.topic, subtitle: data.definition.subtopic, state,
    revision, dueDate: data.assignment?.dueDate, at: checkpoint.takenAt ?? checkpoint.assignedAt, submitted: !!checkpoint.takenAt,
    ...(state === "reviewed" && checkpointOverviewResult(data, checkpoint.answers)),
  };
}
