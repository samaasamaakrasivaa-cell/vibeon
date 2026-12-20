"use client";
import Link from "next/link";
import { useEffect, useOptimistic, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { dismissTeacherNotification } from "@/lib/notify/actions";
import { markAllRead, openNotification, setNotificationDone } from "@/lib/teacher/actions";
import { useT } from "@/lib/i18n/client";
import { Icon } from "./Icon";

export type Note = { homework?: boolean; id: string; title: string; when: string; unread: boolean; done: boolean; link: string | null; action: string | null; expiresAt?: number };

const ACTION: Record<string, string> = { open_profile: "nt.open", reply: "nt.reply", check_screenshot: "nt.check", decide: "nt.decide", review: "nt.review", take: "nt.take" };

type Change = "read" | { id: string; done: boolean } | { dismiss: string };

export function NotificationList({ items, teacher = false }: { items: Note[]; teacher?: boolean }) {
  const { t } = useT();
  const router = useRouter();
  const [, start] = useTransition();
  const [dismissError, setDismissError] = useState(false);
  const [expiredThrough, setExpiredThrough] = useState(0);
  const [list, set] = useOptimistic(items, (cur, p: Change) => {
    if (p === "read") return cur.map((n) => ({ ...n, unread: false }));
    if ("dismiss" in p) return cur.filter((n) => n.id !== p.dismiss);
    return cur.map((n) => n.id === p.id ? { ...n, done: p.done, unread: false } : n);
  });
  const visible = list.filter((n) => !n.done || n.expiresAt === undefined || n.expiresAt > expiredThrough);
  const nextExpiry = Math.min(...visible.flatMap((n) => n.done && n.expiresAt !== undefined ? [n.expiresAt] : []));

  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    let timer: number | undefined;
    let refreshed = false;
    const check = () => {
      window.clearTimeout(timer);
      if (refreshed) return;
      const current = Date.now();
      if (current < nextExpiry) {
        timer = window.setTimeout(check, nextExpiry - current);
        return;
      }
      refreshed = true;
      setExpiredThrough(current);
      router.refresh();
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [nextExpiry, router]);

  function dismiss(id: string) {
    start(async () => {
      setDismissError(false);
      set({ dismiss: id });
      try {
        const result = await dismissTeacherNotification(id);
        setDismissError(!result.ok);
      } catch {
        setDismissError(true);
      }
    });
  }
  const unread = visible.filter((n) => n.unread).length;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h2 className="whitespace-nowrap">{t("dash.whatsNew")}</h2>
        {unread > 0 && (
          <button className="btn plain sm" onClick={() => start(async () => { set("read"); await markAllRead(); })}>{t("nt.markAll")}</button>
        )}
      </div>
      {dismissError && <p className="alert" role="alert">{t("adm.err.fail")}</p>}
      {visible.length === 0 ? <p className="hint m-0">{t("nt.empty")}</p> : (
        <div className={teacher ? "feed" : "flex flex-col gap-1"}>
          {visible.map((n) => (
            <div key={n.id} className={teacher ? `feed-row ${n.unread ? "unread" : ""} ${n.done ? "done" : ""}` : `nrow ${n.unread ? "unread" : ""} ${n.done ? "done" : ""}`}>
              <span className={teacher ? "feed-mark" : undefined}>
                {!n.homework && <input type="checkbox" className="check" checked={n.done} aria-label={t("nt.done")}
                  onChange={(e) => { const done = e.target.checked; start(async () => { set({ id: n.id, done }); await setNotificationDone(n.id, done); }); }} />}
              </span>
              <div className={teacher ? "feed-text" : "grow"}><div className="t font-semibold">{n.title}</div>{!teacher && <div className="small muted">{n.when}</div>}</div>
              {teacher && <span className="feed-when">{n.when}</span>}
              {n.link ? (
                <Link href={n.link} prefetch={n.link.startsWith("/student/return-homework?") ? false : undefined} onClick={() => { const viewOnly = !n.action || n.action === "open_profile" || n.action === "open"; start(async () => { set({ id: n.id, done: (!n.homework && viewOnly) || n.done }); await openNotification(n.id); }); }}
                  className={teacher ? "btn secondary sm feed-btn" : "nact small inline-flex items-center gap-1 font-semibold whitespace-nowrap text-accent"}>
                  {t((ACTION[n.action ?? ""] ?? "nt.open") as never)}{teacher ? "" : " "}{!teacher && <Icon name="right" size="sm" />}
                </Link>
              ) : teacher ? <span className="feed-btn" /> : null}
              {teacher && <button type="button" className="iconbtn feed-x" title={t("nt.dismiss")} aria-label={`${t("nt.dismiss")}: ${n.title}`} onClick={() => dismiss(n.id)}><Icon name="close" size="sm" /></button>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
