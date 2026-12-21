"use client";

import { useId, useState } from "react";
import { shuffle, videoEmbed } from "@/lib/tasks/parse";
import { checkpointCards, studentCards, type Answer, type Answers, type Definition } from "@/lib/checkpoints/definition";
import { Drop, Inl, LINK_COLORS, Num, Rich, GrowLine, TaskBody, TaskCard, TaskChoiceOption } from "@/components/tasks/TaskView";
import { AnswerInput, AnswerTextarea } from "@/components/tasks/AnswerText";
import { isCheckpointMaterial } from "@/lib/checkpoints/extra";
import { CheckpointCrossword, CheckpointDictation, CheckpointDrag, CheckpointMark, CheckpointTextOrder } from "./CheckpointExtraExercise";
import { sentenceOrder } from "@/lib/checkpoints/sentence";
import { CheckpointSentence } from "./CheckpointSentence";
import { CheckpointVoice } from "./CheckpointVoice";
import { useT } from "@/lib/i18n/client";

export type StudentCard = ReturnType<typeof studentCards>[number];
type Props = { card: StudentCard; answers: Answers; onChange: (id: string, value: Answer) => void };

function Pairs({ card, answers, onChange }: Props) {
  const { t } = useT();
  const [picked, setPicked] = useState<string>();
  const options = shuffle(card.items[0]?.options ?? [], card.id);
  return <div className="flex flex-col gap-3">
    <div className="tk-pairs">
      <div className="flex flex-col gap-2">
        {card.items.map((item, index) => <button key={item.id} type="button" className={`tk-card ${picked === item.id ? "on" : ""}`}
          aria-pressed={picked === item.id}
          style={answers[item.id]?.value ? { boxShadow: `inset 4px 0 0 ${LINK_COLORS[index % LINK_COLORS.length]}` } : undefined}
          onClick={() => setPicked(picked === item.id ? undefined : item.id)}>{item.question}</button>)}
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

function ErrorLines({ card, answers, onChange }: Props) {
  const { lang, t } = useT();
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [misses, setMisses] = useState<Record<number, string>>({});
  const lines = card.lines ?? [];
  return <div className="flex flex-col gap-3">
    <p className="hint m-0">{t("tk.errorsHint")}</p>
    <ol className="tk-lines">
      {lines.map((line, index) => <li key={index}>
        {lines.length > 1 && <Num i={index} o={{ nonum: card.nonum }} />}
        <div className="min-w-0 wrap-anywhere">
          {line.map((part, position) => {
            if (part.text !== undefined) return part.text.split(/(\s+)/).map((word, wordIndex) => {
              const key = `${position}:${wordIndex}`;
              return !word || /^\s+$/.test(word) ? word :
                <button key={key} type="button" className={`tk-word ${misses[index] === key ? "bad" : ""}`}
                  onClick={() => setMisses(current => ({ ...current, [index]: key }))}>{word}</button>;
            });
            const wrong = "wrong" in part ? part.wrong : undefined;
            const value = answers[part.id]?.value ?? "";
            if (wrong && !opened.has(part.id) && !value) return <button key={position} type="button" className="tk-word"
              onClick={() => {
                setOpened(current => new Set(current).add(part.id));
                setMisses(current => ({ ...current, [index]: "" }));
              }}>{wrong}</button>;
            return <span key={position} className="tk-gapw checkpoint-gap">
              {wrong && <s className="text-bad">{wrong}</s>}
              <AnswerInput className="tk-gap" aria-label={lang === "ru" ? "Исправление" : "Correction"}
                autoFocus={opened.has(part.id)} value={value} size={Math.min(24, Math.max(8, value.length + 1))}
                maxLength={8000} onAnswer={value => {
                  if (!value) setOpened(current => new Set(current).add(part.id));
                  onChange(part.id, { value, unknown: false });
                }} />
            </span>;
          })}
        </div>
      </li>)}
    </ol>
  </div>;
}

export function CheckpointCardFields({ card, answers, onChange, checkpointId, previewSpeech, onRecordingBusy, previewKeys }: Props & {
  checkpointId?: string; previewSpeech?: string[]; onRecordingBusy?: (busy: boolean) => void; previewKeys?: Record<string, string[]>;
}) {
  const { lang, t } = useT();
  const group = useId();
  const ru = lang === "ru";
  const set = (id: string, value: string) => onChange(id, { value, unknown: false });
  const byId = new Map(card.items.map(item => [item.id, item]));
  const options = { nonum: card.nonum, help: card.help ? { grammar: card.help } : undefined };
  const lines = card.lines;
  const values = Object.fromEntries(card.items.map(item => [item.id, answers[item.id]?.value ?? ""]));
  const crossword = card.items.flatMap(item => item.crossword ? [{ ...item, crossword: item.crossword }] : []);
  const media = card.media;
  const source = media?.urls[0];
  // В старых срезах встречаются прямые адреса файлов без расширения.
  // Если браузер получил страницу вместо видео, покажем ссылку и время просмотра.
  const [unplayableSource, setUnplayableSource] = useState<string>();
  const tryFile = card.type === "video" && source && source !== unplayableSource && videoEmbed(source)?.kind === "external";
  const body = isCheckpointMaterial(card.type) ? (
    tryFile ? <video key={source} src={source} controls playsInline preload="metadata" className="tk-img" onError={() => setUnplayableSource(source)} /> : <TaskBody task={{
        id: card.id, title: card.title, type: card.type, content: card.instructions ?? "", options: {
          src: source, url: source, label: media?.label, images: media?.urls.map((src, index) => ({ src, ...media.images?.[index] })),
          layout: media?.layout, clipStart: media?.clipStart, clipEnd: media?.clipEnd,
          script: media?.script, showScript: media?.showScript,
        },
      }} />
  ) : card.type === "crossword" && crossword.length ? <CheckpointCrossword items={crossword} values={values} set={set} /> :
    card.type === "drag" && lines ? <CheckpointDrag lines={lines} bank={card.dragBank ?? []} values={values} set={set} /> :
    card.type === "errors" ? <ErrorLines card={card} answers={answers} onChange={onChange} /> :
    lines ? <ol className="tk-lines">
    {lines.map((line, index) => <li key={index}>
      {lines.length > 1 && <Num i={index} o={options} />}
      <span>{line.map((part, position) => {
        if (part.text !== undefined) return <Inl key={position} text={part.text} />;
        const item = byId.get(part.id);
        if (!item) return null;
        const value = answers[item.id]?.value ?? "";
        const number = card.items.indexOf(item) + 1;
        const label = `${ru ? "Пропуск" : "Gap"} ${number}`;
        return <span key={item.id} className="tk-gapw checkpoint-gap">
          {item.options ? <Drop label={label} value={value} options={item.options} onChange={value => set(item.id, value)} /> :
            <AnswerInput className="tk-gap" aria-label={label} value={value} size={Math.min(24, Math.max(8, value.length + 1))}
              maxLength={8000} onAnswer={value => set(item.id, value)} />}
          {"hint" in part && part.hint && <span className="tk-hint" title={t("tk.baseWord")}>{part.hint}</span>}
        </span>;
      })}</span>
    </li>)}
  </ol> : card.type === "pairs" ? <Pairs card={card} answers={answers} onChange={onChange} /> :
    <div className="flex flex-col gap-4">
      {card.testContext && <p className="m-0 italic"><Inl text={card.testContext} /></p>}
      {card.items.map((item, index) => {
        const value = answers[item.id]?.value ?? "";
        if (card.multi && item.options) {
          const selected = sentenceOrder(value, item.options.length) ?? [];
          return <fieldset key={item.id} className="min-w-0 flex flex-col gap-1.5">
            <legend className="mb-1"><Num i={index} o={{}} /></legend>
            {item.options.map((option, i) => <TaskChoiceOption key={option} text={option} index={i}
              name={`${group}-${index}`} multi={card.choiceMode !== "one"} checked={selected.includes(i)}
              showKey={!!previewKeys} right={previewKeys?.[item.id]?.includes(option)} onChange={() => {
                const next = card.choiceMode === "one" ? [i] : selected.includes(i) ? selected.filter(value => value !== i) : [...selected, i];
                set(item.id, next.length ? JSON.stringify(next) : "");
              }} />)}
          </fieldset>;
        }
        if (item.mark) return <CheckpointMark key={item.id} lines={item.mark} value={value} set={value => set(item.id, value)} />;
        if (item.order && item.sentence) return <CheckpointTextOrder key={item.id} tokens={item.sentence}
          fixed={item.fixed ?? []} value={value} set={value => set(item.id, value)} />;
        if (card.type === "dictation") return <CheckpointDictation key={item.id} id={item.id} attempt={checkpointId}
          question={item.question} previewText={previewSpeech?.[index]} audioUrl={card.media?.urls[index]} value={value} set={value => set(item.id, value)} />;
        if (item.sentence) return <div key={item.id} className="flex items-start gap-2">
          {card.items.length > 1 && <Num i={index} o={options} />}
          <CheckpointSentence tokens={item.sentence} value={value} onChange={value => set(item.id, value)} />
        </div>;
        return <div key={item.id} className="flex flex-col gap-2">
          {card.type === "essay" || card.type === "record" ? <Rich text={item.question} /> : <div className={card.type === "test" ? "font-semibold" : undefined}>
            {card.items.length > 1 && <Num i={index} o={options} />} <Inl text={item.question} />
            {item.keyword && <span className="tk-hint tk-kw">{item.keyword}</span>}
          </div>}
          {item.options ? card.type === "tf" ? <div className="seg xs self-start">
            {item.options.map(option => <button key={option} type="button" aria-pressed={value === option}
              onClick={() => set(item.id, option)}>{option}</button>)}
          </div> : <div className="flex flex-col gap-1.5">
            {item.options.map((option, i) => <TaskChoiceOption key={option} text={option} index={i} name={`${group}-${index}`}
              checked={value === option} onChange={() => set(item.id, option)} />)}
          </div> : card.type === "record" ? <CheckpointVoice checkpointId={checkpointId} item={item.id} recording={answers[item.id]?.recording}
            onChange={recording => onChange(item.id, { value: "", unknown: false, recording })} onBusy={onRecordingBusy} /> :
            card.type === "translate" || card.type === "transform" ? <GrowLine className="input tk-line"
            label={item.question} value={value} maxLength={8000} onChange={value => set(item.id, value)} /> : <AnswerTextarea rows={card.type === "essay" ? 7 : card.type === "open" ? 4 : 2}
            className="textarea" aria-label={item.question || (ru ? "Ответ" : "Answer")} value={value}
            maxLength={8000} onAnswer={value => set(item.id, value)} />}
        </div>;
      })}
    </div>;
  return <TaskCard task={{ id: card.id, title: card.title, type: card.type, content: card.instructions ?? "", options }}
    index={card.number} helpBelow helpLabel={ru ? "Посмотреть правило" : "Show rule"}
    body={card.type === "info" || card.type === "text" ? undefined : body} />;
}

export function CheckpointMultipleChoicePreview({ title, content, teacher }: { title: string; content: string; teacher: boolean }) {
  const [answers, setAnswers] = useState<Answers>({});
  const definition: Definition = { version: 1, title, level: "", stages: [
    { title: "", graded: false, hints: false, tasks: [{ type: "test-multi", title, content }] },
  ] };
  const keys = teacher ? Object.fromEntries(checkpointCards(definition)[0].items.map(item => [item.id, item.accepted ?? []])) : undefined;
  return <CheckpointCardFields card={studentCards(definition)[0]} answers={answers} previewKeys={keys}
    onChange={(id, value) => setAnswers(current => ({ ...current, [id]: value }))} />;
}

/** Shared student presentation for the real attempt and its teacher preview. */
export function CheckpointStep({ card, last, answers, onChange, pending, checkpointId, previewSpeech, onRecordingBusy }: Props & {
  last: boolean; pending?: boolean; checkpointId?: string; previewSpeech?: string[]; onRecordingBusy?: (busy: boolean) => void;
}) {
  const { lang } = useT();
  const ru = lang === "ru";
  const progress = card.number < 0
    ? ru ? "Инструкция" : "Instructions"
    : ru ? `Задание ${card.number + 1} из ${card.stageTotal}` : `Exercise ${card.number + 1} of ${card.stageTotal}`;
  return <>
    <p className="muted small m-0">{card.stage} · {progress}
      {card.number >= 0 && !card.graded ? ru ? " · тренировка" : " · practice" : ""}</p>
    <fieldset disabled={pending} className="checkpoint-step border-0 p-0 m-0 min-w-0">
      <CheckpointCardFields key={card.id} card={card} answers={answers} onChange={onChange}
        checkpointId={checkpointId} previewSpeech={previewSpeech} onRecordingBusy={onRecordingBusy} />
    </fieldset>
    {card.items.length > 1 && <p className="small muted m-0">
      {ru ? `Пунктов в упражнении — ${card.items.length}` : `Items in this exercise — ${card.items.length}`}
    </p>}
    {card.items.length > 0 && <p className="small muted m-0">
      {ru
        ? last ? "Если не знаешь ответ, оставь его пустым и отправь работу." : "Если не знаешь ответ, оставь его пустым и нажми «Далее»."
        : last ? "If you don’t know an answer, leave it blank and submit your work." : "If you don’t know an answer, leave it blank and select Next."}
    </p>}
  </>;
}
