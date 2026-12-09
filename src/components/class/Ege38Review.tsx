"use client";

import { useEffect, useState } from "react";
import type { EgeConditionConfirmation, EgeConditionPreview, EgeConditionState } from "@/lib/ege-condition";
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

type ConditionFields = Omit<Ege38Condition, "variant"> & { variant: Ege38Condition["variant"] | "" };

const emptyCondition: ConditionFields = { variant: "", text: "", data: "" };

function sameCondition(condition: ConditionFields, selected: Ege38Condition) {
  return condition.variant === selected.variant && condition.text.trim() === selected.text && condition.data.trim() === selected.data;
}

function SourceOriginal({ preview }: { preview: EgeConditionPreview }) {
  const images = preview.originalImages.filter((url) => url.startsWith("/") && !url.startsWith("//") && !url.includes("\\"));
  return <details className={styles.egeOriginal} open>
    <summary>Оригинал упражнения</summary>
    <div className={styles.egeReport}>
      {preview.originalText && <pre tabIndex={0} aria-label="Текст упражнения">{preview.originalText}</pre>}
      {images.map((url, index) => <a key={`${index}:${url}`} href={url} target="_blank" rel="noreferrer"
        aria-label={`Открыть изображение ${index + 1} в новой вкладке`}>
        <img src={url} alt={`Изображение упражнения ${index + 1}`} loading="lazy" />
      </a>)}
    </div>
  </details>;
}

