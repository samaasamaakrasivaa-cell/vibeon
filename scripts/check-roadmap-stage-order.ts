import assert from "node:assert/strict";
import { runJson, type RouteSegment } from "../src/lib/ai/route-core";
import { cleanRoadmapDraft, RoadmapStageOrderError } from "../src/lib/roadmap/draft-order";

const stage = (kind: RouteSegment["kind"], title: string) => ({
  kind, title, points: [{ title: `${title} topic`, hours: 6 }],
  checkpoint: { tests: ["grammar"], pass_rule: `${title}: 80%` },
});

const gaps = stage("gaps", "B1 → B1+"), consolidation = stage("consolidate", "B1+"), level = stage("level", "B1+ → B2");
const inverted = { segments: [gaps, level, consolidation] };
const corrected = { segments: [gaps, consolidation, level] };
const clean = (data: Record<string, unknown>) => cleanRoadmapDraft(data, 0);

async function main() {
  assert.throws(() => clean(inverted), RoadmapStageOrderError);
  assert.throws(() => clean({ segments: [consolidation, gaps, level] }), RoadmapStageOrderError);
  for (const segments of [[level], [gaps, level], [consolidation, level], [gaps, consolidation, level]]) {
    assert.deepEqual(clean({ segments }).segments.map(({ kind }) => kind), segments.map(({ kind }) => kind));
  }
  const kept = cleanRoadmapDraft(inverted, 0, inverted.segments);
  assert.deepEqual(kept.segments.map(({ title }) => title), inverted.segments.map(({ title }) => title));
  assert.throws(() => cleanRoadmapDraft(inverted, 0, corrected.segments), RoadmapStageOrderError);

  const result = await runJson(async (model) => ({ text: JSON.stringify(model === "primary" ? inverted : corrected),
    model, tokensIn: 1, tokensOut: 1 }), ["primary", "fallback"], "fixture", {}, clean);
  assert.equal(result.fallbackFrom, "primary");
  assert.deepEqual(result.data.segments.map(({ title, checkpoint, points }) => [title, checkpoint?.pass_rule, points[0].title]),
    corrected.segments.map(({ title, checkpoint, points }) => [title, checkpoint.pass_rule, points[0].title]));
  console.log("PASS stage order, legacy edits, omitted kinds, and model fallback before saving a draft");
}

void main().catch((error) => { console.error(error); process.exitCode = 1; });
