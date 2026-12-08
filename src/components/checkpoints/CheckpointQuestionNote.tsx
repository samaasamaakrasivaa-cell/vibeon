"use client";

import { useState } from "react";
import { saveCheckpointQuestionNote } from "@/lib/checkpoints/actions";
import { useT } from "@/lib/i18n/client";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { useRun } from "../courses/useRun";

export function CheckpointQuestionNote({ id, itemId, note }: { id: string; itemId: string; note?: string }) {
  const { t } = useT();
  const { run, pending, error, setError } = useRun();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const label = t(note ? "st.checkpointEditFlag" : "pl.flag");
  const save = (value: string | null) => run(async () => {
    const result = await saveCheckpointQuestionNote(id, itemId, value);
    return result.ok ? { ok: true } : { ok: false, error: t("pl.flagFailed") };
  }, () => setOpen(false));

  return <>
    <button className={`plflag ${note ? "sent" : ""}`} type="button" aria-expanded={open} onClick={() => {
      setError(null);
      setText(note ?? "");
      setOpen(true);
    }}><Icon name="flagI" size="sm" />{label}</button>
    <Dialog open={open} title={label} locked={pending} onClose={() => setOpen(false)}>
      <label className="field">{t("st.checkpointFlagHelp")}
        <textarea className="input" rows={3} maxLength={1000} value={text} disabled={pending}
          onChange={event => setText(event.target.value)} />
      </label>
      {error && <p className="alert" role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2 justify-end mt-3">
        {note && <button className="btn secondary" type="button" disabled={pending}
          onClick={() => save(null)}>{t("pl.flagWithdraw")}</button>}
        <button className="btn primary" type="button" disabled={pending || !text.trim()}
          onClick={() => save(text)}>{t("common.save")}</button>
      </div>
    </Dialog>
  </>;
}
