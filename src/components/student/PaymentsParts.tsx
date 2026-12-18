"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { useT } from "@/lib/i18n/client";
import { reportLessonPayment, payMessage, requestPackFromTeacher } from "@/lib/billing/actions";

export function PaidButton({ id, className = "btn light sm" }: { id: string; className?: string }) {
  const { t } = useT();
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col items-start gap-2">
      <button type="button" className={className} disabled={pending} onClick={() => start(async () => {
        setErr(null);
        const result = await reportLessonPayment(id).catch(() => ({ ok: false as const, error: t("pl.err.net") }));
        if (result.ok) router.refresh();
        else setErr(result.error);
      })}>
        <Icon name="check" size="sm" />{t("pay.iPaid")}
      </button>
      {err && <span role="alert" className="small">{err}</span>}
    </div>
  );
}

/** Готовое сообщение преподавателю («Мне нужен чек», «Заморозить»). */
export function MessageButton({ label, text, className = "btn glass lg", icon, placeholder }: { label: string; text: string; placeholder?: string; className?: string; icon?: Parameters<typeof Icon>[0]["name"] }) {
  const { t, lang } = useT();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(text);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();
  return (
    <>
      <button className={className} onClick={() => { setOpen(true); setSent(false); setFailed(false); setV(text); }}>{icon && <Icon name={icon} size="sm" />}{label}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={label}>
        {sent ? <p className="alert ok">✓ {t("sts.reqSent")}</p> : (
          <>
            <p className="muted mt-0">{placeholder ? (lang === "ru" ? "Укажите сумму перевода и количество оплаченных занятий." : "Enter the amount paid and the number of lessons.") : t("sts.reqLead")}</p>
            {failed && <div role="alert" className="alert">{t("pl.err.net")}</div>}
            <textarea className="textarea" placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} aria-label={label} />
            <div className="actions"><button className="btn secondary" onClick={() => setOpen(false)}>{t("common.cancel")}</button>
              <button className="btn primary" disabled={pending || !v.trim()} onClick={() => start(async () => { setFailed(false); const r = await payMessage(v).catch(() => ({ ok: false })); if (r.ok) setSent(true); else setFailed(true); })}>{t("cls.send")}</button></div>
          </>
        )}
      </Dialog>
    </>
  );
}

export function RequestPack({ n, label, className = "btn primary sm" }: { n: number; label: string; className?: string }) {
  const { t } = useT();
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <span className="inline-flex flex-col gap-1">
      <button className={className} disabled={pending || sent} onClick={() => start(async () => { setErr(null); const r = await requestPackFromTeacher(n); if (!r.ok) setErr(r.error); else setSent(true); })}>{label}</button>
      {sent && <span role="status" className="small text-ok">{t("pay.packRequestSent")}</span>}
      {err && <span className="small text-bad">{err}</span>}
      {pending && <span className="small muted">{t("common.saving")}</span>}
    </span>
  );
}
