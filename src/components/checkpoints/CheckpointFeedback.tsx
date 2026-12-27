"use client";

import { RequirementTip } from "./RequirementTip";
import { AnnotatedResponse } from "@/components/placement/AnnotatedResponse";
import { adjusted, type PublishedFeedback } from "@/lib/checkpoints/feedback";
import { languageLabels } from "@/lib/checkpoints/language";
import { useT } from "@/lib/i18n/client";

export function CheckpointFeedback({ feedback, score, max, print = false, preview = false, expanded = false }: {
  feedback: PublishedFeedback; score: number | null; max: number; print?: boolean; preview?: boolean; expanded?: boolean;
}) {
  const { lang } = useT();
  const text = (ru: string, en: string) => lang === "ru" ? ru : en;
  const format = new Intl.NumberFormat(text("ru-RU", "en-GB"), { maximumFractionDigits: 2 }).format;
  const { task, notes, comment } = feedback;
  const advice = feedback.advice || task?.nextStep;
  const corrections = notes.filter(n => n.deduction > 0 && n.edit.corrected);
  const title = preview ? text("Как увидит ученик", "Student preview") : text("Подробный разбор", "Detailed feedback");
  const annotated = feedback.text && <div>
      {!expanded && <h4>{feedback.speech ? text("Расшифровка", "Transcript") : text("Твой ответ", "Your response")}</h4>}
      {expanded && notes.length > 0 && <p className="small muted mb-2">{text(
        "Наведи на выделенный фрагмент или нажми на него, чтобы увидеть исправление и объяснение.",
        "Hover over or tap a highlighted phrase to see the correction and explanation.")}</p>}
      {print ? <p className="whitespace-pre-wrap">{feedback.text}</p> :
        <AnnotatedResponse text={feedback.text} edits={notes.map(n => n.edit)} kind={feedback.speech ? "speaking" : "writing"} />}
    </div>;
  const content = <div className="grid gap-3 mt-2 min-w-0 [overflow-wrap:anywhere]">
    {task && <div className="rounded-xl p-3 bg-[var(--surface2)] grid gap-1">
      <strong>{text("Выполнение задания", "Task fulfillment")} · {format(task.score)} / {format(feedback.quality ? 10 : task.max)}</strong>
      {feedback.quality ? feedback.quality.offTopic ? <span>{text("Ответ полностью вне темы", "Response unrelated to the task")}</span> : <>
        <strong>{text("Качество ответа", "Response quality")} · {format(feedback.quality.earned)} / 10</strong>
        <span>{text("Грамматика", "Grammar")} · {format(feedback.quality.grammar)} / 5 · {text("Лексика", "Vocabulary")} · {format(feedback.quality.vocabulary)} / 5</span>
        <span>{feedback.speech ? text("Беглость и связность", "Fluency and coherence") : text("Организация", "Organisation")} · {format(feedback.quality.organisation!)} / 5</span>
        {feedback.speech && <span>{text("Произношение", "Pronunciation")} · {format(feedback.quality.pronunciation!)} / 5</span>}
        <small>{text("Вклад лексики и грамматики", "Vocabulary and grammar weight")} · {feedback.quality.weight} + {feedback.quality.weight}. {text("Остальные критерии — по 2.", "Other criteria count for 2 each.")}</small>
      </> : <span>{text("Вычет за язык", "Language deduction")} · {format(feedback.deduction ?? 0)}</span>}
      {!feedback.quality && feedback.capped && <small>{text("Вычет ограничен 20% максимума и оставшимися баллами.", "Capped at 20% and the available points.")}</small>}
      {(score === null || adjusted({ score, max }, feedback)) && <span>{text("По расчёту", "Calculated")} · {format(feedback.recommended!)} / {format(task.max)}</span>}
      {score !== null && <strong>{text("Оценка преподавателя", "Teacher grade")} · {format(score)} / {format(max)}</strong>}
    </div>}
    {comment && <div><strong>{text("Комментарий преподавателя", "Teacher comment")}</strong><p className="m-0 whitespace-pre-wrap">{comment}</p></div>}
    {!expanded && annotated}
    {task && <>
      <strong>{text("По требованиям задания", "Task requirements")}</strong>
      <ul className="checkpoint-language-notes">
        {task.requirements.map((row, i) => <li key={i}>
          <div className="flex flex-wrap gap-2 justify-between items-center">
            <span className={`pill ${row.status === "met" ? "green" : row.status === "partial" ? "orange" : "red"}`}>
              {row.status === "met" ? text("Выполнено", "Met") : row.status === "partial" ? text("Частично", "Partial") : text("Упущено", "Missing")}
            </span>
            <b>{format(row.max - row.deduction)} / {format(row.max)}{row.deduction > 0 && " · −" + format(row.deduction)}</b>
          </div>
          <strong>{row.instruction}</strong>
          {row.evidence && <blockquote className="m-0">{row.evidence}</blockquote>}
          <span>{row.explanation}</span>
          <RequirementTip row={row} />
        </li>)}
      </ul>
    </>}
    {notes.length > 0 && <>
      <strong>{text("Языковой разбор", "Language review")}</strong>
      <ul className="checkpoint-language-notes">
        {notes.map(({ edit, gross, deduction, reason, repeatOf, rate }, i) => {
          const label = languageLabels[edit.category as keyof typeof languageLabels];
          return <li key={i}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong>№{i + 1} · {label?.[lang === "ru" ? 0 : 1] ?? text("Комментарий", "Comment")}
                {gross !== undefined && (gross ? text(" · грубая", " · major") : text(" · негрубая", " · minor"))}</strong>
              {task && <b>{deduction > 0 ? "−" + format(deduction) : text("Без вычета", "No deduction")}</b>}
            </div>
            <span>{edit.original}{edit.corrected ? <> → <b>{edit.corrected}</b></> : edit.category !== "pronunciation" && text(" → убрать", " → remove")}</span>
            <span className="whitespace-pre-line">{edit.explanation}</span>
            <small className="muted">{repeatOf ? text("Повтор ошибки №", "Repeat of #") + repeatOf :
              reason === "typo" ? text("Опечатка", "Typo") : reason === "covered" ? text("Уже учтено в требовании", "Already counted under task fulfillment") :
              reason === "repeat" ? text("Повтор", "Repeat") : rate !== undefined ? text("Ставка вычета", "Deduction rate") + " · " + format(rate) + "%" :
              edit.kind === "suggestion" ? text("Рекомендация", "Suggestion") : null}</small>
          </li>;
        })}
      </ul>
    </>}
    {!feedback.omitAdvice && (advice || corrections.length > 0) && <div>
      <strong>{text("Над чем поработать", "Next steps")}</strong>
      {advice ? <p className="m-0 whitespace-pre-wrap">{advice}</p> :
        <p className="m-0">{text("Составь свои примеры с этими исправленными фрагментами", "Practise using these corrections in your own sentences")} — {corrections.slice(0, 3).map(n => n.edit.corrected).join(" · ")}.</p>}
    </div>}
  </div>;
  return print || expanded ? <section className="min-w-0">{expanded && annotated}<h4>{title}</h4>{content}</section> :
    <details className="checkpoint-feedback mt-3 min-w-0">
      <summary className="font-semibold cursor-pointer text-[var(--accent-text)]">{title}{score !== null && <> · {format(score)} / {format(max)}</>}</summary>
      {content}
    </details>;
}
