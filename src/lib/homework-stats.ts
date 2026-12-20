import { activity } from "./homework-milestones";
import type { StepInfo } from "./homework-progress";

type Series = { issued?: number; due?: number; live: unknown; steps: StepInfo[] };
export function deadlines(series: Series[], now: number) {
  let total = 0, started = 0, timely = 0, excluded = 0;
  for (const row of series) {
    const counted = row.steps.filter(s => s.phase !== "material");
    const facts = counted.map(s => activity(row.live,s.id,s.generation));
    if (!row.issued || !row.due || row.due > now || !counted.length ||
        counted.some(s => s.phase === "blocked") ||
        facts.some((m,i) => !m.issued || m.withdrawn || (m.due !== undefined && m.due !== row.due) ||
          (!m.started && counted[i].phase !== "unstarted") || (!m.completed && ["completed","revision"].includes(counted[i].phase)))) {
      excluded++; continue;
    }
    total++;
    if (facts.some(m => m.started)) started++;
    if (facts.every(m => m.completed && m.completed <= row.due!)) timely++;
  }
  return {total,started,timely,excluded};
}
