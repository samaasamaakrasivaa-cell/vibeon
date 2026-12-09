"use client";

import { useState } from "react";
import {
  ege38Comments, ege38Condition, ege38Criteria, ege38Result, ege38Rows,
  ege38Materials, type Ege38Condition, type Ege38Draft, type Ege38Mark, type Ege38Report,
} from "@/lib/ege-writing-38";
import { WritingAnnotationDialog } from "./WritingAnnotationDialog";
import styles from "./HomeworkWriting.module.css";

const criterionName = (id: keyof Ege38Mark) => `К${id.slice(1)}`;

function RubricExplanation({ explanation }: { explanation: string }) {
  return <details>
    <summary>Неоднозначная трактовка · узнать больше</summary>
    <p>{explanation}</p>
    <a href={`${ege38Materials}#page=164`} target="_blank" rel="noreferrer">Разбор ФИПИ, с. 164</a>
  </details>;
}

function VolumeInfo({ report }: { report: Ege38Report }) {
  const { words, evaluatedWords, volume } = report;
  return <p className={styles.muted}>
    Слов в ответе — {words}.
    {volume === "short" && " Ответ короче допустимого объёма. Итог — 0 баллов."}
    {volume === "truncated" && ` Для оценки учтено слов — ${evaluatedWords}.`}
    {report.uncertainBoundary && " Граница предложения неоднозначна. В черновике оценены первые 250 слов."}
  </p>;
}

export function Ege38Published({ report }: { report: Ege38Report }) {
  return <details className={styles.egePublished}>
    <summary>ЕГЭ №38 · {report.total}/14 · <span className={styles.egeExpand}>Раскрыть комментарии</span>
      <span className={styles.egeCollapse}>Скрыть комментарии</span></summary>
    <div className={styles.egeReport}>
      <p className={styles.muted}>Правила ФИПИ 2027</p>
      <VolumeInfo report={report} />
      {report.ambiguity && <RubricExplanation explanation={report.ambiguity} />}
      <dl className={styles.egeReport}>
        {ege38Criteria.map(({ id, label, max }) => <div key={id} className={styles.egeCriterion}>
          <dt><strong>{criterionName(id)} · {label}</strong> · {report.marks[id]}/{max}</dt>
          <dd>{report.comments[id]}</dd>
        </div>)}
      </dl>
    </div>
  </details>;
}

type Publish = (id: string, marks: Ege38Mark, comments: Ege38Report["comments"]) => Promise<boolean>;

function AssessmentDraft({ draft, approved, disabled, publish }: {
  draft: Ege38Draft; approved?: Ege38Report; disabled: boolean; publish: Publish;
}) {
  const [marks, setMarks] = useState(approved?.marks ?? draft.marks);
  const [comments, setComments] = useState(approved?.comments ?? draft.comments);
  const [confirming, setConfirming] = useState(false);
  const short = draft.evaluatedWords === 0;
  const result = ege38Result(short ? { ...marks, k1: 0 } : marks);
  const valid = ege38Comments.safeParse(comments).success;
  const isPublished = !!approved && ege38Criteria.every(({ id }) =>
    result.marks[id] === approved.marks[id] && comments[id].trim() === approved.comments[id]);

  return <>
    <div className={styles.egeReport}>
      <div className={styles.heading}>
        <h4>{isPublished ? "Утверждённая оценка" : "Черновик оценки"}</h4>
        <output aria-live="polite" className={styles.status}>Итог · {result.total}/14</output>
      </div>
      <VolumeInfo report={draft} />
      <p className={styles.muted}>Искусственные повторы, спорные границы текста и совпадения с опубликованными источниками сверяет преподаватель.</p>
      {draft.ambiguity && <RubricExplanation explanation={draft.ambiguity} />}
      {marks.k1 === 0 && !short && <p className={styles.muted}>При К1 = 0 итог и остальные баллы обнуляются.</p>}
      {ege38Criteria.map(({ id, label, max }) => <div key={id} className={styles.egeCriterion}>
        <label className={styles.egeScore}>
          <strong>{criterionName(id)} · {label}</strong>
          <select className="input" aria-label={`${criterionName(id)} · Балл`} value={result.marks[id]}
            disabled={disabled || short || (id !== "k1" && marks.k1 === 0)}
            onChange={(event) => setMarks({ ...marks, [id]: Number(event.target.value) })}>
            {Array.from({ length: max + 1 }, (_, n) => <option key={n} value={n}>{n}/{max}</option>)}
          </select>
        </label>
        <label className={styles.egeField}>Комментарий к {criterionName(id)}
          <textarea className="textarea" value={comments[id]} rows={2} maxLength={2500} required disabled={disabled}
            onChange={(event) => setComments({ ...comments, [id]: event.target.value })} />
        </label>
      </div>)}
      {isPublished ? <p className={styles.muted} role="status">Оценка показана ученику.</p> :
        <button type="button" className="btn primary" disabled={disabled || !valid}
          onClick={() => setConfirming(true)}>Утвердить оценку</button>}
      {!valid && <p className={styles.muted}>Добавьте комментарий к каждому критерию.</p>}
    </div>
    {confirming && <WritingAnnotationDialog title="Утвердить оценку ЕГЭ №38" anchor={undefined}
      onClose={() => { if (!disabled) setConfirming(false); }}>
      <div className={styles.noteForm}>
        <p>Ученик увидит {result.total}/14 и комментарии по пяти критериям.</p>
        <div className={`${styles.actions} ${styles.egeActions}`}>
          <button type="button" className="btn primary sm" disabled={disabled || !valid}
            onClick={async () => { if (await publish(draft.id, result.marks, comments)) setConfirming(false); }}>
            Утвердить и показать ученику
          </button>
          <button type="button" className="btn secondary sm" autoFocus disabled={disabled}
            onClick={() => setConfirming(false)}>Отмена</button>
        </div>
      </div>
    </WritingAnnotationDialog>}
  </>;
}

