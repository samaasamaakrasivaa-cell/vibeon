import "server-only";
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
  return homeworkCompletion(issues, facts, { teacherId, ...period }, period);
}
