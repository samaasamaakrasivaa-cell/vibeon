import { homeworkComparison, homeworkComparisonUrl } from "../class/homework-comparison";
import { canPlanStep } from "../study/homework-target";
import type { StepInfo } from "../homework-progress";

type Inputs = Parameters<typeof homeworkComparison>;

// The same permission check as the private endpoint. No learner work in the link model.
export function feedbackLink(lesson: Inputs[0], task: Inputs[1] & { hidden?: boolean }, answer: Inputs[2],
  work: Inputs[3], step: StepInfo | undefined, en: boolean, projectedStatusIds: readonly string[]) {
  if (projectedStatusIds.includes(task.id)) return;
  if (!step || step.id !== task.id || step.phase !== "completed" || task.hidden || !canPlanStep(step, task.options)) return;
  if (!answer || (answer.status !== "REVIEWED" && answer.status !== "AUTO_CHECKED")) return;
  const view = homeworkComparison(lesson, task, answer, work, step.generation);
  if (!view || (!view.previous && answer.status !== "REVIEWED")) return;
  return {
    href: homeworkComparisonUrl(lesson.id, task.id, step.generation),
    label: view.previous ? en ? "Compare my answers" : "Сравнить мои ответы" :
      en ? "Current feedback" : "Текущий отзыв",
  };
}
