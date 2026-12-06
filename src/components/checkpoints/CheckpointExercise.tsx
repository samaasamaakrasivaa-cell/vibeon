"use client";

import { useId, useState } from "react";
import { shuffle } from "@/lib/tasks/parse";
import type { Answer, Answers, studentCards } from "@/lib/checkpoints/definition";
import { Drop, Inl, LINK_COLORS, Num, Rich, GrowLine, TaskCard, TaskChoiceOption } from "@/components/tasks/TaskView";
import { AnswerInput, AnswerTextarea } from "@/components/tasks/AnswerText";
import { useT } from "@/lib/i18n/client";

export type StudentCard = ReturnType<typeof studentCards>[number];
type Props = { card: StudentCard; answers: Answers; onChange: (id: string, value: Answer) => void };

function Unknown({ active, onToggle, label }: { active?: boolean; onToggle: () => void; label: string }) {
  const { lang } = useT();
  return <button type="button" className="pchip checkpoint-unknown" aria-pressed={!!active} onClick={onToggle} aria-label={label}>
    {lang === "ru" ? "Не знаю" : "I don’t know"}
  </button>;
}

function Pairs({ card, answers, onChange }: Props) {
  const { t, lang } = useT();
  const [picked, setPicked] = useState<string>();
  const options = shuffle(card.items[0]?.options ?? [], card.id);
  return <div className="flex flex-col gap-3">
    <div className="tk-pairs">
      <div className="flex flex-col gap-2">
        {card.items.map((item, index) => <div key={item.id} className="flex flex-col items-start gap-1">
          <button type="button" className={`tk-card w-full ${picked === item.id ? "on" : ""}`} aria-pressed={picked === item.id} disabled={answers[item.id]?.unknown}
            style={answers[item.id]?.value ? { boxShadow: `inset 4px 0 0 ${LINK_COLORS[index % LINK_COLORS.length]}` } : undefined}
            onClick={() => setPicked(picked === item.id ? undefined : item.id)}>{item.question}</button>
          {card.graded && <Unknown active={answers[item.id]?.unknown} label={`${lang === "ru" ? "Не знаю" : "I don’t know"} · ${item.question}`}
            onToggle={() => {
              if (picked === item.id) setPicked(undefined);
              onChange(item.id, { value: "", unknown: !answers[item.id]?.unknown });
            }} />}
        </div>)}
      </div>
      <div className="flex flex-col gap-2">
        {options.map(option => {
          const index = card.items.findIndex(item => answers[item.id]?.value === option);
          return <button type="button" key={option} className="tk-card"
            style={index >= 0 ? { boxShadow: `inset 4px 0 0 ${LINK_COLORS[index % LINK_COLORS.length]}` } : undefined}
            onClick={() => {
              const id = picked ?? card.items[index]?.id;
              if (id) onChange(id, { value: picked ? option : "", unknown: false });
              setPicked(undefined);
            }}>{option}</button>;
        })}
      </div>
    </div>
    <p className="hint m-0">{t("tk.pairsHint")}</p>
  </div>;
}

export function CheckpointCardFields({ card, answers, onChange }: Props) {
  const { lang, t } = useT();
  const group = useId();
  const ru = lang === "ru";
  const set = (id: string, value: string) => onChange(id, { value, unknown: false });
  const unknown = (id: string, numbering: string | number) => card.graded && (
    <Unknown active={answers[id]?.unknown} label={`${ru ? "Не знаю" : "I don’t know"} · ${numbering}`}
      onToggle={() => onChange(id, { value: "", unknown: !answers[id]?.unknown })} />
  );
  const byId = new Map(card.items.map(item => [item.id, item]));
  const body = card.lines ? <ol className="tk-lines">
    {card.lines.map((line, index) => <li key={index}>
      <Num i={index} o={{}} />
      <span>{line.map((part, position) => {
        if (part.text !== undefined) return <Inl key={position} text={part.text} />;
        const item = byId.get(part.id);
        if (!item) return null;
        const value = answers[item.id]?.value ?? "";
        const disabled = answers[item.id]?.unknown;
        const number = card.items.indexOf(item) + 1;
        const label = `${ru ? "Пропуск" : "Gap"} ${number}`;
        return <span key={item.id} className="tk-gapw checkpoint-gap">
          {item.options ? <Drop label={label} value={value} options={item.options} disabled={disabled} onChange={value => set(item.id, value)} /> :
            <AnswerInput className="tk-gap" aria-label={label} value={value} disabled={disabled} size={Math.min(24, Math.max(8, value.length + 1))}
              maxLength={8000} onAnswer={value => set(item.id, value)} />}
          {part.hint && <span className="tk-hint" title={t("tk.baseWord")}>{part.hint}</span>}
          {unknown(item.id, label)}
        </span>;
      })}</span>
    </li>)}
  </ol> : card.type === "pairs" ? <Pairs card={card} answers={answers} onChange={onChange} /> :
    <div className="flex flex-col gap-4">
      {card.items.map((item, index) => {
        const value = answers[item.id]?.value ?? "";
        const disabled = answers[item.id]?.unknown;
        return <div key={item.id} className="flex flex-col gap-2">
          {card.type === "essay" ? <Rich text={item.question} /> : <div className={card.type === "test" ? "font-semibold" : undefined}>
            {(card.items.length > 1 || card.type === "test") && <Num i={index} o={{}} />} <Inl text={item.question} />
            {item.keyword && <span className="tk-hint tk-kw">{item.keyword}</span>}
          </div>}
          {item.options ? card.type === "tf" ? <div className="seg xs self-start">
            {item.options.map(option => <button key={option} type="button" aria-pressed={value === option} disabled={disabled}
              onClick={() => set(item.id, option)}>{option}</button>)}
          </div> : <div className="flex flex-col gap-1.5">
            {item.options.map((option, i) => <TaskChoiceOption key={option} text={option} index={i} name={`${group}-${index}`}
              checked={value === option} disabled={disabled} onChange={() => set(item.id, option)} />)}
          </div> : card.type === "translate" || card.type === "transform" ? <GrowLine className="input tk-line"
            label={item.question} value={value} disabled={disabled} maxLength={8000} onChange={value => set(item.id, value)} /> : <AnswerTextarea rows={card.type === "essay" ? 7 : card.type === "open" ? 4 : 2}
            className="textarea" aria-label={item.question || (ru ? "Ответ" : "Answer")} disabled={disabled} value={value}
            maxLength={8000} onAnswer={value => set(item.id, value)} />}
          <div className="self-start empty:hidden">{unknown(item.id, index + 1)}</div>
        </div>;
      })}
    </div>;
  return <TaskCard task={{ id: card.id, title: card.title, type: card.type, content: card.instructions ?? "", options: {
    help: card.help ? { grammar: card.help } : undefined,
  } }} index={card.number} helpLabel={ru ? "Посмотреть правило" : "Show rule"}
    body={card.type === "info" || card.type === "text" ? undefined : body} />;
}

/** Shared student presentation for the real attempt and its teacher preview. */
export function CheckpointStep({ card, position, total, answers, onChange, pending }: Props & { position: number; total: number; pending?: boolean }) {
  const { lang } = useT();
  return <>
    <p className="muted small m-0">{card.stage} · {position} {lang === "ru" ? "из" : "of"} {total}
      {card.graded ? "" : lang === "ru" ? " · тренировка" : " · practice"}</p>
    <fieldset disabled={pending} className="checkpoint-step border-0 p-0 m-0 min-w-0">
      <CheckpointCardFields key={card.id} card={card} answers={answers} onChange={onChange} />
    </fieldset>
  </>;
}
