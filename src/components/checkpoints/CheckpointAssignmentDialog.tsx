"use client";

import { useEffect, useId, useState } from "react";
import { Dialog } from "@/components/Dialog";
import { checkpointDefaultDueDate } from "@/lib/checkpoints/actions";
import { checkpointAssignmentSettings, checkpointPassPercent, type CheckpointAssignmentSettings } from "@/lib/checkpoints/settings";
import { useT } from "@/lib/i18n/client";

export type AssignmentChoice = { id: string; label: string; detail?: string };

export function CheckpointAssignmentDialog({ mode, title, choices, fixedStudentId, pending, error, match, onChange, onClose, onAssign }: {
  mode: "student" | "template"; title?: string; choices: AssignmentChoice[]; fixedStudentId?: string;
  pending: boolean; error: string;
  match?: (id: string, query: string) => boolean;
  onChange: () => void; onClose: () => void; onAssign: (id: string, settings: CheckpointAssignmentSettings) => void;
}) {
  const { t } = useT();
  const [query, setQuery] = useState("");
  const [choiceId, setChoiceId] = useState("");
  const [defaultDate, setDefaultDate] = useState<{ studentId: string; dueDate: string | null; failed?: boolean }>();
  const [manualDate, setManualDate] = useState<string>();
  const [usePassPercent, setUsePassPercent] = useState(false);
  const [percent, setPercent] = useState(String(checkpointPassPercent));
  const selectId = useId();
  const student = mode === "student";
  const chooseRecipient = student && !fixedStudentId;
  const name = student ? "Назначить тест" : t("stl.testChooseCheckpoint");
  const normalized = query.trim().toLocaleLowerCase();
  const visible = choices.filter(choice => match ? match(choice.id, query) : choice.label.toLocaleLowerCase().includes(normalized));
  const choice = visible.find(item => item.id === choiceId);
  const recipient = fixedStudentId ?? (student ? choice?.id : undefined);
  const target = student ? recipient : choice?.id;
  const initial = defaultDate?.studentId === recipient ? defaultDate : undefined;
  const dueDate = manualDate ?? initial?.dueDate ?? "";
  const waiting = !!recipient && !initial;
  const settings = checkpointAssignmentSettings.safeParse({
    dueDate: dueDate || null,
    passPercent: usePassPercent ? Number(percent) : null,
  });

  function selectRecipient() {
    if (!chooseRecipient) return;
    setManualDate(undefined);
    setDefaultDate(undefined);
  }

  useEffect(() => {
    if (!recipient) return;
    let active = true;
    checkpointDefaultDueDate(recipient).then(result => {
      if (active) setDefaultDate({ studentId: recipient, dueDate: result.dueDate ?? null, failed: !!result.error });
    }).catch(() => {
      if (active) setDefaultDate({ studentId: recipient, dueDate: null, failed: true });
    });
    return () => { active = false; };
  }, [recipient]);

  return <Dialog open title={name} locked={pending} onClose={onClose}>
    <form className="flex flex-col gap-3" onSubmit={event => {
      event.preventDefault();
      if (target && settings.success && !waiting && !pending) onAssign(target, settings.data);
    }}>
      {title && <p className="m-0 [overflow-wrap:anywhere]">{title}</p>}
      {chooseRecipient && !choices.length && <p className="muted m-0">Нет активных учеников.</p>}
      {(!student || (chooseRecipient && choices.length > 0)) && <>
        <label className="field">{student ? "Поиск ученика" : "Поиск среза"}
          <input className="input" type="search" value={query} disabled={pending}
            onChange={event => {
              setQuery(event.target.value); setChoiceId(""); selectRecipient(); onChange();
            }} />
        </label>
        <div className="field">
          <label htmlFor={selectId}>{student ? "Ученик" : "Сохранённый срез"}</label>
          <select id={selectId} className="select" value={choiceId} disabled={pending} required
            onChange={event => {
              setChoiceId(event.target.value); selectRecipient(); onChange();
            }}>
            <option value="">{student ? "Выберите ученика" : "Выберите срез"}</option>
            {visible.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
          </select>
        </div>
        {!visible.length && <p className="muted small m-0">{student ? "Ученики не найдены." : "Срезы не найдены."}</p>}
        {choice?.detail && <p className="muted small m-0 [overflow-wrap:anywhere]">{choice.detail}</p>}
      </>}
      {target && <>
        <label className="field">{t("pl.checkpointDueDate")}
          <input className="input" type="date" disabled={pending} value={dueDate}
            onChange={event => { setManualDate(event.target.value); onChange(); }} />
        </label>
        <p className="muted small m-0" role="status">{t(waiting ? "pl.checkpointDueLoading" : initial?.failed
          ? "pl.checkpointDueUnavailable" : initial?.dueDate ? "pl.checkpointDueDefault" : "pl.checkpointDueNoLesson")}</p>
        <label className="flex gap-2 items-center">
          <input type="checkbox" checked={usePassPercent} disabled={pending}
            onChange={event => { setUsePassPercent(event.target.checked); onChange(); }} />
          {t("pl.checkpointSetPass")}
        </label>
        {usePassPercent && <>
          <label className="flex flex-wrap items-center gap-2">
            {t("pl.checkpointPassPercent")}
            <span className="inline-flex items-center gap-2">
              <input className="input max-w-24" type="number" min={1} max={100} step={1} required disabled={pending} value={percent}
                onChange={event => { setPercent(event.target.value); onChange(); }} />
              <span>%</span>
            </span>
          </label>
          <p className="muted small m-0">{t("pl.checkpointPassHelp")}</p>
        </>}
      </>}
      {error && <p className="alert m-0" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn secondary" disabled={pending} onClick={onClose}>Отмена</button>
        <button type="submit" className="btn primary" disabled={pending || waiting || !target || !settings.success}>
          {pending ? "Назначаем…" : "Назначить"}
        </button>
      </div>
    </form>
  </Dialog>;
}
