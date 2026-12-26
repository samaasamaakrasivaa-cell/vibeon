"use client";

import { WritingContentReview } from "./WritingContentReview";
import { masterWritingMethod, legacyComparison, adjacentRepeats, sourceComparison, proposedWriting, readyForWriting, ege38Communication, type WritingDecision } from "@/lib/ege-writing-38";
import { EgeLanguageGroups } from "../ai/EgeLanguageGroups";
import { groupCounts, type LanguageChoices } from "@/lib/ege-language-groups";
import { EgeComment, EgeReportText } from "../ai/EgeReportText";

import { useEffect, useId, useState } from "react";
import { useT } from "@/lib/i18n/client";
import { EgeOriginal } from "../ai/EgeOriginal";
import { EgeSourcePicker } from "../ai/EgeSourcePicker";
import { fileEndpoint, manualSourceId, parseSourceId, type SourceUpload } from "@/lib/ege-source";
import type { EgeConditionConfirmation, EgeConditionPreview, EgeConditionState } from "@/lib/ege-condition";
import {
  ege38Language, ege38AssessmentMethod, ege38Comments, ege38Condition, ege38Criteria, ege38ManualComments, ege38Marks, ege38Overview, ege38Result, ege38Volume, headingCandidate, inspectEge38Condition,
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

type Volume = Pick<Ege38Report, "words" | "evaluatedWords" | "volume" | "uncertainBoundary">;

function VolumeInfo({ report, manual = false }: { report: Volume; manual?: boolean }) {
  const { words, evaluatedWords, volume } = report;
  return <div><strong>Формальные требования</strong><p className={styles.muted}>
    Объём по заданию — 200–250 слов, допустимый диапазон — 180–275. Слов в ответе — {words}.
    {volume === "short" && " Ответ короче допустимого объёма. Итог — 0 баллов."}
    {volume === "truncated" && ` Для оценки учтено слов — ${evaluatedWords}.`}
    {report.uncertainBoundary && (manual ? " Граница предложения неоднозначна. Сверьте первые 250 слов."
      : " Граница предложения неоднозначна. В черновике оценены первые 250 слов.")}
  </p></div>;
}

export function Ege38Published({ report }: { report: Ege38Report }) {
  const withComments = ege38Criteria.filter(({ id }) => report.comments[id]?.trim());
  if (!withComments.length && !report.overview) return <div className={styles.egePublished}>ЕГЭ №38 · {report.total}/14</div>;

  return <details className={styles.egePublished}>
    <summary>ЕГЭ №38 · {report.total}/14 · <span className={styles.egeExpand}>Раскрыть комментарии</span>
      <span className={styles.egeCollapse}>Скрыть комментарии</span></summary>
    <div className={styles.egeReport}>
      <p className={styles.muted}>Правила ФИПИ 2027</p>
      <VolumeInfo report={report} manual={report.manual} />
      {report.ambiguity && <RubricExplanation explanation={report.ambiguity} />}
      <dl className={styles.egeReport}>
        {withComments.map(({ id, label, max }) => <div key={id} className={styles.egeCriterion}>
          <dt><strong>{criterionName(id)} · {label}</strong> · {report.marks[id]}/{max}</dt>
          <dd><EgeReportText text={report.comments[id] ?? ""} /></dd>
        </div>)}
      </dl>
      {report.overview && <div className={styles.egeCriterion}>
        <strong>Общий комментарий</strong>
        <p className={styles.egeOverview}><EgeReportText text={report.overview} /></p>
      </div>}
    </div>
  </details>;
}

type Publish = (id: string, marks: Ege38Mark, comments: Ege38Report["comments"], overview?: string, choices?: LanguageChoices, decision?: WritingDecision) => Promise<boolean>;
type PublishMarks = (marks: Ege38Mark, comments: Ege38Report["comments"], overview?: string, choices?: LanguageChoices, decision?: WritingDecision) => Promise<boolean>;
const emptyComments: Ege38Report["comments"] = { k1: "", k2: "", k3: "", k4: "", k5: "" };
const zeroMarks: Ege38Mark = { k1: 0, k2: 0, k3: 0, k4: 0, k5: 0 };

function AssessmentForm({ draft, volume, approved, disabled, publish }: {
  draft?: Ege38Draft; volume: Volume; approved?: Ege38Report; disabled: boolean; publish: PublishMarks;
}) {
  const manual = !draft;
  const master = !!draft?.assessmentVersion;
  const review = draft?.review;
  const evidence = draft?.evidence;
  const confirmed = evidence && (evidence.confirmed ?? proposedWriting(evidence));
  const beforeZero = confirmed?.beforeZero;
  const [decision, setDecision] = useState<WritingDecision | undefined>(() => confirmed && {...confirmed, beforeZero:undefined});
  function revise(next: WritingDecision) {
    if (!decision || !evidence) return;
    setDecision(next);
    if (decision.styleTypes === next.styleTypes && decision.statuses.every((v,i)=>v===next.statuses[i])) return;
    const k1 = ege38Communication(next.statuses, next.styleTypes);
    setMarks(old => ({ ...old, k1 }));
    // Preserve edited explanations. Refresh generated text only where the judgement changed.
    setComments(old => {
      const sections = old.k1.split(/\n\n(?=Аспект [1-6] · )/u);
      const original = evidence.diagnostics.k1.split(/\n\n(?=Аспект [1-6] · )/u);
      next.statuses.forEach((v,i) => {
        if (decision.statuses[i] === v || !sections[i]?.startsWith("Аспект " + (i+1) + " · ")) return;
        const a = evidence.aspects[i];
        const heading = sections[i].split(" · ").slice(0,2).join(" · ");
        const label = {full:"+ раскрыт",partial:"± раскрыт частично",missing:"− отсутствует"}[v];
        sections[i] = v === a.status ? original[i] : heading + " · " + label +
          (a.alternative?.status === v ? "\n" + a.alternative.reason : "");
      });
      if (decision.styleTypes !== next.styleTypes && sections[5]?.startsWith("Аспект 6 · "))
        sections[5] = next.styleTypes === evidence.styleTypes ? original[5] : "Аспект 6 · Нейтральный стиль · типов нарушений — " + next.styleTypes;
      return { ...old, k1:sections.join("\n\n") };
    });
  }
  const [choices, setChoices] = useState(review?.confirmed ?? review?.suggested);
  const counts = review && choices && groupCounts(review, choices);
  const language = counts && ege38Language(counts.grammar, counts.vocabulary, counts.spelling, counts.punctuation, review?.ranges, master);
  function regroup(next: LanguageChoices) {
    if (!review) return;
    const c = groupCounts(review, next);
    if (!c) return;
    const { k3, k4, k5 } = ege38Language(c.grammar, c.vocabulary, c.spelling, c.punctuation, review.ranges, master);
    setChoices(next);
    setMarks(old => ({
      ...old,
      k3: old.k3 === language?.k3 ? k3 : old.k3,
      k4: old.k4 === language?.k4 ? k4 : old.k4,
      k5: old.k5 === language?.k5 ? k5 : old.k5,
    }));
    setComments(old => ({
      ...old,
      k3: old.k3.replace(/Учтено лексических ошибок · \d+/u, "Учтено лексических ошибок · " + c.vocabulary),
      k4: old.k4.replace(/Учтено грамматических ошибок · \d+/u, "Учтено грамматических ошибок · " + c.grammar),
      k5: old.k5.replace(/Учтено орфографических замечаний: \d+\. Пунктуационных: \d+/u,
        "Учтено орфографических замечаний: " + c.spelling + ". Пунктуационных: " + c.punctuation),
    }));
  }
  const [marks, setMarks] = useState<Partial<Ege38Mark>>(() => {
    if (!draft) return {};
    if (beforeZero) return beforeZero.marks;
    const saved = approved?.marks ?? draft.marks;
    return saved.k1 || !evidence ? saved : {...saved,...evidence.otherMarks};
  });
  const [comments, setComments] = useState(() => {
    if (!draft) return emptyComments;
    if (beforeZero) return beforeZero.comments;
    return approved?.comments ?? evidence?.diagnostics ?? draft.comments;
  });
  const [overview, setOverview] = useState(() => beforeZero?.overview ?? (approved ? approved.overview : draft?.overview) ?? "");
  const [confirming, setConfirming] = useState(false);
  const short = volume.volume === "short";
  const comparison = master ? sourceComparison(volume.words,volume.evaluatedWords,decision) : legacyComparison(volume.words,decision);
  const sourceZero = comparison.zero;
  const zero = sourceZero || short || marks.k1 === 0;
  const checkedMarks = ege38Marks.safeParse(marks);
  const result = zero ? ege38Result(zeroMarks) : checkedMarks.success ? ege38Result(checkedMarks.data) : undefined;
  // Hidden fields cannot be edited while a formal zero applies. Restore
  // cleared slots from the private assessment, before adding the public reason.
  const restorable = { ...comments };
  if (draft && zero) {
    for (const {id} of ege38Criteria) {
      if ((sourceZero || id !== "k1") && !restorable[id].trim())
        restorable[id] = evidence?.diagnostics[id] || draft.comments[id];
    }
  }
  const effectiveComments = sourceZero ? { ...restorable, k1:"Преподаватель подтвердил дословные совпадения с опубликованным источником на отрезках от 10 слов. Доля совпадений по подтверждённому расчёту выше 30%, поэтому К1 и итог равны нулю." } : manual && zero ? { ...emptyComments, k1: comments.k1 } : restorable;
  const checkedComments = (manual ? ege38ManualComments : ege38Comments).safeParse(effectiveComments);
  const checkedOverview = ege38Overview.safeParse(overview);
  const commentsPresent = Object.values(effectiveComments).some((value) => value.trim()) || !!overview.trim();
  const valid = comparison.valid && (decision?.matchedWords == null || (Number.isInteger(decision.matchedWords) && decision.matchedWords>=10 && decision.matchedWords<=volume.words)) && readyForWriting(evidence, decision) && !!result && checkedComments.success && checkedOverview.success;
  const isPublished = !!approved && (!evidence || JSON.stringify({...confirmed,beforeZero:undefined}) === JSON.stringify(decision)) && JSON.stringify(choices) === JSON.stringify(review?.confirmed ?? review?.suggested) && !!result && ege38Criteria.every(({ id }) =>
    result.marks[id] === approved.marks[id] && (zero && id !== "k1" || effectiveComments[id].trim() === approved.comments[id]?.trim())) &&
    (sourceZero || overview.trim() === (approved.overview ?? "").trim());

  return <>
    <div className={styles.egeReport}>
      <div className={styles.heading}>
        <h4>{isPublished ? "Утверждённая оценка" : manual ? "Ручная оценка" : "Черновик оценки"}</h4>
      </div>
      <VolumeInfo report={volume} manual={manual} />
      {manual ? <p className={styles.muted}>Выберите баллы по каждому критерию. Комментарии необязательны.</p> :
        <p className={styles.muted}>Искусственные повторы, спорные границы текста и совпадения с опубликованными источниками сверяет преподаватель.</p>}
      {decision && !master && <details>
        <summary>Совпадения с опубликованным источником · {decision.matchedWords ? decision.matchedWords + " слов" : "не проверены"}</summary>
        <label>Подтверждённое число совпавших слов
          <input className="input" type="number" min={10} max={volume.words} disabled={disabled}
            value={decision.matchedWords ?? ""} onChange={e=>revise({...decision, matchedWords:e.target.value ? Number(e.target.value) : undefined})}/>
        </label>
        <p>Учитывайте только проверенные дословные отрезки от 10 слов без двойного подсчёта. Порог обнуления строго выше 30%.</p>
        {decision.matchedWords != null && (decision.matchedWords < 10 || decision.matchedWords > volume.words || !Number.isInteger(decision.matchedWords)) && <p role="alert">Введите целое число от 10 до {volume.words} или очистите поле.</p>}
      </details>}
      {decision && master && <details>
        <summary>Совпадения с опубликованным источником · {comparison.whole == null ? "не проверено" : comparison.whole + " слов"}</summary>
        <label>Опубликованный источник
          <input className="input" disabled={disabled} maxLength={500} value={decision.publication ?? ""}
            onChange={e=>revise({...decision,publication:e.target.value,matchDecision:undefined})}/>
        </label>
        <label>Номера слов в дословных фрагментах после подсчёта, например 1–70, 242–260
          <input className="input" disabled={disabled} maxLength={2000} value={decision.sourceIntervals ?? ""}
            onChange={e=>revise({...decision,sourceIntervals:e.target.value,matchedWords:undefined,matchDecision:undefined})}/>
        </label>
        <p>В каждой части учитываются фрагменты от 10 слов без двойного подсчёта. Порог строго выше 30%.</p>
        {comparison.whole != null && <p>Вся работа · {comparison.whole}/{volume.words} · Проверяемая часть · {comparison.part}/{volume.evaluatedWords}</p>}
        {comparison.conflict && <label>Расчёты дают разные выводы. Сверьте источник и выберите решение.
          <select disabled={disabled} className="input" value={decision.matchDecision ?? ""} onChange={e=>revise({...decision,matchDecision:e.target.value==="zero"?"zero":e.target.value==="count"?"count":undefined})}>
            <option value="">Требуется сверка</option><option value="count">Оценить по критериям</option><option value="zero">Подтвердить обнуление</option>
          </select></label>}
        {!comparison.valid && <p role="alert">Укажите источник, проверьте границы и подтвердите решение при расхождении.</p>}
      </details>}
      {sourceZero && <p role="alert">{effectiveComments.k1}</p>}
      {evidence && decision && <WritingContentReview evidence={evidence} decision={decision} disabled={disabled} change={revise} />}
      {draft && result && !short && <p role="status">Предложение ИИ · {draft.total}/14 → текущий итог · {result.total}/14. Сверьте пояснения перед утверждением.</p>}
      {review && choices && !zero && <>
        <EgeLanguageGroups review={review} choices={choices} change={regroup} disabled={disabled} />
        {language && <p className={styles.muted}>По группам ошибок · К3 {language.k3}/3 · К4 {language.k4}/3 · К5 {language.k5}/2.
          При изменении групп отличающиеся ручные баллы сохранятся.
          {(["k3","k4","k5"] as const).some(k => language[k] !== marks[k]) && <button type="button" className="btn secondary sm" disabled={disabled}
            onClick={() => setMarks({ ...marks, k3: language.k3, k4: language.k4, k5: language.k5 })}>Применить расчёт К3–К5</button>}</p>}
      </>}
      {!zero && (language ? language.ambiguity : draft?.ambiguity) &&
        <RubricExplanation explanation={(language ? language.ambiguity : draft?.ambiguity)!} />}
      {zero && manual && <p className={styles.muted}>При К1 = 0 итог равен 0. Критерии К2–К5 не оцениваются.</p>}
      {zero && !short && !manual && <p className={styles.muted}>При К1 = 0 итог и остальные баллы обнуляются.</p>}
      {!sourceZero && ege38Criteria.map(({ id, label, max }) => <div key={id} className={styles.egeCriterion}>
        <label className={styles.egeScore}>
          <strong>{criterionName(id)} · {label}</strong>
          <select className="input" aria-label={`${criterionName(id)} · Балл`} value={result?.marks[id] ?? marks[id] ?? ""}
            disabled={disabled || short || (id !== "k1" && zero)}
            onChange={(event) => setMarks({ ...marks, [id]: event.target.value === "" ? undefined : Number(event.target.value) })}>
            {manual && <option value="">Выберите балл</option>}
            {Array.from({ length: max + 1 }, (_, n) => <option key={n} value={n}>{n}/{max}</option>)}
          </select>
        </label>
        {(!zero || id === "k1") && <EgeComment label={"Комментарий к " + criterionName(id)}
          value={comments[id]} rows={!manual && id === "k1" && !short ? 12 : 3} maxLength={2500} required={!manual} disabled={disabled}
          change={(text) => setComments({ ...comments, [id]: text })} />}
      </div>)}
      {result && <output aria-live="polite" className={styles.status}>Итоговая оценка · {result.total}/14</output>}
      {draft && !short && !sourceZero && <EgeComment label="Общий комментарий и рекомендации"
        value={overview} rows={4} maxLength={1200} disabled={disabled} change={setOverview} />}
      {isPublished ? <p className={styles.muted} role="status">Оценка показана ученику.</p> :
        <button type="button" className="btn primary" disabled={disabled || !valid}
          onClick={() => setConfirming(true)}>Утвердить оценку</button>}
      {!valid && !manual && <p className={styles.muted}>{readyForWriting(evidence,decision) ? "Добавьте комментарий к каждому критерию." : "Подтвердите проверку спорных данных в К1."}</p>}
    </div>
    {confirming && result && <WritingAnnotationDialog title="Утвердить оценку ЕГЭ №38" anchor={undefined}
      onClose={() => { if (!disabled) setConfirming(false); }}>
      <div className={styles.noteForm}>
        {review && <p>Подтверждаю группировку повторов по текущей работе.</p>}
        <p>Ученик увидит {result.total}/14{commentsPresent ? " и заполненные комментарии" : ""}.</p>
        <div className={`${styles.actions} ${styles.egeActions}`}>
          <button type="button" className="btn primary sm" disabled={disabled || !valid}
            onClick={async () => {
              if (!checkedComments.success || !checkedOverview.success) return;
              const confirmation = decision && zero && checkedMarks.success
                ? {...decision, beforeZero:{marks:checkedMarks.data,comments:restorable,overview:checkedOverview.data}} : decision;
              const published = await publish(result.marks, checkedComments.data, sourceZero ? "" : checkedOverview.data, choices, confirmation);
              if (published || manual) setConfirming(false);
            }}>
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

function Ege38ConditionReview({ master, omitHeading, originalText, endpoint, taskId, batchId, prompt, draft, published, publishedDraftId, languageReady, busy, assess, publish }: {
  master?: boolean; endpoint: string; taskId: string; batchId?: string;
  omitHeading?: boolean; originalText: string; prompt: string; draft?: Ege38Draft; published?: Ege38Report; publishedDraftId?: string; languageReady: boolean; busy: boolean;
  assess: (condition: Ege38Condition, conditionBinding?: string, repeats?: number[], omitHeading?: boolean) => Promise<string | undefined>; publish: Publish;
}) {
  const { lang } = useT();
  const candidates = adjacentRepeats(originalText);
  const [repeats,setRepeats] = useState<number[]>(draft?.repeats ?? []);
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
  const [assessmentError, setAssessmentError] = useState<string>();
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
        setSelectedSource(state.confirmed?.sourceId ?? state.previousSourceId ?? (hasManualDraft ? "" : state.recommended ?? manualSourceId));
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
  function setFields(value: ConditionFields) {
    setAssessmentError(undefined);
    (linked ? setSourceFields : setManualFields)(value);
  }
  const unavailable = linked && !source && !parseSourceId(selectedSource);
  const stale = (sources?.needsReview && selectedSource === sources.previousSourceId) ||
    (!!confirmed && (unavailable || (!!preview && preview.sourceRevision !== confirmed.sourceRevision)));
  const binding = confirmed && !stale && sameCondition(fields, confirmed.condition) ? confirmed.binding : undefined;
  const pending = busy || !!sourceAction;
  const loading = !sources && !loadError;
  const fieldId = useId();
  const { variantIssue, textIssue, dataIssue, rowCount, invalidRow } = inspectEge38Condition(fields, {
    allowLegacyVariant: !!binding || (!linked && !!draft && !draft.conditionBinding && sameCondition(fields, draft.condition)),
  });
  const parsed = ege38Condition.safeParse(fields);
  const valid = parsed.success && !variantIssue && !textIssue && !dataIssue;
  const variantHint = variantIssue === "conflict" ? "Сверьте выбранный вариант с номером и видом данных в оригинале."
    : variantIssue ? "Выберите 38.1 для таблицы или 38.2 для диаграммы." : undefined;
  const textHint = textIssue && {
    missing: "Добавьте полный текст задания с вопросом и планом.",
    context: "Проверьте, указаны ли тема проекта и участники опроса.",
    question: "Добавьте вопрос опроса и строку «Choose one option» после него.",
    plan: "Проверьте заголовок «Use the following plan» и пять пунктов плана. Каждый пункт начните с новой строки и тире.",
  }[textIssue];
  const dataHint = dataIssue && {
    count: `Нужно пять вариантов. Сейчас заполнено ${rowCount}. Сверьте строки с оригиналом.`,
    format: `В строке ${invalidRow} укажите название и число от 0 до 100 в формате «название — 23%».`,
    duplicate: "Один вариант указан дважды. Сверьте названия с оригиналом.",
    length: "Оставьте в этом поле только пять строк с названиями и процентами.",
  }[dataIssue];
  const currentDraft = draft?.method === (master ? masterWritingMethod : ege38AssessmentMethod) && draft.omitHeading === omitHeading && JSON.stringify(draft.repeats??[]) === JSON.stringify(repeats) && valid && sameCondition(fields, draft.condition) && draft.conditionBinding === binding &&
    languageReady && !loading && (!linked || !!binding);

  function reloadSources() {
    setAssessmentError(undefined);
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

  async function readSource(id: string, upload?: SourceUpload) {
    if (!sources && id === manualSourceId) {
      setSelectedSource("");
      return true;
    }
    if ((preview || confirmed) && !binding && !window.confirm("Заменить несохранённый черновик?")) return false;
    setAssessmentError(undefined);
    setSourceAction("read");
    setSourceError("");
    try {
      const response = await sendSource("read", { sourceId: id });
      if (response.status === 404 || response.status === 409) {
        setSourceConflict(true);
        setSourceError("Упражнение изменилось или недоступно. Обновите список источников.");
        return false;
      }
      if (response.status === 429) {
        setSourceError("Слишком много попыток чтения. Попробуйте позже.");
        return false;
      }
      if (!response.ok) throw new Error("read condition");
      const result: EgeConditionPreview = await response.json();
      if (upload) {
        result.originalImages = upload.originalImages;
        result.text = upload.text;
        result.data = upload.data;
        result.variant = upload.variant;
      }
      const saved = sources?.confirmed;
      setSelectedSource(id);
      setSourceConflict(false);
      setSourceFields(saved && saved.sourceId === id && saved.sourceRevision === result.sourceRevision
        ? saved.condition : id === manualSourceId ? manualFields : { variant: result.variant ?? "", text: result.text, data: result.data });
      setPreview(result);
      return true;
    } catch {
      setSourceError("Не удалось прочитать упражнение. Повторите попытку или введите условие вручную.");
      return false;
    } finally { setSourceAction(undefined); }
  }

  async function confirmSource(condition: Ege38Condition) {
    if (!sources || !(preview ?? confirmed)) return;
    setSourceAction("confirm");
    setSourceError("");
    try {
      const response = await sendSource("confirm", { sourceRevision: preview?.sourceRevision ?? confirmed?.sourceRevision,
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
  const editable = !linked || !!preview || !!confirmed;
  const hasOriginal = preview && (preview.originalText || preview.originalImages.length > 0);

  return <>
    <div className={styles.egeReport}>
      <EgeSourcePicker cards={sources?.cards ?? []} busy={pending || loading} speaking={false} en={lang==="en"}
        value={confirmed?.sourceId ?? (preview ? selectedSource : "")}
        endpoint={fileEndpoint(endpoint, taskId, batchId, "writing")} onPick={readSource} />
      {loading && <p role="status" className={styles.muted}>Загружаем список упражнений…</p>}
      {loadError && <p role="alert" className={styles.muted}>Список упражнений недоступен. Можно ввести условие вручную.</p>}
      {sources && !sources.sources.length && <p className={styles.muted}>Подходящих упражнений для условия пока нет.</p>}
      {(stale || (sources?.needsReview && !sources.confirmed)) && <p role="status" className={styles.muted}>
        Сохранённый источник изменился или недоступен. Сверьте и подтвердите условие заново либо введите его вручную.
      </p>}
      {confirmed && !preview && parseSourceId(selectedSource)?.mode !== "file" &&
        <button type="button" className="btn secondary sm" disabled={pending || sourceConflict}
          onClick={() => void readSource(selectedSource)}>{selectedSource === manualSourceId ? "Редактировать условие" : "Сверить с оригиналом"}</button>}
      {(loadError || sourceConflict) && <button type="button" className="btn secondary" disabled={pending} onClick={reloadSources}>
        Обновить список упражнений
      </button>}
      {sourceBusyText && <p role="status" className={styles.muted}>{sourceBusyText}</p>}
      {sourceError && <p role="alert" className={styles.muted}>{sourceError}</p>}
    </div>
    <div className={hasOriginal ? styles.egeCompare : styles.egeReport}>
      {preview && <EgeOriginal text={preview.originalText} images={preview.originalImages} />}
      {(!linked || confirmed || preview) && <form className={styles.egeReport} onSubmit={(event) => {
        event.preventDefault();
        if (languageReady && valid && !currentDraft && !pending && !loading && (!linked || (binding && !sourceConflict))) {
          setAssessmentError(undefined);
          void assess(parsed.data, binding,repeats,omitHeading).then(setAssessmentError);
        }
      }}>
        {(preview || confirmed) && !binding && <h4>Черновик условия</h4>}
        {fields.text.length > 6500 && <p role="alert">Сократите условие до 6500 символов. Оставьте только относящиеся к заданию страницы.</p>}
        {binding && !sourceConflict && <p role="status" className={styles.muted}>Условие подтверждено и сохранено.</p>}
        <div className={styles.egeField}>
          <label htmlFor={`${fieldId}-variant`}>Вариант задания</label>
          <select id={`${fieldId}-variant`} className="input" value={fields.variant} required disabled={!editable || pending}
            aria-invalid={!!variantHint} aria-describedby={variantHint ? `${fieldId}-variant-hint` : undefined}
            onChange={(event) => setFields({ ...fields, variant: event.target.value as ConditionFields["variant"] })}>
            <option value="" disabled>Выберите вариант</option>
            <option value="38.1">38.1</option>
            <option value="38.2">38.2</option>
          </select>
          {variantHint && <small className={styles.muted} id={`${fieldId}-variant-hint`}>{variantHint}</small>}
        </div>
        <div className={styles.egeField}>
          <label htmlFor={`${fieldId}-text`}>Условие задания</label>
          <textarea id={`${fieldId}-text`} className="textarea" value={fields.text} rows={5} maxLength={6500} required readOnly={!editable || pending}
            placeholder="Тема проекта, участники и вопрос опроса, пять пунктов плана"
            aria-invalid={!!textHint} aria-describedby={textHint ? `${fieldId}-text-hint` : undefined}
            onChange={(event) => setFields({ ...fields, text: event.target.value })} />
          {textHint && <small className={styles.muted} id={`${fieldId}-text-hint`}>{textHint}</small>}
        </div>
        <div className={styles.egeField}>
          <label htmlFor={`${fieldId}-data`}>Данные таблицы или диаграммы</label>
          <textarea id={`${fieldId}-data`} className="textarea" value={fields.data} rows={3} maxLength={2500} required readOnly={!editable || pending}
            placeholder="Название варианта — 23%"
            aria-invalid={!!dataHint} aria-describedby={dataHint ? `${fieldId}-data-hint` : undefined}
            onChange={(event) => setFields({ ...fields, data: event.target.value })} />
          {dataHint && <small className={styles.muted} id={`${fieldId}-data-hint`}>{dataHint}</small>}
        </div>
        {(preview || confirmed) && valid && !binding && <p className={styles.muted}>Сверьте условие и проценты с оригиналом перед подтверждением.</p>}
        {!!candidates.length && <details>
          <summary>Возможные искусственные повторы · объём {ege38Volume(originalText,repeats,omitHeading).words} сл.</summary>
          <p>Отметьте только слова, добавленные ради объёма. Обычные повторы учитываются.</p>
          {candidates.slice(0,400).map(({index})=><label key={index} style={{display:"block"}}>
            <input type="checkbox" checked={repeats.includes(index)} disabled={pending}
              onChange={e=>setRepeats(e.target.checked ? [...repeats,index].sort((a,b)=>a-b) : repeats.filter(i=>i!==index))}/>
            {originalText.slice(Math.max(0,index-24),index)}<strong>{originalText.slice(index,index+12)}</strong>…
          </label>)}
        </details>}
        {(preview || confirmed) && !binding && <button type="button" className="btn primary" disabled={!valid || pending || sourceConflict}
          onClick={() => { if (valid) void confirmSource(parsed.data); }}>Подтвердить условие</button>}
        {languageReady && draft && !currentDraft && (!linked || binding) && <p role="status" className={styles.muted}>
          {draft.method === (master ? masterWritingMethod : ege38AssessmentMethod) ? "Условие изменилось. Запустите оценивание заново."
            : "Доступен новый разбор по ФИПИ. Запустите оценивание, чтобы получить его."}
        </p>}
        {languageReady && !currentDraft && (!linked || binding) && <button type="submit" className="btn primary"
          disabled={!valid || pending || loading || (linked && sourceConflict)}>Оценить по критериям ЕГЭ</button>}
        {!currentDraft && assessmentError && <p role="alert" className={styles.muted}>{assessmentError}</p>}
      </form>}
    </div>
    {currentDraft && (!linked || !sourceConflict) && <AssessmentForm key={draft.id} draft={draft} volume={draft}
      approved={publishedDraftId === draft.id ? published : undefined} disabled={pending}
      publish={(marks, comments, overview, choices, decision) => publish(draft.id, marks, comments, overview, choices, decision)} />}
  </>;
}

type AssessmentMode = "manual" | "ai";

export function Ege38Review({ originalText, attemptKey, publishManual, ...props }: {
  master?: boolean; endpoint: string; taskId: string; batchId?: string; attemptKey?: string;
  prompt: string; draft?: Ege38Draft; published?: Ege38Report; publishedDraftId?: string; languageReady: boolean; busy: boolean;
  originalText: string; assess: (condition: Ege38Condition, conditionBinding?: string, repeats?: number[], omitHeading?: boolean) => Promise<string | undefined>;
  publish: Publish; publishManual: (marks: Ege38Mark, comments: Ege38Report["comments"], omitHeading?: boolean) => Promise<boolean>;
}) {
  const heading = props.master && headingCandidate(originalText);
  const [omitHeading, setOmitHeading] = useState<boolean | undefined>(props.published?.manual ? props.published.omitHeading : props.draft?.omitHeading);
  const [fragment,setFragment] = useState(false);
  const [flow, setFlow] = useState<{ active?: AssessmentMode; manual: boolean; ai: boolean }>(() => {
    const showDraft = !!props.draft && !props.published?.manual;
    return { active: showDraft ? "ai" : undefined, manual: false, ai: showDraft };
  });
  const id = useId();
  const { busy, languageReady, published } = props;
  const modeKey = `${props.endpoint}:${props.batchId ?? ""}:${props.taskId}:${attemptKey ?? ""}`;

  function choose(mode: AssessmentMode) {
    setFlow((before) => ({ ...before, active: mode, [mode]: true }));
  }

  return <section className={styles.egeBlock} aria-label="Оценка ЕГЭ №38">
    <div className={styles.heading}>
      <h3>ЕГЭ по английскому · №38</h3>
      <span className={styles.muted}>Правила ФИПИ 2027</span>
    </div>
    {!languageReady && <p className={styles.muted}>Подтвердите исходный текст и отправьте языковые пометки, чтобы открыть оценивание.</p>}
    <label><input type="checkbox" checked={fragment} disabled={busy} onChange={e=>setFragment(e.target.checked)} /> Это учебный фрагмент</label>
    {fragment && <p role="status">Доступен языковой разбор выше. Объём, полноту задания и итоговый балл по фрагменту не оцениваем.</p>}
    <div hidden={fragment}>
    {heading && <fieldset className="grid gap-2 my-3" disabled={busy}>
      <legend>Проверьте первую строку · {heading.trim()}</legend>
      <label><input type="checkbox" checked={!!ege38Volume(originalText, [], omitHeading).begin}
        onChange={event => setOmitHeading(event.target.checked)} /> Это заголовок, исключить из объёма</label>
      <small>С первой строкой — {ege38Volume(originalText, [], false).words} сл. Без неё — {ege38Volume(originalText, [], true).words} сл. Если мысль продолжается, оставьте строку в тексте.</small>
    </fieldset>}
    <div className={`${styles.actions} ${styles.egeActions}`} role="group" aria-label="Способ выставления оценки">
      <button type="button" className={`btn ${flow.active === "manual" ? "tinted" : "secondary"}`} aria-pressed={flow.active === "manual"}
        aria-controls={`${id}-manual`} disabled={busy || !languageReady || !attemptKey} onClick={() => choose("manual")}>Выставить баллы</button>
      <button type="button" className={`btn ${flow.active === "ai" ? "tinted" : "secondary"}`} aria-pressed={flow.active === "ai"}
        aria-controls={`${id}-ai`} disabled={busy} onClick={() => choose("ai")}>Оценить с помощью ИИ</button>
    </div>
    <div id={`${id}-manual`} className={styles.egeModePanel} hidden={flow.active !== "manual" || !languageReady || !attemptKey}>
      {flow.manual && <AssessmentForm key={`${modeKey}:${attemptKey ?? ""}`} volume={ege38Volume(originalText, [], omitHeading)} approved={published?.manual ? published : undefined}
        disabled={busy || !languageReady || !attemptKey || flow.active !== "manual"} publish={(marks, comments) => publishManual(marks, comments, omitHeading)} />}
    </div>
    <div id={`${id}-ai`} className={styles.egeModePanel} hidden={flow.active !== "ai"}>
      {flow.ai && <Ege38ConditionReview key={modeKey+attemptKey} originalText={originalText} omitHeading={omitHeading} {...props} />}
    </div></div>
  </section>;
}
