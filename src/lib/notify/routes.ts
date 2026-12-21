import "server-only";
import type { User } from "@prisma/client";
import { catOf, settingsOf } from "./settings";
import { tgEnabled } from "./telegram";

/** Начало тихих часов → когда можно отправить (по времени пользователя). */
function notBefore(now: Date, tz: string, quiet: [number, number] | null) {
  if (!quiet || quiet[0] === quiet[1]) return now;
  const [hs, ms] = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: tz }).format(now).split(":");
  const h = Number(hs) % 24;
  const [a, b] = quiet;
  const inQuiet = a < b ? h >= a && h < b : h >= a || h < b;
  if (!inQuiet) return now;
  const wait = ((b - h + 24) % 24) * 3600e3 - Number(ms) * 60e3 - now.getUTCSeconds() * 1e3;
  return new Date(now.getTime() + Math.max(0, wait));
}

/** Shared routing for regular notices and transactional personal study reminders. */
export function deliveryRoutes(user: Pick<User, "role" | "notify" | "timezone" | "email" | "telegramChatId">,
  kind: string, now: Date, quiet?: [number, number]) {
  const st = settingsOf(user.role, user.notify);
  const cat = catOf(kind);
  const when = new Date(Math.max(notBefore(now, user.timezone, st.quiet).getTime(), notBefore(now, user.timezone, quiet ?? null).getTime()));
  const rows: { channel: string; to: string; notBefore: Date }[] = [];
  if (st.tg[cat] && user.telegramChatId && tgEnabled()) rows.push({ channel: "telegram", to: user.telegramChatId, notBefore: when });
  if (st.email[cat] && user.email) rows.push({ channel: "email", to: user.email, notBefore: when });
  return rows;
}

// Resolve the intersection on the real timeline. Local hours may be repeated
// or skipped at a DST change, and two overlapping quiet periods can cross midnight.
export function allowedAt(now: Date, timezone: string, quiet: [number, number] | null, award: boolean) {
  const format = new Intl.DateTimeFormat("en-GB", { hour:"2-digit", hourCycle:"h23", timeZone: timezone });
  const blocked = (hour: number, [start, end]: [number, number]) =>
    start < end ? hour >= start && hour < end : start !== end && (hour >= start || hour < end);
  if (quiet && !quiet.every(h => Number.isInteger(h) && h >= 0 && h < 24)) return;
  let at = +now;
  for (let i = 0; i <= 26 * 60; i++) {
    const hour = Number(format.format(at));
    if ((!quiet || !blocked(hour, quiet)) && (!award || !blocked(hour, [22, 9]))) return new Date(at);
    at = (Math.floor(at / 60000) + 1) * 60000;
  }
}
