"use client";

import { contentScore, type Quality } from "@/lib/checkpoints/master";
import { useState } from "react";
import { RequirementTip } from "./RequirementTip";
import { useT } from "@/lib/i18n/client";
import { languageLabels, checkpointRecommendationBreakdown, defaultGrammar, type CheckpointTaskReview, type GrammarPolicy, type Requirement } from "@/lib/checkpoints/language";
import type { ResponseEdit } from "@/lib/placement/ai-feedback";

export type ReviewChange = { task: CheckpointTaskReview; policy: GrammarPolicy };

export function CheckpointRequirements({ saved, edits, source, speech, busy, onDirty, onSave, onUseScore }: {
  saved: ReviewChange; edits: ResponseEdit[]; source: string; speech: boolean; busy: boolean;
  onDirty: (dirty: boolean) => void; onSave: (value: ReviewChange) => void;
  onUseScore: (max: number, score: number) => void;
}) {
  const { lang } = useT();
  const text = (ru: string, en: string) => lang === "ru" ? ru : en;
  const format = new Intl.NumberFormat(text("ru-RU", "en-GB"), { maximumFractionDigits: 2 }).format;
  const [change, setChange] = useState<ReviewChange>();
  const [open, setOpen] = useState<number>();
  const { task, policy } = change ?? saved;
  const { score, deduction, entries, unresolved, count, capped, invalidGroup, assessment, groups: clusters } = checkpointRecommendationBreakdown(task, edits, source, policy, speech);
  const invalid = invalidGroup || task.requirements.some(row => !row.instruction.trim() || !row.explanation.trim() ||
    (row.status !== "missing" && !row.evidence.trim()) ||
    (!assessment && row.status === "partial" && !(row.deduction > 0 && row.deduction < row.max && Number(row.deduction.toFixed(2)) === row.deduction)));
  function update(value?: ReviewChange) {
    setChange(value);
    onDirty(Boolean(value));
  }
  function quality(patch:Partial<Quality>) {
    update({task,policy:{...policy,quality:{...policy.quality,...patch}}});
  }
  function scale(field:"organisation"|"pronunciation",label:string) {
    return <fieldset disabled={busy} className="grid gap-1">
      <legend>{label} · {policy.quality?.[field] ?? "—"} / 5</legend>
      <div className="flex flex-wrap gap-1">{Array.from({ length:11 },(_,i)=>i/2).map(n=>
        <button key={n} type="button" className={"btn sm "+(policy.quality?.[field]===n?"primary":"secondary")}
          aria-pressed={policy.quality?.[field]===n} onClick={()=>quality({[field]:n})}>{format(n)}</button>)}</div>
    </fieldset>;
  }
  function choose(index: number, value: string) {
    const groups = { ...policy.groups };
    const link = value.startsWith("link-");
    for (const [member, root] of Object.entries(groups)) {
      if (root === index && Number(member) !== index) delete groups[member];
    }
    if (link || value === "count") groups[index] = link ? Number(value.slice(5)) : index;
    else delete groups[index];
    const decision = (link ? "count" : value) as GrammarPolicy["decisions"][number];
    update({ task, policy: { ...policy, quality: policy.quality && {...policy.quality,opportunities:{}}, groups, decisions: { ...policy.decisions, [index]: decision } } });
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
    const values = task.weights ? contentScore(requirements,task.weights) : { requirements, score:(Math.round(task.max * 100) - removed)/100 };
    update({ task: { ...task, requirements:values.requirements, score:values.score }, policy: { ...policy, decisions } });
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
          {!assessment && row.status === "partial" && <label className="field">{text("Снять баллов", "Deduct points")}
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
          <label className="field">{text("Как улучшить", "How to improve")}
            <textarea className="textarea" rows={2} maxLength={600} value={row.tip ?? ""}
              onChange={event => edit(i, { tip: event.target.value })} />
          </label>
          <label className="field">{text("Пример на английском", "Example in English")}
            <textarea className="textarea" rows={2} maxLength={600} value={row.example ?? ""}
              onChange={event => edit(i, { example: event.target.value })} />
          </label>
          {change && <button type="button" className="btn primary sm justify-self-start" disabled={invalid} onClick={() => onSave(change)}>
            {text("Сохранить правки", "Save changes")}
          </button>}
        </fieldset> : <>
          <p className="m-0"><strong>{text("Требование", "Requirement")}</strong> · {row.instruction}</p>
          {row.evidence && <blockquote className="m-0">{row.evidence}</blockquote>}
          <p className="m-0 small">{row.explanation}</p>
          <RequirementTip row={row} />
        </>}
      </li>)}
    </ul>
    <div className="grid gap-3 min-w-0 rounded-xl p-3 bg-[var(--surface2)]">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <strong>{text("Выполнение задания", "Task fulfillment")}</strong>
        <b>{format(task.score)} / {format(assessment ? 10 : task.max)}</b>
      </div>
      {assessment ? <>
        <strong>{text("Качество ответа", "Response quality")} · {unresolved ? "—" : format(assessment.earned)} / 10</strong>
        <label><input type="checkbox" disabled={busy || (task.score>0 && !assessment.offTopic)} checked={!!assessment.offTopic} onChange={e=>quality({offTopic:e.target.checked})}/> {text("Подтверждаю, что ответ полностью вне темы · итог 0/20", "Confirmed unrelated response · 0/20")}</label>
        {!assessment.offTopic && <>
          {task.score === 0 && <strong>{text("Основная цель задания не достигнута. Качество оценивается отдельно.", "Task not fulfilled. Quality still counts.")}</strong>}
          <span>{text("Грамматика","Grammar")} · {format(assessment.grammar)}/5 · {text("Лексика","Vocabulary")} · {format(assessment.vocabulary)}/5</span>
          <small>{text("Оценки из 5. Вклад грамматики и лексики в итог — по ","Out of 5. Grammar and vocabulary each contribute up to ")}{assessment.weight}{text(" балла, остальных критериев — по 2."," points, other criteria up to 2 each.")}</small>
          {scale("organisation",speech?text("Беглость и связность","Fluency and coherence"):text("Организация и связность","Organisation and coherence"))}
          {speech && scale("pronunciation",text("Произношение по записи","Pronunciation from recording"))}
          <small>{text("Групп ошибок","Error groups")} · {count}. {text("Одно правило −0,5 из 5. Три и более ошибки в половине или более случаев −1 за всю группу. Орфография и пунктуация отдельно балл не снижают.","One rule costs 0.5 out of 5, or 1 for at least 3 errors in at least half the opportunities. No separate spelling or punctuation penalty.")}</small>
        </>}
      </> : <div className="flex flex-wrap justify-between items-center gap-2">
        <strong>{text("Языковое оформление", "Language")} · {text("учтено", "counted")} {count}</strong>
        <b>{deduction > 0 ? "−" : ""}{format(deduction)}</b>
      </div>}
      {entries.length > 0 ? <>
        {!assessment && <><details className="small">
          <summary>{text("Как считаются вычеты", "How deductions work")}</summary>
          <p>{text("Лексика — 5% за грубую ошибку и 2,5% за негрубую. Сочетаемость — 2,5%.", "Vocabulary costs 5% for a major error and 2.5% for a minor one. Collocation costs 2.5%.")}
            {" "}{speech ? text("Орфография и пунктуация в записи не оцениваются.", "Spelling and punctuation are excluded for speech.")
              : text("Орфография — 1%, пунктуация — 0,5%.", "Spelling costs 1%, punctuation 0.5%.")}</p>
          <label className="field">{text("Грамматика · грубая / негрубая", "Grammar · major / minor")}
            <select className="input" value={policy.rate} disabled={busy}
              onChange={event => update({ task, policy: { ...policy, rate: Number(event.target.value) as GrammarPolicy["rate"] } })}>
              <option value="0">{text("Без вычета", "No deduction")}</option>
              {[2, defaultGrammar.rate, 10].map(rate => <option key={rate} value={rate}>{rate}% / {format(rate / 2)}%</option>)}
            </select>
          </label>
        </details>
        <p className="muted small m-0">{text("Вычет до 20% максимума. Повтор учитывается один раз. Сверьте предложенные группы и тяжесть ошибок.", "Capped at 20%. Repeats count once. Check the groups and severity.")}</p></>}
        {entries.map(({ index, edit, category, decision, overlap, variable, gross, repeatOf, rate, deduction, rule, severity, basis }) => {
          const cluster = clusters?.find(g=>g.index===index);
          const linked = entries.filter(e => e.index < index && e.category === category && e.decision === "count" && e.repeatOf === undefined);
          const title = languageLabels[category][lang === "ru" ? 0 : 1];
          return <div key={index} className="grid gap-2 min-w-0 p-3 rounded-xl bg-[var(--surface)]">
            <div className="flex flex-wrap gap-2 justify-between items-center">
              <strong className="small">№{index + 1} · {title}</strong>
              <b className="small">{deduction > 0 ? "−" + format(deduction) : text("Без вычета", "No deduction")}</b>
            </div>
            <span>{edit.original} → <b>{edit.corrected}</b></span>
            {cluster && <div>
              <span>{text("Проявлений","Occurrences")} · {cluster.occurrences}{cluster.systematic ? text(" · систематическая"," · systematic") : ""}</span>
              {cluster.occurrences >= 3 && <label className="field">{text("Всего случаев применения правила, включая верные","All opportunities, including correct uses")}
                <input type="number" className="input" min={cluster.occurrences} max={100000} disabled={busy}
                  value={policy.quality?.opportunities?.[index] ?? ""}
                  onChange={e=>quality({opportunities:{...policy.quality?.opportunities,[index]:e.target.value ? Number(e.target.value) : undefined}} as Quality)}/>
                {cluster.uncertain && <small>{text("Сверьте число случаев. Вычет за группу от 0,5 до 1 из 5.","Verify opportunities. Group deduction ranges from 0.5 to 1 out of 5.")}</small>}
              </label>}
            </div>}
            {rule && <span className="small muted">{rule}</span>}
            {variable && repeatOf === undefined && decision === "count" && <div className="small">
              <strong>{policy.gross?.[index] !== undefined ? text("Выбор преподавателя", "Teacher override") :
                severity === "?" ? text("Сверьте контекст · пока негрубая", "Check context · provisionally minor") :
                text("Основание рекомендации", "Reason for the suggestion")}</strong>
              <p className="m-0 muted">{text(basis ?? "", severity === "E" ? "Basic agreement. Verify the form in context." :
                "Check for an elementary rule violation or a change of meaning before treating this as major.")}</p>
            </div>}
            {overlap && <span className="small">{text("Сверьте с требованием", "Check against")} · {overlap.instruction}</span>}
            {repeatOf !== undefined && <span className="pill violet justify-self-start">{text("Повтор №", "Repeat of #")}{repeatOf + 1}</span>}
            <div className="grid gap-2 sm:grid-cols-2 min-w-0">
              <label className="field min-w-0">{text("Как учитывать", "Scoring")}
                <select className="input" disabled={busy} value={repeatOf === undefined ? decision ?? "" : "link-" + repeatOf}
                  onChange={event => choose(index, event.target.value)}>
                  <option value="" disabled>{text("Уже учтено в требовании?", "Already counted?")}</option>
                  <option value="count">{text("Учесть отдельно", "Count separately")}</option>
                  {linked.map(e => <option key={e.index} value={"link-" + e.index}>{text("Повтор №", "Repeat of #")}{e.index + 1} · {e.edit.original.slice(0, 60)}</option>)}
                  {decision === "repeat" && <option value="repeat">{text("Повтор по прежней проверке", "Previously marked as repeat")}</option>}
                  <option value="covered">{text("Уже учтено в задании", "Already counted in task")}</option>
                  {!speech && <option value="typo">{text("Опечатка", "Typo")}</option>}
                  <option value="ignore">{text("Без вычета", "No deduction")}</option>
                </select>
              </label>
              {!assessment && decision === "count" && repeatOf === undefined && (variable ? <label className="field min-w-0">
                {text("Тяжесть", "Severity")}
                <select className="input" disabled={busy} value={gross ? "major" : "minor"}
                  onChange={event => update({ task, policy: { ...policy, gross: { ...policy.gross, [index]: event.target.value === "major" } } })}>
                  <option value="major">{text("Грубая", "Major")} · {format(gross ? rate : rate * 2)}%</option>
                  <option value="minor">{text("Негрубая", "Minor")} · {format(gross ? rate / 2 : rate)}%</option>
                </select>
              </label> : <span className="self-center small">{format(rate)}%</span>)}
            </div>
          </div>;
        })}
        {!assessment && capped && <span className="small muted">{text("Достигнут предел вычета за язык или исчерпаны баллы за выполнение.", "Language cap or available points reached.")}</span>}
      </> : <p className="small muted m-0">{text("Нет подтверждённых ошибок для вычета.", "No confirmed errors to deduct.")}</p>}
      <div className="flex flex-wrap gap-3 items-center justify-between" aria-live="polite">
        {invalid ? <span role="alert">{text("Заполните требования, цитаты и комментарии. Частичный вычет должен быть больше нуля и меньше максимума.", "Complete the fields and enter a deduction between zero and the maximum.")}</span>
          : unresolved ? <span role="status">{assessment ? text("Укажите оценки качества и проверьте повторы и пересечения с требованиями.", "Complete quality marks and verify repeats and overlaps.") : text("Уточните, какие ошибки уже учтены в задании.", "Resolve possible double deductions first.")}</span>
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
