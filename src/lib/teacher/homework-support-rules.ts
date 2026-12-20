import { isoDay } from "../time";

export const supportWeek = 7 * 86400000;
export const supportPrefix = "hw-cheer-";

export type SupportEvidence = {
  revisionAccepted?: boolean;
  changedFragment?: boolean;
  teacherConfirmedAdvice?: boolean;
  startedAt?: number;
  resumedAt?: number;
  timezone?: string;
  completedAt?: number;
  minimum?: {
    prioritiesVerified: boolean;
    firstSubmission: boolean;
    required: number;
    filled: number;
    removed: boolean;
    excluded: boolean;
  };
};

/** The other rules are for fixtures until their historical sources are verified. */
export function supportReason(facts: SupportEvidence, pilot = true) {
  if (!pilot && facts.changedFragment && facts.teacherConfirmedAdvice) return "feedbackApplied";
  if (facts.revisionAccepted) return "revisionAccepted";
  if (pilot) return null;
  const { startedAt, resumedAt, timezone, completedAt, minimum } = facts;
  if (startedAt && resumedAt && timezone && completedAt && startedAt < resumedAt && resumedAt <= completedAt &&
    isoDay(new Date(startedAt), timezone) < isoDay(new Date(resumedAt), timezone)) return "resumed";
  if (minimum?.prioritiesVerified && minimum.firstSubmission && minimum.required > 0 &&
    minimum.filled === minimum.required && !minimum.removed && !minimum.excluded) return "minimum";
  return null;
}

export const supportMessages = {
  revisionAccepted: {
    RU: ["За доработку", "Спасибо за доработку. Давай сравним две версии."],
    EN: ["For revising your answer", "Thanks for revising your answer. Let’s compare the two versions."],
  },
  feedbackApplied: {
    RU: ["За работу с рекомендацией", "Спасибо за исправление по моей рекомендации."],
    EN: ["Using feedback", "Thanks for making that change based on my feedback."],
  },
  resumed: {
    RU: ["За возвращение к заданию", "Спасибо за возвращение к заданию. Теперь оно завершено."],
    EN: ["Returning to a task", "Thanks for coming back to finish the exercise."],
  },
  minimum: {
    RU: ["За выполнение плана", "К занятию готово всё, о чём мы договаривались."],
    EN: ["Completing the plan", "Everything we agreed on is ready for class."],
  },
} as const;

export type SupportCard = {
  id: string;
  lessonId: string;
  taskId: string;
  title: string;
  generation: number;
  batch?: string;
  lang: "RU" | "EN";
  allowExternal?: boolean;
  later: boolean;
  acceptedAt: number;
};
