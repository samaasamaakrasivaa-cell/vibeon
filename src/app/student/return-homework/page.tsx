import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { getT } from "@/lib/i18n/server";
import { resolvePlanLink } from "@/lib/study/planning";
import { recordPlanMetric } from "@/lib/study/plan-metrics";
import { db } from "@/lib/db";

export default async function ReturnHomework({ searchParams }: { searchParams: Promise<{ slot?: string; v?: string }> }) {
  const user = await requireUser("STUDENT");
  const q = await searchParams;
  const target = await resolvePlanLink(user.id, { slotId: q.slot ?? "", version: Number(q.v) });
  if (target?.status === "open") {
    await recordPlanMetric(db, user.id, "continue");
    redirect(target.href);
  }
  const en = (await getT()).lang === "en";
  return <section className="card">
    <h2>{target?.status === "done" ? en ? "Already completed" : "Задание уже выполнено" :
      en ? "This plan is no longer available" : "Этот план больше недоступен"}</h2>
    <Link href="/student#my-homework" className="btn primary">{en ? "My homework" : "Моя домашка"}</Link>
  </section>;
}
