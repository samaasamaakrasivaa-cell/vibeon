import { cleanRoute, type RouteSegment } from "../ai/route-core";

const stageOrder = { gaps: 0, consolidate: 1, level: 2 } satisfies Record<RouteSegment["kind"], number>;

export class RoadmapStageOrderError extends Error {
  constructor() {
    super("Roadmap stages must close gaps, consolidate, then introduce a new level");
  }
}

export function cleanRoadmapDraft(
  raw: Record<string, unknown>,
  selfStudyMinutes: number,
  previous: ReadonlyArray<{ kind?: RouteSegment["kind"] }> = [],
) {
  const draft = cleanRoute(raw, selfStudyMinutes);
  const order = draft.segments.map(({ kind }) => stageOrder[kind]);
  const ordered = order.every((value, index) => index === 0 || value >= order[index - 1]);
  // An unrelated edit may keep an older route's order. Never move or relabel its stages implicitly.
  const unchanged = previous.length === order.length && order.every((value, index) =>
    value === stageOrder[previous[index].kind ?? "level"]);
  if (!ordered && !unchanged) throw new RoadmapStageOrderError();
  return draft;
}
