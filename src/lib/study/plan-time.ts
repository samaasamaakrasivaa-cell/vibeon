import { addDaysIso, isoDay, minutesOfDay } from "../time";
import { localInterval, overlaps, type BusyInterval } from "./weekly-plan";

export type PlanTime = { date: string; startMin: number; durMin: number };
export const clock = (min: number) => String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");

export function validTime(x: PlanTime) {
  return typeof x?.date === "string" && /^\d{4}-\d\d-\d\d$/.test(x.date) && x.date < "9999" && addDaysIso(x.date, 0) === x.date &&
    Number.isInteger(x.startMin) && x.startMin >= 0 && x.startMin % 5 === 0 &&
    Number.isInteger(x.durMin) && x.durMin >= 5 && x.durMin <= 240 && x.durMin % 5 === 0 &&
    x.startMin + x.durMin <= 1440;
}

// A calendar block needs both wall clocks to agree with the elapsed duration across DST.
export function freeTime(x: PlanTime, tz: string, now: number, busy: BusyInterval[]) {
  if (!validTime(x)) return false;
  const period = localInterval(x.date, x.startMin, x.durMin, tz);
  const start = new Date(period.start), last = new Date(period.end - 60000);
  return period.start > now && isoDay(start, tz) === x.date && minutesOfDay(start, tz) === x.startMin &&
    isoDay(last, tz) === x.date && minutesOfDay(last, tz) === x.startMin + x.durMin - 1 &&
    !busy.some(b => overlaps(period, b));
}

export function firstFree(x: PlanTime, tz: string, now: number, busy: BusyInterval[], until = 1440) {
  for (let m = x.startMin; m + x.durMin <= until; m += 5) {
    const candidate = { ...x, startMin: m };
    if (freeTime(candidate, tz, now, busy)) return candidate;
  }
  return null;
}
