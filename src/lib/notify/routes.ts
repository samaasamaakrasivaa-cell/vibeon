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
