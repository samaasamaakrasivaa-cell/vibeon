import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "../db";
import { notifyAward } from "../notify";
import { fromZoned, parseIsoDay } from "../time";
import { ICONS, METALS } from "./catalog";
import { getCatalog } from "./catalog-db";
import { isRu, translateTemplates } from "./translate";

const ordinary = z.object({
  kind: z.enum(["title", "cheer"]), key: z.string().min(1).nullable(),
  tplId: z.string().min(1).nullish(), name: z.string().trim().min(1), why: z.string(),
  icon: z.string(), color: z.string(), term: z.enum(["week", "month", "date", "forever"]),
  until: z.string().optional(), onMain: z.boolean(),
  operationId: z.string().uuid().optional(), telegramRequested: z.unknown(),
});
const explicit = ordinary.extend({ operationId: z.string().uuid(), telegramRequested: z.literal(true) }).strict();
const invalid = (error: string) => ({ ok: false as const, error });

export async function issueOrdinaryAward(teacherId: string, studentId: string, raw: unknown) {
  const parsed = ordinary.safeParse(raw);
  if (!parsed.success || !raw || typeof raw !== "object" || "supportId" in raw) return invalid("source");
  const x = parsed.data;
  if (!Object.hasOwn(ICONS, x.icon) || !Object.hasOwn(METALS, x.color)) return invalid("style");
  const { kind, icon, color, key } = x;
  const name = x.name.slice(0, 80), why = x.why.trim().slice(0, 500) || null;
  // Old forms had no confirmation id and automatically sent tg=true. Never opt them in.
  const telegramRequested = explicit.safeParse(raw).success;
  // Keep the full digest within the classroom action’s 60-character limit.
  const id = "award-" + createHash("sha256").update(JSON.stringify([teacherId, studentId, x.operationId ?? randomUUID()])).digest("base64url");
  const catalog = key ? await getCatalog() : [];
  const result = await db.$transaction(async tx => {
    const teacher = await tx.user.findFirst({
      where: { id: teacherId, role: "TEACHER", teacherProfile: { blockedAt: null } }, select: { timezone: true },
    });
    if (!teacher) return invalid("teacher");
    // Serialize confirmations for this card, including selection of the first pinned title.
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Student" WHERE id = ${studentId}
      AND "teacherId" = ${teacherId} AND status IN ('ACTIVE', 'INVITED') FOR UPDATE`;
    if (!rows.length) return invalid("student");
    if (await tx.award.findUnique({ where: { id }, select: { id: true } })) {
      return { ok: true as const, id, replayed: true as const };
    }
    if (key && (x.tplId || !catalog.some(c => c.key === key && c.kind === kind))) return invalid("source");
    let until: Date | null = null;
    if (kind === "title") {
      if (x.term === "week") until = new Date(Date.now() + 7 * 864e5);
      if (x.term === "month") until = new Date(Date.now() + 31 * 864e5);
      if (x.term === "date") {
        const d = parseIsoDay(x.until ?? "");
        if (!d) return invalid("date");
        until = fromZoned(d.y, d.m, d.d, 23, 59, teacher.timezone);
      }
    }
    const onMain = kind === "title" && x.onMain;
    const pinned = onMain && !(await tx.award.count({ where: {
      studentId, pinned: true, kind: "title", OR: [{ until: null }, { until: { gt: new Date() } }],
    } }));
    if (!key) {
      const own = await tx.awardTemplate.findFirst({ where: {
        teacherId, kind, ...(x.tplId ? { id: x.tplId } : { OR: [{ name }, { nameRu: name }, { nameEn: name }] }),
      } });
      if (x.tplId && !own) return invalid("source");
      const tpl = { icon, color, term: kind === "title" ? x.term : "forever",
        ...(isRu(name) ? { nameRu: name, whyRu: why } : { nameEn: name, whyEn: why }) };
      if (own) await tx.awardTemplate.update({ where: { id: own.id }, data: tpl });
      else await tx.awardTemplate.create({ data: { teacherId, kind, name, why, ...tpl } });
    }
    await tx.award.create({ data: { id, studentId, teacherId, kind, key, name, why, icon, color, onMain, pinned, until } });
    const delivery = await notifyAward({ awardId: id, telegramRequested }, tx);
    return { ok: true as const, id, replayed: false as const, ...delivery };
  });
  if (result.ok && !result.replayed && !key) void translateTemplates(teacherId);
  return result;
}
