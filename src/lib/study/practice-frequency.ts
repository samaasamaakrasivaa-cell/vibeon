import { isoDay } from "../time";

export const practiceModes = ["gentle", "daily", "often", "off"] as const;
export type PracticeMode = typeof practiceModes[number];
export function validPracticeMode(value: unknown): value is PracticeMode {
  return practiceModes.some(mode => value === mode);
}

export function practiceMode(notify: unknown, teacherId: string, studentId: string): PracticeMode {
  const saved = (notify as { practiceFrequencyV1?: { teacherId:string; studentId:string; mode:unknown } } | null)?.practiceFrequencyV1;
  return saved?.teacherId === teacherId && saved.studentId === studentId && validPracticeMode(saved.mode)
    ? saved.mode : "gentle";
}

export function withinPracticeLimit(mode: PracticeMode, impressions: readonly { at:number }[], now: number, tz: string) {
  if (mode === "off") return false;
  const recent = impressions.filter(i => i.at <= now && now - i.at < 7 * 86400000);
  const day = isoDay(new Date(now), tz);
  const count = recent.filter(i => isoDay(new Date(i.at), tz) === day).length;
  return count < (mode === "often" ? 3 : 1) && (mode !== "gentle" || recent.length < 2);
}
