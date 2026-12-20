import { pluralForm } from "@/lib/i18n/dict";
import Link from "next/link";
import type { financeData } from "@/lib/billing/finance";
import { rub } from "@/lib/teacher/data";
import { Icon } from "../Icon";

type Rows = Awaited<ReturnType<typeof financeData>>["waitingBy"];

export function WaitingSummary({ rows, lang, tz }: { rows: Rows; lang: "ru" | "en"; tz: string }) {
  const ru = lang === "ru";
  const fmt = new Intl.DateTimeFormat(ru ? "ru-RU" : "en-GB", {
    timeZone: tz, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
  const date = (d: Date) => fmt.format(d);
  const missing = ru ? "Уточнить цену" : "Price needed";
  const categories = [false, true].map(pack => {
    const people = rows.flatMap(r => {
      const lines = [
        ...(pack ? [] : r.items.map(l => ({
          id: l.id, amount: l.amount, unknown: l.missingPrice, proof: false,
          text: [date(l.startsAt), l.group?.title, l.later && (ru ? "Оплатит позже" : "Pay later")].filter(Boolean).join(" · "),
        }))),
        ...r.invoices.filter(i => (i.kind === "pack") === pack).map(i => ({
          id: i.id, amount: i.amount, unknown: false, proof: i.proof,
          text: i.dates.length ? i.dates.map(date).join(", ") : i.title || (ru ? "Счёт" : "Invoice"),
        })),
      ];
      return lines.length ? [{ ...r, lines, total: lines.reduce((a, l) => a + l.amount, 0) }] : [];
    }).sort((a, b) => b.total - a.total);
    return { pack, people, total: people.reduce((a, r) => a + r.total, 0),
      title: pack ? (ru ? "За новые абонементы" : "New packs") : (ru ? "За проведённые занятия" : "Completed lessons") };
  });
  return (
    <details className="group rounded-2xl p-4" style={{ background: "var(--fill)" }}>
      <summary className="flex cursor-pointer items-center gap-2 list-none">
        <Icon name="hourglass" size="sm" />
        <span className="grow">
          <b>{ru ? "Ждём оплаты" : "Awaiting payment"}</b>
          <span className="small muted block sm:inline sm:ml-2">{ru ? "Сейчас" : "Now"} · {rows.length} {ru ? pluralForm("ru", rows.length, ["ученик", "ученика", "учеников"]) : rows.length === 1 ? "student" : "students"}</span>
        </span>
        <b className="whitespace-nowrap">{rub(categories.reduce((a, c) => a + c.total, 0), lang)}</b>
        <span className="group-open:rotate-180"><Icon name="chevd" size="sm" /></span>
      </summary>
      {categories.map(c => (
        <section key={c.title} className="mt-4 rounded-xl p-3" style={{ background: "var(--surface)" }}>
          <div className="flex items-baseline justify-between gap-2" style={{ color: c.pack ? "var(--violet)" : "var(--accent)" }}>
            <b>{c.title}</b><b className="whitespace-nowrap">{rub(c.total, lang)}</b>
          </div>
          {c.people.map(p => (
            <details key={p.id} className="mt-3">
              <summary className="cursor-pointer">
                <b className="float-right ml-2">{p.total ? rub(p.total, lang) : missing}</b>
                <span className="break-words">{p.name}</span>
                {p.archived && <span className="small muted"> · {ru ? "Архив" : "Archived"}</span>}
                {p.lines.some(l => l.proof) && <span className="pill orange ml-2">{ru ? "На проверке" : "Under review"}</span>}
              </summary>
              <div className="pl-4 small">
                {p.lines.map(l => <div key={l.id} className="my-2 flex flex-wrap justify-between gap-1">
                  <span className="muted">{l.text}{l.proof && (ru ? " · На проверке" : " · Under review")}</span>
                  <b>{l.unknown ? missing : rub(l.amount, lang)}</b>
                </div>)}
                <Link className="alink" href={`/teacher/students/${p.id}`}>{ru ? "Карточка ученика" : "Student profile"} →</Link>
              </div>
            </details>
          ))}
        </section>
      ))}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="small muted">{rows.some(r => r.invoices.some(i => i.proof)) && (ru ? "Оплаты на проверке входят в итог до подтверждения." : "Reported payments are included until confirmed.")}</span>
        <Link href="?tab=check" className="btn tinted sm">{ru ? "К оплатам" : "Payments"} →</Link>
      </div>
    </details>
  );
}