function conditionData(prompt: string) {
  return prompt.split(/\r?\n/u).flatMap((line) => {
    const match = line.trim().match(/^(.{1,160}?)\s*(?:[—–:|]|\s-)\s*(\d{1,3}(?:[.,]\d+)?)\s*%$/u);
    return match && Number(match[2].replace(",", ".")) <= 100 ? [`${match[1].trim()} — ${match[2]}%`] : [];
  }).join("\n");
}

export function Ege38Review({ prompt, draft, published, publishedDraftId, languageReady, busy, assess, publish }: {
  prompt: string; draft?: Ege38Draft; published?: Ege38Report; publishedDraftId?: string; languageReady: boolean; busy: boolean;
  assess: (condition: Ege38Condition) => Promise<boolean>; publish: Publish;
}) {
  const [variant, setVariant] = useState<Ege38Condition["variant"] | "">(
    draft?.condition.variant ?? (prompt.match(/(?:^|\s)(38\.[12])(?=\s|[.:)]|$)/u)?.[1] as Ege38Condition["variant"] | undefined) ?? "");
  const [text, setText] = useState(draft?.condition.text ?? prompt);
  const [data, setData] = useState(draft?.condition.data ?? conditionData(prompt));
  const parsed = ege38Condition.safeParse({ variant, text, data });
  const valid = parsed.success && !!ege38Rows(parsed.data);
  const currentDraft = draft && parsed.success && draft.condition.variant === parsed.data.variant &&
    draft.condition.text === parsed.data.text && draft.condition.data === parsed.data.data;

  return <section className={styles.egeBlock} aria-label="Оценка ЕГЭ №38">
    <div className={styles.heading}>
      <h3>ЕГЭ по английскому · №38</h3>
      <span className={styles.muted}>Правила ФИПИ 2027</span>
    </div>
    {languageReady ? <>
      <form className={styles.egeReport} onSubmit={(event) => {
        event.preventDefault();
        if (valid && !currentDraft && !busy) void assess(parsed.data);
      }}>
        <label className={styles.egeField}>Вариант задания
          <select className="input" value={variant} required onChange={(event) => setVariant(event.target.value as Ege38Condition["variant"])}>
            <option value="" disabled>Выберите вариант</option>
            <option value="38.1">38.1</option>
            <option value="38.2">38.2</option>
          </select>
        </label>
        <label className={styles.egeField}>Условие задания
          <textarea className="textarea" value={text} rows={5} maxLength={6500} required onChange={(event) => setText(event.target.value)} />
        </label>
        <label className={styles.egeField}>Данные таблицы или диаграммы
          <textarea className="textarea" value={data} rows={3} maxLength={2500} required onChange={(event) => setData(event.target.value)} />
        </label>
        <p className={styles.muted}>Сверьте тему, участников опроса, вопрос и пять пунктов плана. Внесите все пять вариантов из таблицы или диаграммы в формате «название — 23%».</p>
        <p className={styles.muted}>Данные из PDF вводятся вручную. Сверьте числа в файле перед оцениванием.</p>
        {draft && !currentDraft && <p role="status" className={styles.muted}>Условие изменилось. Запустите оценивание заново.</p>}
        {!currentDraft && <button type="submit" className="btn primary" disabled={!valid || busy}>Оценить по критериям ЕГЭ</button>}
      </form>
      {currentDraft && <AssessmentDraft key={draft.id} draft={draft}
        approved={publishedDraftId === draft.id ? published : undefined} disabled={busy} publish={publish} />}
    </> : <p className={styles.muted}>Подтвердите исходный текст и отправьте языковые пометки, чтобы открыть оценивание.</p>}
  </section>;
}
