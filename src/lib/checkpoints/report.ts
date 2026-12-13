import type { CheckpointAnswer } from "@/components/checkpoints/CheckpointAnswerCard";

export type CheckpointTimes = Record<string, number>;
export const maxCheckpointCardTime = 24 * 60 * 60 * 1000;

export function checkpointCardTime(times: CheckpointTimes, id: string) {
  return times[id.slice(0, id.lastIndexOf(":"))];
}

export function checkpointReportStats(rows: CheckpointAnswer[]) {
  type Group = { name: string; points: number; max: number; count: number; errors: number; pending: number };
  const stages = new Map<number, Group>();
  const topics = new Map<string, Group>();
  function add<Key>(map: Map<Key, Group>, key: Key, name: string, row: CheckpointAnswer) {
    const group = map.get(key) ?? { name, points: 0, max: 0, count: 0, errors: 0, pending: 0 };
    group.points += Math.round((row.score ?? 0) * 100);
    group.max += Math.round(row.max * 100);
    group.count++;
    group.errors += Number(row.right === false);
    group.pending += Number(row.right === null);
    map.set(key, group);
  }
  for (const row of rows) {
    if (!row.graded) continue;
    add(stages, row.stageIndex, row.stage, row);
    if (row.questionTopic) add(topics, row.questionTopic, row.questionTopic, row);
  }
  const assessed = [...topics.values()].filter(group => !group.pending);
  const growth = assessed.filter(group => group.errors).sort((a, b) =>
    b.errors / b.count - a.errors / a.count || b.errors - a.errors || a.name.localeCompare(b.name));
  return {
    stages: [...stages.values()],
    priority: growth.filter(group => group.errors * 2 >= group.count),
    polish: growth.filter(group => group.errors * 2 < group.count),
    strengths: assessed.filter(group => group.errors === 0),
  };
}

export function checkpointPercent(points: number, max: number, format: Intl.NumberFormat, passPercent?: number | null) {
  if (max <= 0) return "—";
  const percent = 100 * Math.round(points * 100) / Math.round(max * 100);
  const rounded = Math.round(percent * 100) / 100;
  if ((rounded === 100 || rounded === passPercent) && percent < rounded) return `<${format.format(rounded)}%`;
  return `${format.format(rounded)}%`;
}

export function checkpointDuration(ms: number, lang: string) {
  const locale = lang === "ru" ? "ru-RU" : "en-GB";
  const clock = (unit: "hour" | "minute" | "second") => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" });
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [hours ? clock("hour").format(hours) : null, minutes ? clock("minute").format(minutes) : null,
    clock("second").format(seconds % 60)].filter(Boolean).join(" ");
}