function Ege38ConditionReview({ endpoint, taskId, batchId, prompt, draft, published, publishedDraftId, languageReady, busy, assess, publish }: {
  endpoint: string; taskId: string; batchId?: string;
  prompt: string; draft?: Ege38Draft; published?: Ege38Report; publishedDraftId?: string; languageReady: boolean; busy: boolean;
  assess: (condition: Ege38Condition, conditionBinding?: string) => Promise<boolean>; publish: Publish;
}) {
  const manualDraft = draft?.conditionBinding ? undefined : draft?.condition;
  const [manualFields, setManualFields] = useState<ConditionFields>(() => manualDraft ?? {
    variant: (prompt.match(/(?:^|\s)(38\.[12])(?=\s|[.:)]|$)/u)?.[1] as Ege38Condition["variant"] | undefined) ?? "",
    text: prompt,
    data: conditionData(prompt),
  });
  const [sources, setSources] = useState<EgeConditionState>();
  const [selectedSource, setSelectedSource] = useState("");
  const [sourceFields, setSourceFields] = useState<ConditionFields>(emptyCondition);
  const [preview, setPreview] = useState<EgeConditionPreview>();
  const [sourceAction, setSourceAction] = useState<"read" | "confirm">();
  const [loadCount, setLoadCount] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [sourceConflict, setSourceConflict] = useState(false);
  const [sourceError, setSourceError] = useState("");
  const [hasManualDraft] = useState(!!manualDraft);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ task: taskId });
    if (batchId) params.set("batch", batchId);
    void (async () => {
      try {
        const response = await fetch(`${endpoint}?${params}`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("condition sources");
        const state: EgeConditionState = await response.json();
        if (controller.signal.aborted) return;
        setSources(state);
        setSelectedSource(state.confirmed?.sourceId ?? state.previousSourceId ?? (hasManualDraft ? "" : state.recommended) ?? "");
        setSourceFields(state.confirmed?.condition ?? emptyCondition);
      } catch {
        if (!controller.signal.aborted) setLoadError(true);
      }
    })();
    return () => controller.abort();
  }, [batchId, endpoint, hasManualDraft, loadCount, taskId]);

  const source = sources?.sources.find(({ id }) => id === selectedSource);
  const confirmed = sources?.confirmed?.sourceId === selectedSource ? sources.confirmed : undefined;
  const linked = selectedSource !== "";
  const fields = linked ? sourceFields : manualFields;
  const setFields = linked ? setSourceFields : setManualFields;
  const unavailable = linked && !source;
  const stale = (sources?.needsReview && selectedSource === sources.previousSourceId) ||
    (!!confirmed && (unavailable || (!!preview && preview.sourceRevision !== confirmed.sourceRevision)));
  const binding = confirmed && !stale && sameCondition(fields, confirmed.condition) ? confirmed.binding : undefined;
  const pending = busy || !!sourceAction;
  const loading = !sources && !loadError;
  const defaultSource = sources?.confirmed?.sourceId ?? sources?.previousSourceId ?? sources?.recommended ?? sources?.sources[0]?.id;
  const parsed = ege38Condition.safeParse(fields);
  const valid = parsed.success && !!ege38Rows(parsed.data);
  const currentDraft = draft && valid && sameCondition(fields, draft.condition) && draft.conditionBinding === binding &&
    languageReady && !loading && (!linked || !!binding);

  function chooseSource(id: string) {
    setSelectedSource(id);
    setSourceFields(sources?.confirmed?.sourceId === id ? sources.confirmed.condition : emptyCondition);
    setSourceError("");
    setPreview(undefined);
  }

  function reloadSources() {
    setSources(undefined);
    setLoadError(false);
    setPreview(undefined);
    setSourceConflict(false);
    setSourceError("");
    setLoadCount((count) => count + 1);
  }

  async function sendSource(action: "read" | "confirm", values: Record<string, unknown> = {}) {
    return fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, taskId, batchId, sourceId: selectedSource, ...values }) });
  }

  async function readSource() {
    setSourceAction("read");
    setSourceError("");
    try {
      const response = await sendSource("read");
      if (response.status === 404 || response.status === 409) {
        setSourceConflict(true);
        setSourceError("Упражнение изменилось или недоступно. Обновите список источников.");
        return;
      }
      if (response.status === 429) {
        setSourceError("Слишком много попыток чтения. Попробуйте позже или введите условие вручную.");
        return;
      }
      if (!response.ok) throw new Error("read condition");
      const result: EgeConditionPreview = await response.json();
      if (result.sourceRevision !== (preview?.sourceRevision ?? confirmed?.sourceRevision)) {
        setSourceFields({ variant: result.variant ?? "", text: result.text, data: result.data });
      }
      setPreview(result);
    } catch {
      setSourceError("Не удалось прочитать упражнение. Повторите попытку или введите условие вручную.");
    } finally { setSourceAction(undefined); }
  }

  async function confirmSource(condition: Ege38Condition) {
    if (!sources || !preview) return;
    setSourceAction("confirm");
    setSourceError("");
    try {
      const response = await sendSource("confirm", { sourceRevision: preview.sourceRevision,
        expectedBinding: sources.confirmed?.binding ?? sources.previousBinding, condition });
      if (response.status === 404 || response.status === 409) {
        setSourceConflict(true);
        setSourceError("Источник или сохранённое условие изменились. Обновите список и сверьте условие заново.");
        return;
      }
      if (!response.ok) throw new Error("confirm condition");
      const result: EgeConditionConfirmation = await response.json();
      setSources({ ...sources, confirmed: result, needsReview: false, previousBinding: undefined, previousSourceId: undefined });
      setSourceFields(result.condition);
    } catch {
      setSourceError("Не удалось подтвердить условие. Проверьте вариант, текст и данные таблицы или диаграммы.");
    } finally { setSourceAction(undefined); }
  }

  const sourceBusyText = sourceAction === "read" ? "Читаем упражнение…" : sourceAction === "confirm" ? "Сохраняем условие…" : "";
  const editable = !linked || !!preview;

  return <>
    <div className={styles.egeReport}>
      <div className={`${styles.actions} ${styles.egeActions}`} role="group" aria-label="Как добавить условие">
        <button type="button" className={`btn sm ${linked ? "tinted" : "secondary"}`} aria-pressed={linked}
          disabled={pending || loading || !defaultSource} onClick={() => { if (!linked && defaultSource) chooseSource(defaultSource); }}>
          Выбрать задание
        </button>
        <button type="button" className={`btn sm ${linked ? "secondary" : "tinted"}`} aria-pressed={!linked}
          disabled={pending || loading} onClick={() => { if (linked) chooseSource(""); }}>Добавить свой текст</button>
      </div>
      {linked && <label className={styles.egeField}>Источник условия
        <select className="input" value={selectedSource} disabled={pending || loading} onChange={(event) => chooseSource(event.target.value)}>
          {unavailable && <option value={selectedSource} disabled>Ранее выбранное упражнение недоступно</option>}
          {sources?.sources.map(({ id, title, section }) => <option key={id} value={id}>
            {title} · {section === "homework" ? "Домашняя работа" : "Урок"}{id === sources.recommended ? " · Предложено" : ""}
          </option>)}
        </select>
      </label>}
      {loading && <p role="status" className={styles.muted}>Загружаем список упражнений…</p>}
      {loadError && <p role="alert" className={styles.muted}>Список упражнений недоступен. Можно ввести условие вручную.</p>}
      {sources && !sources.sources.length && <p className={styles.muted}>Подходящих упражнений для условия пока нет.</p>}
      {(stale || (sources?.needsReview && !sources.confirmed)) && <p role="status" className={styles.muted}>
        Сохранённый источник изменился или недоступен. Сверьте и подтвердите условие заново либо введите его вручную.
      </p>}
      {source && <button type="button" className="btn secondary" disabled={pending || sourceConflict} onClick={() => void readSource()}>
        {stale || preview ? "Обновить из упражнения" : confirmed ? "Сверить с оригиналом" : "Прочитать упражнение"}
      </button>}
      {(loadError || sourceConflict) && <button type="button" className="btn secondary" disabled={pending} onClick={reloadSources}>
        Обновить список упражнений
      </button>}
      {sourceBusyText && <p role="status" className={styles.muted}>{sourceBusyText}</p>}
      {sourceError && <p role="alert" className={styles.muted}>{sourceError}</p>}
    </div>
    <div className={preview ? styles.egeCompare : styles.egeReport}>
      {preview && <SourceOriginal preview={preview} />}
      {(!linked || confirmed || preview) && <form className={styles.egeReport} onSubmit={(event) => {
        event.preventDefault();
        if (languageReady && valid && !currentDraft && !pending && !loading && (!linked || (binding && !sourceConflict))) void assess(parsed.data, binding);
      }}>
        {preview && !binding && <h4>Черновик условия</h4>}
        {binding && !sourceConflict && <p role="status" className={styles.muted}>Условие подтверждено и сохранено.</p>}
        <label className={styles.egeField}>Вариант задания
          <select className="input" value={fields.variant} required disabled={!editable || pending}
            onChange={(event) => setFields({ ...fields, variant: event.target.value as ConditionFields["variant"] })}>
            <option value="" disabled>Выберите вариант</option>
            <option value="38.1">38.1</option>
            <option value="38.2">38.2</option>
          </select>
        </label>
        <label className={styles.egeField}>Условие задания
          <textarea className="textarea" value={fields.text} rows={5} maxLength={6500} required readOnly={!editable || pending}
            onChange={(event) => setFields({ ...fields, text: event.target.value })} />
        </label>
        <label className={styles.egeField}>Данные таблицы или диаграммы
          <textarea className="textarea" value={fields.data} rows={3} maxLength={2500} required readOnly={!editable || pending}
            onChange={(event) => setFields({ ...fields, data: event.target.value })} />
        </label>
        <p className={styles.muted}>Сверьте тему, участников опроса, вопрос и пять пунктов плана. Внесите все пять вариантов из таблицы или диаграммы в формате «название — 23%».</p>
        {preview && !valid && <p className={styles.muted}>Черновик неполный. Проверьте вариант, условие и пять строк данных по оригиналу.</p>}
        {preview && !binding && <button type="button" className="btn primary" disabled={!valid || pending || sourceConflict}
          onClick={() => { if (valid) void confirmSource(parsed.data); }}>Подтвердить условие</button>}
        {languageReady && draft && !currentDraft && (!linked || binding) && <p role="status" className={styles.muted}>
          Условие изменилось. Запустите оценивание заново.
        </p>}
        {languageReady && !currentDraft && (!linked || binding) && <button type="submit" className="btn primary"
          disabled={!valid || pending || loading || (linked && sourceConflict)}>Оценить по критериям ЕГЭ</button>}
      </form>}
    </div>
    {currentDraft && (!linked || !sourceConflict) && <AssessmentDraft key={draft.id} draft={draft}
      approved={publishedDraftId === draft.id ? published : undefined} disabled={pending} publish={publish} />}
  </>;
}

export function Ege38Review({ languageReady, ...props }: {
  endpoint: string; taskId: string; batchId?: string;
  prompt: string; draft?: Ege38Draft; published?: Ege38Report; publishedDraftId?: string; languageReady: boolean; busy: boolean;
  assess: (condition: Ege38Condition, conditionBinding?: string) => Promise<boolean>; publish: Publish;
}) {
  return <section className={styles.egeBlock} aria-label="Оценка ЕГЭ №38">
    <div className={styles.heading}>
      <h3>ЕГЭ по английскому · №38</h3>
      <span className={styles.muted}>Правила ФИПИ 2027</span>
    </div>
    {!languageReady && <p className={styles.muted}>Подтвердите исходный текст и отправьте языковые пометки, чтобы открыть оценивание.</p>}
    <Ege38ConditionReview key={`${props.endpoint}:${props.batchId ?? ""}:${props.taskId}`} languageReady={languageReady} {...props} />
  </section>;
}
