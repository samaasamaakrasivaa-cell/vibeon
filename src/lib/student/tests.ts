import "server-only";
import { progress, snapshot } from "../checkpoints/data";
import { checkpointKind, checkpointStatus } from "../checkpoints/definition";
import { db } from "../db";
import { lastPublication, storedReport } from "../placement/report-publication";
import { checkpointOverview, legacyCheckpointOverview, placementOverview, type TestOverview } from "../checkpoints/test-overview";
import { checkpointProgress, type StudyProgress } from "./test-progress";
import { doneOf, partsOf, stateOf } from "../placement/run";

export type StudentTest = TestOverview & {
  progress?: StudyProgress;
  submission?: string;
  dueNext?: boolean;
};

export async function studentTests(studentId: string, dashboard = false) {
  const checkpoints = await db.checkpoint.findMany({
    where: {
      studentId,
      OR: [
        { kind: "entry", status: { in: ["assigned", "review", "done"] } },
        { kind: { in: ["slice", "final"] }, status: { in: ["assigned", "done"] } },
      ],
    },
    select: { id: true, status: true, source: true, kind: true, assignedAt: true, takenAt: true, level: true, results: true },
  });
  const entries = new Map(checkpoints.filter(({ kind }) => kind === "entry").map(checkpoint => [checkpoint.id, checkpoint]));
  const [attempts, links, customAttempts] = await Promise.all([
    db.placementAttempt.findMany({
      where: { studentId, mode: "student", status: { in: ["new", "active", "submitted", "reviewed"] } },
      select: { id: true, checkpointId: true, status: true, track: true, showResult: true, review: true, createdAt: true, submittedAt: true, level: true },
    }),
    db.placementAttempt.findMany({
      where: { checkpointId: { in: [...entries.keys()] } }, select: { checkpointId: true },
    }),
    db.checkpoint.findMany({ where: { studentId, kind: checkpointKind, status: { in: Object.values(checkpointStatus) } } }),
  ]);
  const paired = new Set(links.map(({ checkpointId }) => checkpointId));
  // Only active students' sections are needed. Do not fetch the item bank or draft responses.
  const sections = dashboard ? await db.$queryRaw<{ id: string; state: unknown }[]>`
    SELECT id, jsonb_strip_nulls(jsonb_build_object('parts', state->'parts', 'sdates', state->'sdates',
      'section', state->'section')) AS state
    FROM "PlacementAttempt" WHERE "studentId" = ${studentId} AND mode = 'student'
      AND status IN ('new', 'active', 'submitted')` : [];
  const counts = new Map(sections.map(row => {
    const state = stateOf(row.state);
    const parts = partsOf(state);
    const finished = doneOf(state);
    return [row.id, { total: parts.length, done: parts.filter(part => finished.includes(part)).length, unit: "sections" as const }];
  }));
  const placement: StudentTest[] = attempts.flatMap((attempt) => {
    const checkpointId = attempt.checkpointId;
    if (checkpointId && !entries.has(checkpointId)) return [];
    const state = attempt.status === "new" ? "assigned" : attempt.status as Exclude<TestOverview["state"], "assigned">;
    const ongoing = state === "assigned" || state === "active";
    const report = storedReport(attempt.review);
    const snapshot = lastPublication(report);
    const published = snapshot?.schema === 1 && report.sent === true && report.resultVisible === true && state !== "assigned";
    const visible = snapshot ? published : state === "reviewed" && attempt.showResult;
    const canOpen = checkpointId && visible;
    const info = canOpen ? placementOverview(attempt, entries.get(checkpointId), "student") : {
      at: (!ongoing && attempt.submittedAt) || attempt.createdAt, submitted: !ongoing && !!attempt.submittedAt,
    };
    return [{
      id: attempt.id, category: "placement", title: attempt.track === "teen" ? "plt.title" : "pl.title", state, ...info,
      progress: counts.get(attempt.id),
      submission: state === "submitted" ? `/placement/${attempt.id}` : undefined,
      start: ongoing ? `/placement/${attempt.id}` : undefined,
      result: canOpen ? `/student/test/${checkpointId}` : undefined,
    }];
  });
  const checkpointsWithoutAttempt = checkpoints.flatMap<TestOverview>((checkpoint) => {
    if (paired.has(checkpoint.id) || checkpoint.source === "placement" || checkpoint.status === "review") return [];
    const assigned = checkpoint.status === "assigned";
    if (assigned && checkpoint.source !== "test") return [];
    const href = `/student/test/${checkpoint.id}`;
    return [{
      ...legacyCheckpointOverview(checkpoint),
      start: assigned ? href : undefined,
      result: assigned ? undefined : href,
    }];
  });
  const custom = customAttempts.flatMap<StudentTest>((checkpoint) => {
    const overview = checkpointOverview(checkpoint);
    if (!overview) return [];
    const href = `/student/checkpoints/${checkpoint.id}`;
    const data = snapshot(checkpoint.results)!;
    const submitted = checkpoint.status !== checkpointStatus.assigned;
    return [{ ...overview,
      ...(dashboard && (overview.state !== "reviewed" || data.revisions) && checkpointProgress(data, progress(checkpoint.answers).answers, submitted)),
      dueNext: !data.assignment,
      submission: submitted ? href : undefined,
      start: checkpoint.status === checkpointStatus.assigned ? href : undefined,
      interim: overview.state === "submitted" && data.interim ? href + "#interim" : undefined,
      result: overview.revision ? href + "#revision" : overview.state === "reviewed" ? href : undefined,
    }];
  });
  const tests: StudentTest[] = [...placement, ...checkpointsWithoutAttempt, ...custom].sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));
  return { assigned: tests.filter((test) => test.start), completed: tests.filter((test) => !test.start) };
}
