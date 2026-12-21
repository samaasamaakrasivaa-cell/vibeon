import "server-only";
import { readHomeworkBatches } from "./class/homework-batches";
import { readHomeworkObservation } from "./homework-evidence";
import { homeworkCompletion, type HomeworkPeriod } from "./roadmap/homework-completion";
import { validateHomeworkEvidence } from "./roadmap/homework-observation";

export function homeworkDeadlineSummary(
  teacherId: string,
  lessons: readonly { id: string; teacherId: string | null; studentId: string | null; live: unknown }[],
  period: HomeworkPeriod,
) {
  const sources = lessons.flatMap(lesson => lesson.teacherId === teacherId && lesson.studentId
    ? [readHomeworkObservation(lesson.live, { teacherId, studentId: lesson.studentId, lessonId: lesson.id })]
    : []);
  const { issues, facts } = validateHomeworkEvidence({
    issues: sources.flatMap(source => source.issues),
    facts: sources.flatMap(source => source.facts),
  });
  const summary = homeworkCompletion(issues, facts, { teacherId, ...period }, period);
  const known = new Set(issues.map(issue => JSON.stringify([issue.studentId, issue.lessonId, issue.seriesId])));
  const undemonstrated = new Set<string>();
  for (const lesson of lessons) {
    if (lesson.teacherId !== teacherId || !lesson.studentId) continue;
    for (const batch of readHomeworkBatches(lesson.live)) {
      const issuedAt = Date.parse(batch.issuedAt ?? "");
      const key = JSON.stringify([lesson.studentId, lesson.id, batch.id]);
      if (batch.taskIds.length && issuedAt >= period.from && issuedAt < period.to && !known.has(key)) undemonstrated.add(key);
    }
  }
  summary.exclusions.unknownHistory += undemonstrated.size;
  return summary;
}
