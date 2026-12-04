import type { ReactNode } from "react";
import Link from "next/link";
import { Icon } from "./Icon";
import { getT } from "@/lib/i18n/server";

export async function DashboardWeek({ titleId, title, scheduleHref, previousHref, nextHref, todayHref, children }: {
  titleId: string;
  title: string;
  scheduleHref: string;
  previousHref?: string;
  nextHref?: string;
  todayHref?: string;
  children: ReactNode;
}) {
  const { t } = await getT();
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h3 id={titleId} className="m-0">{title}</h3>
        <div className="flex flex-wrap items-center gap-2">
          {todayHref && <Link href={todayHref} scroll={false} className="btn secondary sm">{t("dash.today")}</Link>}
          <Link href={scheduleHref} className="btn primary whitespace-nowrap"><Icon name="cal" size="sm" />{t("nav.schedule")}</Link>
        </div>
      </div>
      <nav className="dashboard-week" aria-labelledby={titleId}>
        {previousHref && <Link href={previousHref} scroll={false} className="dashboard-week-arrow" aria-label={t("sch.prev")} title={t("sch.prev")}>
          <Icon name="chevl" size="sm" />
        </Link>}
        <div className="dashboard-week-days">{children}</div>
        {nextHref && <Link href={nextHref} scroll={false} className="dashboard-week-arrow" aria-label={t("sch.next")} title={t("sch.next")}>
          <Icon name="right" size="sm" />
        </Link>}
      </nav>
    </>
  );
}
