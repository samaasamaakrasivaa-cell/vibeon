"use client";

import { useId, useState } from "react";
import { Icon } from "../Icon";

export function WritingExerciseComment({ saved, initialText, onSend, disabled, open, onOpen }: {
  saved?: string;
  initialText?: string;
  onSend: (text: string) => Promise<boolean>;
  disabled: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const comment = draft ?? saved ?? initialText ?? "";
  return <>
    <button className="btn plain sm" type="button" aria-expanded={open} aria-controls={open ? id : undefined}
      disabled={disabled} onClick={() => onOpen(!open)}><Icon name="msg" size="sm" />Комментарий</button>
    {open && <form id={id} className="w-full min-w-0 rounded-2xl bg-surface2 p-3" onSubmit={async (event) => {
      event.preventDefault();
      if (comment.trim() && await onSend(comment.trim())) {
        setDraft(undefined);
        onOpen(false);
      }
    }}>
      <label className="small font-semibold" htmlFor={`${id}-text`}>Комментарий к упражнению</label>
      <textarea className="textarea mt-1.5 w-full" id={`${id}-text`} rows={3} maxLength={1200} required autoFocus
        value={comment} disabled={disabled} onChange={(event) => setDraft(event.target.value)} />
      <button className="btn primary sm mt-2" type="submit" disabled={disabled || !comment.trim() || comment.trim() === saved}>
        Отправить комментарий
      </button>
    </form>}
  </>;
}
