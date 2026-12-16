import "server-only";
import { checkpointKind, checkpointStatus } from "../checkpoints/definition";
import { db } from "../db";
import { lastPublication, storedReport } from "../placement/report-publication";
import { checkpointOverview, placementOverview, type TestOverview } from "../checkpoints/test-overview";

export async function studentTests(studentId: string) {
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
  const placement: TestOverview[] = attempts.flatMap((attempt) => {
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
      id: checkpoint.id, category: checkpoint.kind === "entry" ? "placement" : "checkpoint",
      title: checkpoint.kind === "entry" ? "rm.entry" : checkpoint.kind === "final" ? "rt.finalTest" : "rt.sliceTest",
      state: assigned ? "assigned" : "reviewed",
      at: checkpoint.takenAt ?? checkpoint.assignedAt,
      submitted: !!checkpoint.takenAt,
      level: assigned ? undefined : checkpoint.level,
      start: assigned ? href : undefined,
      result: assigned ? undefined : href,
    }];
  });
  const custom = customAttempts.flatMap<TestOverview>((checkpoint) => {
    const overview = checkpointOverview(checkpoint);
    if (!overview) return [];
    const href = `/student/checkpoints/${checkpoint.id}`;
    return [{ ...overview,
      start: checkpoint.status === checkpointStatus.assigned ? href : undefined,
      result: overview.state === "reviewed" ? href : undefined,
    }];
  });
  const tests = [...placement, ...checkpointsWithoutAttempt, ...custom].sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));
  return { assigned: tests.filter((test) => test.start), completed: tests.filter((test) => !test.start) };
}
