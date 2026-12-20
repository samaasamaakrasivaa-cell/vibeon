import { required } from "./homework-priority";
import { activity } from "./homework-milestones";
import type { StepInfo } from "./homework-progress";

type Series = { issued?: number; due?: number; live: unknown; steps: StepInfo[] };
// Derived only from recorded completions in this version. Removing an unfinished
// exercise can change readiness but must never manufacture a submission event.
export function firstMinimumAt(row:Pick<Series,"steps"|"live">) {
  const subset=row.steps.filter(s=>required(s) && s.phase!=="material");
  if (!subset.length || subset.some(s=>s.phase==="blocked")) return;
  const facts=subset.map(s=>activity(row.live,s.id,s.generation));
  if(facts.some(m=>!m.completed || !m.issued || m.withdrawn))return;
  const lastChange=Math.max(...row.steps.map(s=>s.priorityAt??0));
  const finished=Math.max(...facts.map(m=>m.completed!));
  return finished>=lastChange ? finished : undefined;
}
export function deadlines(series: Series[], now: number) {
  let total = 0, started = 0, timely = 0, excluded = 0;
  for (const row of series) {
    const counted = row.steps.filter(s => required(s) && s.phase !== "material");
    const facts = counted.map(s => activity(row.live,s.id,s.generation));
    if (!row.issued || !row.due || row.due > now || !counted.length ||
        counted.some(s => s.phase === "blocked" || s.priorityAt && (s.priorityAt>=row.due! || s.priorityDue!==row.due)) ||
        facts.some((m,i) => !m.issued || m.withdrawn || (m.due !== undefined && m.due !== row.due) ||
          (!m.started && counted[i].phase !== "unstarted") || (!m.completed && ["completed","revision"].includes(counted[i].phase)))) {
      excluded++; continue;
    }
    total++;
    if (facts.some(m => m.started)) started++;
    const at=firstMinimumAt(row);
    if (at && at<=row.due) timely++;
  }
  return {total,started,timely,excluded};
}
