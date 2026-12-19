import { addDaysIso, parseIsoDay } from "./time";

export function dashboardWeekWindow(today: string, day?: string, allowFuture = false) {
  const selected = day && parseIsoDay(day) && addDaysIso(day, 0) === day && (day < addDaysIso(today, allowFuture ? 3660 : 7)) ? day : today;
  const daysBack = (Date.parse(today) - Date.parse(selected)) / 864e5;
  const start = daysBack !== 0 ? addDaysIso(today, -7 * Math.ceil(daysBack / 7)) : today;
  return { selected, start };
}
