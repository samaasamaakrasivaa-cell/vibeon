"use client";

import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { checkpointRecommendationBreakdown, defaultGrammar, type CheckpointTaskReview, type GrammarPolicy, type Requirement } from "@/lib/checkpoints/language";
import type { ResponseEdit } from "@/lib/placement/ai-feedback";

export type ReviewChange = { task: CheckpointTaskReview; policy: GrammarPolicy };

export function CheckpointRequirements({ saved, edits, source, busy, onDirty, onSave, onUseScore }: {
  saved: ReviewChange; edits: ResponseEdit[]; source: string; busy: boolean;
  onDirty: (dirty: boolean) => void; onSave: (value: ReviewChange) => void;
  onUseScore: (max: number, score: number) => void;
}) {
  const { lang } = useT();
  const text = (ru: string, en: string) => lang === "ru" ? ru : en;
  const format = new Intl.NumberFormat(text("ru-RU", "en-GB"), { maximumFractionDigits: 2 }).format;
  const [change, setChange] = useState<ReviewChange>();
  const [open, setOpen] = useState<number>();
  const { task, policy } = change ?? saved;
  const { score, deduction, entries, unresolved, count } = checkpointRecommendationBreakdown(task, edits, source, policy);
  const invalid = task.requirements.some(row => !row.instruction.trim() || !row.explanation.trim() ||
    (row.status !== "missing" && !row.evidence.trim()) ||
    (row.status === "partial" && !(row.deduction > 0 && row.deduction < row.max && Number(row.deduction.toFixed(2)) === row.deduction)));
  function update(value?: ReviewChange) {
    setChange(value);
    onDirty(Boolean(value));
  }
  function edit(index: number, patch: Partial<Requirement>) {
    const requirements = task.requirements.map((row, i) => {
      if (i !== index) return row;
      const next = { ...row, ...patch };
      if (patch.status && patch.status !== row.status) {
        next.deduction = patch.status === "met" ? 0 : patch.status === "missing" ? row.max : Math.round(row.max * 50) / 100;
      }
      if (patch.instruction !== undefined && patch.instruction !== row.instruction) next.grammarTarget = undefined;
      return next;
    });
    const removed = requirements.reduce((sum, row) => sum + Math.round(row.deduction * 100), 0);
    const decisions = { ...policy.decisions };
    if (patch.status || patch.evidence !== undefined || patch.instruction !== undefined) {
      for (const entry of entries) {
        if (entry.overlap === task.requirements[index] && decisions[entry.index] === "covered") delete decisions[entry.index];
      }
    }
    update({ task: { ...task, requirements, score: (Math.round(task.max * 100) - removed) / 100 }, policy: { ...policy, decisions } });
  }
  const labels = { met: text("Выполнено", "Met"), partial: text("Частично", "Partial"), missing: text("Упущено", "Missing") };
  return <>
    <ul className="checkpoint-language-notes">
      {task.requirements.map((row, i) => <li key={i} className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`pill ${row.status === "met" ? "green" : row.status === "partial" ? "orange" : "red"}`}>{labels[row.status]}</span>
          <b className="small grow">{row.deduction > row.max || row.deduction < 0 ? "—" : format(row.max - row.deduction)} / {format(row.max)}
            {row.deduction > 0 && <> · −{format(row.deduction)}</>}</b>
          <button type="button" className="btn sm plain" disabled={busy} aria-expanded={open === i}
            onClick={() => setOpen(open === i ? undefined : i)}>
            {open === i ? text("Свернуть", "Collapse") : text("Изменить", "Edit")}
          </button>
        </div>
        {open === i ? <fieldset disabled={busy} className="grid gap-3 border-0 p-0 min-w-0">
          <div className="flex flex-wrap gap-2">
            {(["met", "partial", "missing"] as const).map(status => <button key={status} type="button"
              disabled={status === "partial" && row.max < 0.02} aria-pressed={status === row.status}
              className={`btn sm ${status === row.status ? "primary" : "secondary"}`} onClick={() => edit(i, { status })}>
              {labels[status]}
            </button>)}
          </div>
          {row.status === "partial" && <label className="field">{text("Снять баллов", "Deduct points")}
            <input className="input" type="number" step="0.01" min="0.01" max={(row.max - 0.01).toFixed(2)}
              defaultValue={row.deduction || ""} onChange={event => edit(i, { deduction: Number(event.target.value) })} />
          </label>}
          <label className="field">{text("Требование из условия", "Requirement from the prompt")}
            <textarea className="textarea" rows={2} maxLength={600} value={row.instruction}
              onChange={event => edit(i, { instruction: event.target.value })} />
          </label>
          <label className="field">{text("Точная цитата из ответа", "Exact response quote")}
            <textarea className="textarea" rows={2} maxLength={800} value={row.evidence}
              placeholder={row.status === "missing" ? text("Необязательно", "Optional") : text("Вставьте фрагмент ответа", "Paste a response excerpt")}
              onChange={event => edit(i, { evidence: event.target.value })} />
          </label>
          <label className="field">{text("Обоснование", "Explanation")}
            <textarea className="textarea" rows={3} maxLength={800} value={row.explanation}
              onChange={event => edit(i, { explanation: event.target.value })} />
          </label>
          {change && <button type="button" className="btn primary sm justify-self-start" disabled={invalid} onClick={() => onSave(change)}>
            {text("Сохранить правки", "Save changes")}
          </button>}
        </fieldset> : <>
          <p className="m-0"><strong>{text("Требование", "Requirement")}</strong> · {row.instruction}</p>
          {row.evidence && <blockquote className="m-0">{row.evidence}</blockquote>}
          <p className="m-0 small">{row.explanation}</p>
        </>}
      </li>)}
    </ul>
    <div className="grid gap-3 min-w-0 rounded-xl p-3 bg-[var(--surface2)]">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <strong>{text("Выполнение задания", "Task fulfillment")}</strong>
        <b>{format(task.score)} / {format(task.max)}</b>
      </div>
      <div className="flex flex-wrap justify-between items-center gap-2">
        <strong>{text("Грамматика", "Grammar")} · {text("учтено", "counted")} {count}</strong>
        <b>{deduction > 0 ? "−" : ""}{format(deduction)}</b>
      </div>
      {entries.length > 0 ? <>
        <label className="field">{text("Вычет за ошибку от максимума", "Deduction per error as a share of the maximum")}
          <select className="input" value={policy.rate} disabled={busy}
            onChange={event => update({ task, policy: { ...policy, rate: Number(event.target.value) as GrammarPolicy["rate"] } })}>
            <option value="0">{text("Без вычета", "No deduction")}</option>
            {[2, defaultGrammar.rate, 10].map(rate => <option key={rate} value={rate}>{rate}%</option>)}
          </select>
        </label>
        <p className="muted small m-0">{text("Суммарно до 20% максимума. Снятые пометки и советы исключены. Отметьте повторы и ошибки, уже учтённые в требованиях.", "Capped at 20%. Dismissed notes and suggestions are excluded. Flag repeats or issues already counted in requirements.")}</p>
        {policy.rate > 0 && entries.map(({ index, edit, decision, overlap }) => <label key={index} className="field">
          <span>{edit.original} → <b>{edit.corrected}</b></span>
          {overlap && <span className="small muted">{text("Сверьте с требованием", "Check against")} · {overlap.instruction}</span>}
          <select className="input" disabled={busy} value={decision ?? ""} onChange={event => update({ task,
            policy: { ...policy, decisions: { ...policy.decisions, [index]: event.target.value as GrammarPolicy["decisions"][number] } } })}>
            <option value="" disabled>{text("Уже учтено в требовании?", "Already counted?")}</option>
            <option value="count">{text("Учесть отдельно", "Count separately")}</option>
            <option value="covered">{text("Уже учтено в задании", "Already counted in task")}</option>
            <option value="repeat">{text("Повтор ошибки", "Repeated error")}</option>
            <option value="ignore">{text("Без вычета", "No deduction")}</option>
          </select>
        </label>)}
      </> : <p className="small muted m-0">{text("Нет подтверждённых грамматических ошибок.", "No confirmed grammar errors.")}</p>}
      <div className="flex flex-wrap gap-3 items-center justify-between" aria-live="polite">
        {invalid ? <span role="alert">{text("Заполните требования, цитаты и комментарии. Частичный вычет должен быть больше нуля и меньше максимума.", "Complete the fields and enter a deduction between zero and the maximum.")}</span>
          : unresolved ? <span role="status">{text("Уточните, какие ошибки уже учтены в задании.", "Resolve possible double deductions first.")}</span>
          : <strong>{text("Рекомендованный балл", "Recommended score")} · {format(score)} / {format(task.max)}</strong>}
        {change ? <div className="flex flex-wrap gap-2">
          <button type="button" className="btn sm primary" disabled={busy || invalid} onClick={() => onSave(change)}>{text("Сохранить правки", "Save changes")}</button>
          <button type="button" className="btn sm secondary" disabled={busy} onClick={() => { update(); setOpen(undefined); }}>{text("Отменить правки", "Discard changes")}</button>
        </div> : <button type="button" className="btn secondary sm" disabled={busy || unresolved || invalid} onClick={() => onUseScore(task.max, score)}>
          {text("Подставить в поля оценки", "Fill in score fields")}
        </button>}
      </div>
    </div>
  </>;
}
