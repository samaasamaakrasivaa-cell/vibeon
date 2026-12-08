"use client";

import { useState } from "react";
import { removeCheckpointAssignment } from "@/lib/checkpoints/actions";
import { checkpointStatus } from "@/lib/checkpoints/definition";
import { useT } from "@/lib/i18n/client";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { useRun } from "../courses/useRun";
import { TeacherTestHistoryRow } from "./TeacherTestHistoryRow";

const cancel = [checkpointStatus.assigned, "rm.cancelAssignment", "pl.checkpointCancelHelp"] as const;
const removal = {
  assigned: cancel,
  active: cancel,
  submitted: [checkpointStatus.review, "pl.checkpointRemoveSubmission", "pl.checkpointRemoveSubmissionHelp"],
  reviewed: [checkpointStatus.done, "pl.checkpointRemoveResult", "pl.checkpointRemoveResultHelp"],
} as const;

type Entry = Pick<React.ComponentProps<typeof TeacherTestHistoryRow>, "tone" | "status" | "formattedDate" | "result" | "action"> & {
  id: string;
  student: string;
  topic: string | null;
  assignedAt: Date;
  state: keyof typeof removal;
};

const normalize = (value: string) => value.toLowerCase().replace(/ё/g, "е");

export function CheckpointHistoryList({ entries }: { entries: Entry[] }) {
  const { t } = useT();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Entry | null>(null);
  const { run, pending, error, setError } = useRun();
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  const visible = entries.filter(entry => words.every(word => normalize(entry.student).includes(word)));
  const [expectedStatus, label, help] = removal[selected?.state ?? "assigned"];

  return <section className="card scroll-mt-24" id="checkpoint-history" aria-labelledby="checkpoint-history-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="m-0" id="checkpoint-history-title">{t("pl.assignmentHistory")}</h2>
      <input className="input ml-auto w-full sm:max-w-64" type="search" value={query} onChange={event => setQuery(event.target.value)}
        placeholder={t("pl.checkpointHistorySearch")} aria-label={t("pl.checkpointHistorySearch")} />
    </div>
    {visible.length ? <ul className="teacher-test-history mt-2">{visible.map(entry => {
      const rowLabel = t(removal[entry.state][1]);
      return <TeacherTestHistoryRow key={entry.id} name={entry.student} context={entry.topic || t("rt.sliceTest")}
        date={entry.assignedAt} formattedDate={entry.formattedDate} tone={entry.tone} status={entry.status}
        result={entry.result} action={entry.action}
        options={<button type="button" className="iconbtn" title={rowLabel} aria-label={`${rowLabel}: ${entry.student}`}
          onClick={() => { setError(null); setSelected(entry); }}><Icon name="close" size="sm" /></button>} />;
    })}</ul> : <p className="muted mt-2 mb-0" role="status">{t(entries.length ? "pl.checkpointHistoryNoMatch" : "pl.noCheckpointAssignments")}</p>}
    <Dialog open={selected !== null} onClose={() => setSelected(null)} title={t(label)} locked={pending}>
      {selected && <>
        <p><strong>{selected.student} · {selected.topic || t("rt.sliceTest")}</strong></p>
        <p>{t(help)}</p>
        {error && <p role="alert" className="text-[var(--bad)]">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn secondary" disabled={pending} onClick={() => setSelected(null)}>{t("common.cancel")}</button>
          <button type="button" className="btn danger" disabled={pending}
            onClick={() => run(() => removeCheckpointAssignment(selected.id, expectedStatus), () => setSelected(null))}>{t(label)}</button>
        </div>
      </>}
    </Dialog>
  </section>;
}
