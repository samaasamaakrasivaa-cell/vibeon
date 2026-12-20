import { fromZoned, isoDay, parseIsoDay } from "../time";

export function paymentDate(day: string, timezone: string) {
  const parts = parseIsoDay(day);
  const today = isoDay(new Date(), timezone);
  if (!parts || day < "1970-01-01" || day > today) return null;
  if (day === today) return undefined;
  const date = fromZoned(parts.y, parts.m, parts.d, 12, 0, timezone);
  return isoDay(date, timezone) === day && date.getTime() >= 0 ? date : null;
}
