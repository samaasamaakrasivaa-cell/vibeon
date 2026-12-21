import { remainingStep, type StepInfo } from "../homework-progress";
import { lockedFormat, priorities } from "../homework-priority";
import { isoDay } from "../time";
import { canPlanStep } from "./homework-target";

const minute = 60_000;

export const sessionPracticeLimits = {
  waitingFrom: 30 * minute,
  waitingUntil: 5 * minute,
  returnBefore: 2 * minute,
  sessionSignalAge: minute,
  maxChoices: 3,
  dailyOffers: 3,
  offerInterval: 15 * minute,
  helpHistory: 14 * 24 * 60 * minute,
  helpDelay: 24 * 60 * minute,
};

export function waitingPracticeLimit(startsAt: number, now: number): 0 | 2 | 4 {
  const remaining = startsAt - now;
  if (remaining < sessionPracticeLimits.waitingUntil || remaining > sessionPracticeLimits.waitingFrom) return 0;
  return remaining < 10 * minute ? 2 : 4;
}

export function recentSessionEnd(endedAt: number, now: number) {
  const age = now - endedAt;
  return age >= 0 && age <= sessionPracticeLimits.sessionSignalAge;
}

type Candidate = {
  key: string;
  step: StepInfo;
  options: unknown;
  category?: string | null;
  hasFeedback?: boolean;
  closesRequiredWork?: boolean;
  dueAt?: number | null;
};

const excluded = new Set(["essay", "record", "speak", "dictation"]);

function candidateItems(candidate: Candidate, limit: 2 | 4) {
  const { step, options, category, hasFeedback } = candidate;
  const settings = options as { limitSec?: number; aiMins?: number } | null;
  if (excluded.has(step.type) || !canPlanStep(step, options) || lockedFormat(options, category) ||
      settings?.limitSec || settings?.aiMins || !remainingStep(step)) return null;

  const rules = step.requirements;
  if (!rules?.modes.quiet.allowed || rules.context !== "task") return null;
  if (step.action === "check" || step.action === "submit") return [];
  if (step.action === "revise") return hasFeedback && step.count > 0 && step.count <= limit ? [] : null;
  if (step.action !== "fill" || !rules.modes.short.allowed || !rules.shortItems.length) return null;
  return rules.shortItems.slice(0, limit);
}

export function practiceChoices<T extends Candidate>(candidates: readonly T[], limit: 2 | 4, excludedKeys: ReadonlySet<string>) {
  const options = candidates.flatMap(candidate => {
    if (excludedKeys.has(candidate.key)) return [];
    const items = candidateItems(candidate, limit);
    return items ? [{ ...candidate, items }] : [];
  });
  const shortRemainder = (step: StepInfo) => step.filled > 0 && step.missing.length > 0 && step.missing.length <= 2;
  options.sort((a, b) =>
    priorities.indexOf(a.step.priority ?? "essential") - priorities.indexOf(b.step.priority ?? "essential") ||
    Number(shortRemainder(b.step)) - Number(shortRemainder(a.step)) ||
    Number(!!b.closesRequiredWork) - Number(!!a.closesRequiredWork) ||
    Number(!!b.items.length) - Number(!!a.items.length) ||
    a.step.missing.length - b.step.missing.length ||
    (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) ||
    (a.key === b.key ? 0 : a.key < b.key ? -1 : 1)
  );
  const seen = new Set<string>();
  const choices = [];
  for (const option of options) {
    if (seen.has(option.key)) continue;
    seen.add(option.key);
    choices.push(option);
    if (choices.length === sessionPracticeLimits.maxChoices) break;
  }
  return choices;
}

export type PracticeDeferrals = {
  version: string;
  timeZone: string;
  days: number[];
  helpShownAt?: number;
};

function activeDeferrals(history: PracticeDeferrals | undefined, version: string, now: number) {
  if (!history || history.version !== version) return undefined;
  const cutoff = now - sessionPracticeLimits.helpHistory;
  const days = history.days.filter(at => at >= cutoff && at <= now);
  const helpShownAt = history.helpShownAt !== undefined && history.helpShownAt >= cutoff && history.helpShownAt <= now
    ? history.helpShownAt
    : undefined;
  return days.length || helpShownAt !== undefined ? { ...history, days, helpShownAt } : undefined;
}

/** Record only after a replacement was successfully chosen. Keep one calendar zone
 * for the active history so a settings change alone cannot create a new day. */
export function addPracticeDeferral(history: PracticeDeferrals | undefined, version: string, timeZone: string, now: number): PracticeDeferrals {
  const prior = activeDeferrals(history, version, now);
  if (!prior) return { version, timeZone, days: [now] };
  const day = isoDay(new Date(now), prior.timeZone);
  if (prior.days.some(at => isoDay(new Date(at), prior.timeZone) === day)) return prior;
  return { ...prior, days: [...prior.days, now].slice(-2) };
}

export function canOfferPracticeHelp(history: PracticeDeferrals | undefined, version: string, now: number) {
  const active = activeDeferrals(history, version, now);
  if (!active || active.days.length < 2 || active.helpShownAt !== undefined) return false;
  const last = active.days.at(-1)!;
  return now - last >= sessionPracticeLimits.helpDelay &&
    isoDay(new Date(last), active.timeZone) !== isoDay(new Date(now), active.timeZone);
}

export type PracticeOccasion = {
  key: string;
  reason: "sessionEnded" | "waiting" | "homeworkCompleted";
  validUntil: number;
};

type PracticeImpression = { key: string; at: number; visibleUntil: number };
const reasonOrder = { sessionEnded: 0, waiting: 1, homeworkCompleted: 2 } as const;

export function nextPracticeOccasion({
  occasions, impressions, now, timeZone, nextLessonAt,
}: {
  occasions: readonly PracticeOccasion[];
  impressions: readonly PracticeImpression[];
  now: number;
  timeZone: string;
  nextLessonAt: number | null;
}) {
  if (nextLessonAt !== null && nextLessonAt - now < sessionPracticeLimits.waitingUntil) return null;
  if (impressions.some(seen => seen.visibleUntil >= now ||
     (seen.at <= now && now - seen.at < sessionPracticeLimits.offerInterval))) return null;

  const day = isoDay(new Date(now), timeZone);
  const today = impressions.filter(seen => seen.at <= now && isoDay(new Date(seen.at), timeZone) === day);
  if (today.length >= sessionPracticeLimits.dailyOffers) return null;

  return occasions.filter(occasion => occasion.validUntil >= now && !impressions.some(seen => seen.key === occasion.key))
    .sort((a, b) => reasonOrder[a.reason] - reasonOrder[b.reason] ||
      a.validUntil - b.validUntil || (a.key === b.key ? 0 : a.key < b.key ? -1 : 1))[0] ?? null;
}

type HomeworkCompletion = {
  essentialReady: boolean;
  remainingAll: number;
  skipped: number;
  needs: number;
};

/** The caller supplies authoritative snapshots of the same issued work around
 * a committed learner action. A draft, reclassification or reload isn't a trigger. */
export function practiceAfterHomework(
  before: HomeworkCompletion,
  after: HomeworkCompletion,
  action: "autoSave" | "submit" | "other",
  fromPractice: boolean,
): "ready" | "sent" | "minimum" | null {
  if (fromPractice || action === "other" || after.skipped > 0) return null;
  const minimum = !before.essentialReady && after.essentialReady;
  const sent = action === "submit" && after.needs > before.needs && (after.essentialReady || after.remainingAll === 0);
  if (sent) return "sent";
  if (!minimum || after.needs > 0) return null;
  return after.remainingAll === 0 ? "ready" : "minimum";
}
