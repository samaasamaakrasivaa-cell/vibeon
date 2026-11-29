"use client";
import { createContext, useContext, useState, type ReactNode } from "react";
import { useT } from "@/lib/i18n/client";
import { flagItem, withdrawFlag } from "@/lib/placement/bank-actions";
import { Icon } from "../Icon";

const Flags = createContext<{ ids: string[]; update: (id: string, flagged: boolean) => void } | null>(null);
const flagKey = (itemId: string, qid?: string | null) => JSON.stringify([itemId, qid ?? null]);

export function ReviewFlags({ initial, children }: { initial: { itemId: string; qid: string | null }[]; children: ReactNode }) {
  const [ids, setIds] = useState(() => initial.map(({ itemId, qid }) => flagKey(itemId, qid)));
  return <Flags.Provider value={{ ids, update: (id, flagged) => setIds((previous) => flagged
    ? [...previous.filter((current) => current !== id), id] : previous.filter((current) => current !== id)) }}>
    {children}
  </Flags.Provider>;
}

/** «Указать на ошибку»: учитель отмечает задание (qid — конкретный вопрос текста), владелец банка видит пометки во вкладке «Указали на ошибку». */
export function Flag({ itemId, qid, attempt, small }: { itemId: string; qid?: string; attempt?: string; small?: boolean }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [local, setLocal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const flags = useContext(Flags);
  const key = flagKey(itemId, qid);
  const sent = flags ? flags.ids.includes(key) : local;
  const submit = async (flagged: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const result = await (flagged ? flagItem(itemId, note, qid, attempt) : withdrawFlag(itemId, qid ?? null, attempt ?? null));
      if (!result.ok) throw new Error(result.error);
      if (flags) flags.update(key, flagged);
      else setLocal(flagged);
      setOpen(false);
      setNote("");
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="plflagwrap">
      <button type="button" className={`plflag ${sent ? "sent" : ""} ${small ? "sm" : ""}`} aria-expanded={sent ? undefined : open}
        title={t(sent ? "pl.flagWithdraw" : "pl.flag")} aria-label={t(sent ? "pl.flagWithdraw" : "pl.flag")}
        disabled={busy} onClick={() => sent ? void submit(false) : setOpen(!open)}>
        <Icon name={sent ? "check" : "flagI"} size="sm" />{!small && <span className="plflag-t">{t(sent ? "pl.flagWithdraw" : "pl.flag")}</span>}
      </button>
      {error && <span className="small text-bad block" role="alert">{t("pl.flagFailed")}</span>}
      {open && (
        <div className="plflagbox">
          <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("pl.flagPh")} />
          <div className="flex gap-2 justify-end"><button type="button" className="btn plain sm" onClick={() => setOpen(false)}>{t("common.cancel")}</button><button type="button" className="btn primary sm" disabled={busy} onClick={() => void submit(true)}>{t("pl.flagSend")}</button></div>
        </div>
      )}
    </div>
  );
}

