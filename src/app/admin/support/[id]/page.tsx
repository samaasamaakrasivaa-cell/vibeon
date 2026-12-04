import Link from "next/link";
import { notFound } from "next/navigation";
import { getT } from "@/lib/i18n/server";
import { requireAdmin } from "@/lib/admin/access";
import { db } from "@/lib/db";
import { supportHistory } from "@/lib/chat/history";
import { SupportChat } from "@/components/admin/SupportChat";

/** Переписка с одним учителем: читаем и отвечаем; ответ придёт ему уведомлением. */
export default async function AdminSupportThread({ params }: { params: Promise<{ id: string }> }) {
  const { t } = await getT();
  const me = await requireAdmin();
  const { id } = await params;
  const u = await db.user.findUnique({ where: { id }, select: { name: true, lastName: true, email: true, role: true } });
  if (!u) notFound();
  const msgs = await supportHistory(id);
  const name = [u.name, u.lastName].filter(Boolean).join(" ");
  return (
    <div className="page" style={{ maxWidth: 860 }}>
      <Link href="/admin/support" className="alink small">← {t("nav.support")}</Link>
      <div className="mb-4 mt-2 flex flex-wrap items-center gap-3">
        <h1 className="m-0 grow">{name}</h1>
        {u.role === "TEACHER" && <Link href={`/admin/teachers/${id}`} className="btn secondary sm">{t("sp.profile")}</Link>}
      </div>
      <section className="card">
        <SupportChat key={id} to={id} empty={t("sp.none")} initial={msgs} timezone={me.timezone} correspondent={name} />
      </section>
    </div>
  );
}
