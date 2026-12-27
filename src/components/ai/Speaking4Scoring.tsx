"use client";
import { pronunciationForecast } from "@/lib/speaking4-review";

import { useId, useState } from "react";
import { EgeLanguageGroups } from "./EgeLanguageGroups";
import { decisionIssue, groupCounts, type LanguageReview } from "@/lib/ege-language-groups";
import { EgeComment as Comment } from "./EgeReportText";
import { WritingAnnotationDialog } from "@/components/class/WritingAnnotationDialog";
import { soundConflict, trainingNote, manualLanguageLimit, previewSpeaking4, speaking4DraftSchema, type Speaking4Draft, type Speaking4Report } from "@/lib/speaking4-review";
import { organizationLimits, oralReviewed, penaltyCap, scoreSpeaking4 } from "@/lib/speaking4-score";
import { aspectSections, joinAspectSections } from "./speaking4-comments";
import styles from "./Speaking4Scoring.module.css";

type Input = Speaking4Draft["input"];
type ScoreProps = {
  master?: boolean;
  review?: LanguageReview;
  soundReview?: LanguageReview;
  legacy?: LanguageReview;
  recordingUrl?: string;
  mode: Input["mode"];
  lgTotal: number;
  pTotal: number;
  busy: boolean;
  draft?: Speaking4Draft;
  published?: Speaking4Report;
  onAnalyze: () => void;
  onPublish: (value: Speaking4Draft) => void;
};

const soundOptions = [
  [3, "Понятно, без грубых ошибок", "До 3 ошибок, грубых нет"],
  [2, "Есть заметные ошибки", "До 5 всего, из них до 2 грубых"],
  [1, "Много ошибок или три грубые", "До 7 всего, из них до 3 грубых"],
  [0, "Достигнут нулевой порог", "От 8 всего или от 4 грубых. Сверьте каждое место с выступлением"],
] as const;

const criteria = [
  { key: "k1", label: "К1 · Решение коммуникативной задачи", max: 4 },
  { key: "k2", label: "К2 · Организация высказывания", max: 3 },
  { key: "k3", label: "К3 · Языковое оформление", max: 3 },
] as const;
const aspectNames = ["Описание и сравнение фотографий", "Преимущества обоих типов", "Недостатки обоих типов", "Мнение и его обоснование"];
const aspectOptions = [["unknown", "Требуется проверка"], ["+", "+  Раскрыт"], ["±", "±  Частично раскрыт"], ["−", "−  Не раскрыт"]] as const;
const textFields = [
  ["summary", "Общий комментарий"], ["recommendations", "Рекомендации"],
  ["feedback", "Обратная связь ученику (EN)"], ["script", "Пример исправленного ответа"],
] as const;

function emptyDraft(mode: Input["mode"]): Speaking4Draft {
  return {
    input: { mode, aspects: ["unknown", "unknown", "unknown", "unknown"], phrases: null,
      organization: { opening: null, closing: null, logicErrors: null },
      language: { lg: null, phonetics: null, qualityCap: null } },
    comments: ["", "", ""], summary: "", recommendations: "", feedback: "", script: "",
  };
}

function Count({ label, value, max, disabled, update }: {
  label: string; value: number | null; max?: number; disabled?: boolean; update: (value: number | null) => void;
}) {
  return <label className={styles.field}>{label}
    <input className="input" type="number" min={0} max={max} step={1} value={value ?? ""} disabled={disabled}
      placeholder={label.startsWith("Верхняя") ? "Только для диапазона" : "Укажите число"} onChange={({ currentTarget: field }) => {
        if (!field.value) update(null);
        else if (Number.isSafeInteger(field.valueAsNumber) && field.validity.valid) update(field.valueAsNumber);
      }} />
  </label>;
}

function Interval({ label, value, update }: { label: string; value: Input["phrases"]; update: (value: Input["phrases"]) => void }) {
  const min = typeof value === "object" && value !== null ? value.min : value;
  const max = typeof value === "object" && value !== null ? value.max : null;
  return <div role="group" aria-label={label} className={styles.grid}>
    <Count label={label} value={min} update={(next) => update(next === null || max === null ? next : { min: next, max: Math.max(next, max) })} />
    <Count label="Верхняя граница диапазона" value={max} disabled={min === null} update={(next) => {
      if (min !== null) update(next === null ? min : { min: Math.min(min, next), max: next });
    }} />
  </div>;
}

function Presence({ label, value, update }: { label: string; value: boolean | null; update: (value: boolean | null) => void }) {
  return <label className={styles.field}>{label}
    <select className="input" value={value === null ? "" : String(value)}
      onChange={(event) => update(event.target.value === "" ? null : event.target.value === "true")}>
      <option value="">Требуется проверка</option><option value="true">Есть</option><option value="false">Отсутствует</option>
    </select>
  </label>;
}

type Counts = Input["language"]["lg"];

function ErrorCounts({ title, initial, update }: { title: string; initial: Counts; update: (value: Counts) => void }) {
  const [values, setValues] = useState<{total: number | null; gross: number | null}>(() => initial ?? { total: null, gross: null });
  function change(total: number | null, gross: number | null) {
    setValues({ total, gross });
    update(total !== null && gross !== null && gross <= total ? { total, gross } : null);
  }
  return <fieldset className={styles.record}>
    <legend>{title}</legend>
    <div className={styles.grid}>
      <Count label="Всего ошибок" value={values.total} update={(total) => change(total, values.gross)} />
      <Count label="Из них грубых" value={values.gross} max={values.total ?? undefined} update={(gross) => change(values.total, gross)} />
    </div>
    {values.total !== null && values.gross !== null && values.gross > values.total && <p role="alert">Грубых ошибок должно быть не больше общего числа.</p>}
  </fieldset>;
}

function Aspects({ input, update, notes, change, training }: {
  training: boolean;
  input: Input; update: (input: Input) => void;
  notes: string[] | undefined; change: (index: number, value: string) => void;
}) {
  return <div className={styles.aspects}>
    {input.aspects.map((aspect, index) => {
      const title = `Аспект ${index + 1}`;
      return <div className={styles.aspect} data-mark={aspect} key={title}>
        <div className={styles.row}>
          <div><span className={styles.eyebrow}>{title}</span><strong>{aspectNames[index]}</strong></div>
          <select className={styles.status} aria-label={`${title} · ${aspectNames[index]}`} value={aspect}
            onChange={(event) => {
              const aspects: Input["aspects"] = [...input.aspects];
              aspects[index] = event.target.value as Input["aspects"][number];
              update({ ...input, aspects });
            }}>{aspectOptions.map(([value, name]) => <option value={value} key={value}>{name}</option>)}</select>
        </div>
        {training && !index && <p>{trainingNote}</p>}
        {notes && <Comment label={`Комментарий к аспекту ${index + 1}`} value={notes[index]} change={(v) => change(index, v)} />}
      </div>;
    })}
  </div>;
}

function PointScale({ label, value, max, ceiling = max, disabled, select }: {
  ceiling?: number;
  label: string; value?: number | null; max: number; disabled?: boolean; select: (score: number) => void;
}) {
  return <div role="group" aria-label={label} className={styles.scale}>
    {Array.from({ length: max + 1 }, (_, score) =>
      <button key={score} type="button" disabled={disabled || score > ceiling} aria-pressed={score === value}
        aria-label={`${label} · ${score} из ${max}`} onClick={() => select(score)}>{score}</button>)}
  </div>;
}

function OrganizationHint({ input, manual, override }: { input: Input; manual: boolean; override: boolean }) {
  const { opening, closing, logicErrors } = input.organization;
  const { composition, logic, k2 } = organizationLimits(input.organization);
  const show = ({ min, max }: typeof k2) => (min === max ? min : min + "–" + max) + "/3";
  const missing = opening === false && closing === false ? "нет обращения к другу и завершения" :
    closing === false ? "нет заключительной фразы" : opening === false ? "нет вступления с обращением к другу" : "";
  const check = opening === null || closing === null;
  const label = override ? "Расчётный ориентир" : oralReviewed(input) ? "Расчёт К2" : "К2 по тексту";
  return <div className={styles.mode} aria-live="polite">
    {manual || input.alternatives?.length ? <b>{manual ? "Шкала К2 · до 3 баллов" : "Сверьте К2 по каждому варианту ответа"}</b> : <>
      <b>{label} · {show(k2)}</b>
      <p>{check ? "Сверьте вступление и завершение" : missing ? "Композиция — " + missing : "Есть обращение к другу и завершение"}.
        {" "}Предел за композицию — {show(composition)}. За логику и связки — {show(logic)}.</p>
      {missing && !check && composition.max === 1 && logic.min > 1 &&
        <p>Даже без других ошибок за К2 можно получить только 1 балл. {closing === false ?
          "Завершить сообщение можно так — That’s all for now. Talk to you soon!" : "Можно начать с обращения — Hi, Alex!"}</p>}
      {logicErrors == null && <p>Уточните число ошибок в логике и связках.</p>}
      {override && <p>На шкале выбран балл преподавателя.</p>}
    </>}
    <details open={manual}>
      <summary>Как считается К2</summary>
      <p>Берём меньший из двух пределов. Вступление с обращением и подходящее завершение дают предел 3 балла. Если есть только один элемент, предел 1 балл. Если нет обоих, 0.</p>
      <p>Логика и связки · 0–1 ошибка — 3 балла, 2–3 — 2, 4–5 — 1, от 6 — 0. Пропущенное вступление или завершение второй раз не учитываем.</p>
    </details>
  </div>;
}

function ScoreEditor({ master, initial, strict = false, manual, busy, onPublish, recordingUrl, review: savedReview, legacy, soundReview }: {
  master?: boolean;
  review?: LanguageReview;
  soundReview?: LanguageReview;
  legacy?: LanguageReview;
  recordingUrl?: string;
  strict?: boolean; initial: Speaking4Draft; manual: boolean; busy: boolean; onPublish: ScoreProps["onPublish"];
}) {
  const [audioFailed, failAudio] = useState(false);
  const [draft, setDraft] = useState(initial);
  const review = savedReview ?? (draft.choices ? legacy : undefined);
  const selected: Speaking4Draft = { ...draft, rubricMode: strict ? "vibeon" : undefined };
  const depth = draft.teacherDepth ?? draft.depth;
  const [savedMarks, setMarks] = useState<Partial<NonNullable<Speaking4Draft["manual"]>>>(() => initial.manual ?? {});
  const training = strict && depth === "basic";
  const [followSound, setFollowSound] = useState(false);
  const { input } = draft;
  const { organization, language } = input;
  const sound = language.phoneticsCap ?? (language.phonetics ? penaltyCap(language.phonetics) : null);
  const recommended = sound != null && language.lg && language.qualityCap != null
    ? manualLanguageLimit(language) : undefined;
  const marks = { ...savedMarks };
  if (followSound && !manual) marks.k3 = recommended;
  const [override, setOverride] = useState(!!initial.manual);
  const [confirm, setConfirm] = useState(false);
  const { k1, k2, k3 } = marks;
  const editMarks = manual || override;
  const manualScore = k1 === 0 ? { k1: 0, k2: 0, k3: 0 } :
    k1 !== undefined && k2 !== undefined && k3 !== undefined ? { k1, k2, k3 } : undefined;
  const [sections] = useState(() => manual ? null : aspectSections(initial.comments[0]));
  const [notes, setNotes] = useState(sections?.bodies);
  const comments: Speaking4Draft["comments"] = [...draft.comments];
  if (sections && notes) {
    comments[0] = joinAspectSections(sections.titles, notes, input.aspects);
  }
  function changeNote(index: number, text: string) {
    setNotes((current) => current?.map((note, i) => i === index ? text : note));
  }
  const value = { ...selected, comments, choices: draft.choices ?? review?.confirmed ?? review?.suggested, manual: editMarks ? manualScore : undefined };
  const parsed = speaking4DraftSchema.safeParse(value);
  const preview = parsed.success && (!editMarks || manualScore) ? previewSpeaking4(parsed.data) : null;
  const unresolved = preview?.k1 === 0 ? undefined : (review && value.choices && decisionIssue(review,value.choices,true)) ||
    (soundReview && draft.soundChoices && decisionIssue(soundReview,draft.soundChoices,true)) ||
    (!draft.soundChoices && soundConflict(soundReview,input) && !draft.soundNote?.trim() && "Сверьте фонетические пометки и поясните расхождение.");
  const conditional = !oralReviewed(input);
  const estimating = input.spokenSource === "estimate";
  const scored = !manual && parsed.success ? scoreSpeaking4(parsed.data.input) : null;
  const contentLimit = scored?.range?.k1.max;
  const original = manual ? null : previewSpeaking4({...initial,checkedReadings:true});
  const range = preview?.range;
  const outcome = range && (master ? conditional : estimating) && preview?.k1 ? `до ${range[1]}/10` : range ? `${range[0] === range[1] ? range[0] : `${range[0]}–${range[1]}`}/10` : "";
  const noAnswer = input.response === "none";
  const automatic = { k1: scored?.k1 ?? scored?.k1Text, k2: scored?.k2 ?? scored?.k2Text, k3: sound == null ? undefined : recommended ?? scored?.k3 };
  const zeroK1 = (editMarks ? k1 : automatic.k1) === 0;
  function choose(key: typeof criteria[number]["key"], score: number) {
    const previous = editMarks ? marks : {
      k1: automatic.k1 ?? undefined, k2: zeroK1 ? undefined : automatic.k2 ?? undefined, k3: zeroK1 ? undefined : automatic.k3 ?? undefined,
    };
    if (key === "k3") setFollowSound(false);
    setMarks({ ...(editMarks && key !== "k1" ? savedMarks : previous), [key]: score });
    setOverride(true);
  }
  function comment(index: number) {
    return <Comment label={`Комментарий к К${index + 1}`} value={comments[index]} change={(text) => {
      const next: Speaking4Draft["comments"] = [...comments];
      next[index] = text;
      setDraft({ ...draft, comments: next });
    }} />;
  }
  const tooLong = comments[0].length > 6000;
  const limit = manualLanguageLimit(language);
  const breakdown = preview && <p className={styles.breakdown}>
    <span>К1 · {preview.k1}/4</span><span>К2 · {preview.k2}/3</span><span>К3 · {preview.k3 === null ? estimating ? "ориентир до " + (manualScore?.k3 ?? limit) + "/3" : "ожидает проверки" : preview.k3 + "/3"}</span>
  </p>;
  const result = <span className={styles.summaryOutput}>
    {outcome ? <>{estimating ? "Ориентир" : conditional ? "Условный результат" : "Итоговая оценка"} <strong>{outcome}</strong></> :
      draft.readings?.length && !draft.checkedReadings ? "Подтвердите трактовку в К1" :
      strict && input.aspects[0] === "unknown" ? "Уточните статус аспекта 1 в К1" :
      manualScore && contentLimit != null && manualScore.k1 > contentLimit ? "Сверьте балл К1 с аспектами и объёмом" :
      tooLong ? "Сократите комментарии к К1" : input.response === "fragment" ? "Только локальный разбор. По фрагменту нельзя оценить объём и завершение." : input.response === "unavailable" ? "Ответ недоступен" :
      manualScore && manualScore.k3 > limit ? `По текущим данным максимум за К3 — ${limit}/3. Уточните балл или проверьте подсчёт.` :
      (input.spokenSource || (!conditional && !editMarks)) && !language.phonetics && language.phoneticsCap == null ? "Выберите оценку произношения в К3" :
      editMarks ? "Выберите баллы по каждому критерию" : "Уточните данные для оценки"}
  </span>;
  function update(input: Input) {
    setDraft((current) => ({ ...current, checkedReadings: current.input.aspects === input.aspects ? current.checkedReadings : undefined,
      soundChoices: input.audioReviewed ? current.soundChoices : undefined, soundNote: current.input.language.phonetics === input.language.phonetics && current.input.language.phoneticsCap === input.language.phoneticsCap ? current.soundNote : undefined, input: input.audioReviewed || input.spokenSource ? input : {
      ...input, language: { ...input.language, phonetics: null, phoneticsCap: undefined },
      alternatives: input.alternatives?.map((alternative) => ({ ...alternative, evidence: { ...alternative.evidence,
        language: { ...alternative.evidence.language, phonetics: null, phoneticsCap: undefined } } })),
    } }));
  }

  function applySound(choices: Speaking4Draft["soundChoices"]) {
    if (!soundReview) return;
    const counts = choices && groupCounts(soundReview,choices);
    setFollowSound(true);
    setDraft({ ...draft, soundChoices:choices, soundNote:undefined, input:{ ...input, language:{ ...language,
      phoneticsCap:undefined, phonetics:counts ? { total:counts.total,gross:counts.gross } : null } } });
  }
  function selectSound(next: Input["language"]) {
    setDraft(current => ({ ...current, soundChoices:undefined }));
    setFollowSound(true);
    update({ ...input, language: next, spokenSource:!master ? input.spokenSource : input.mode === "typed" && (next.phonetics || next.phoneticsCap != null)
      ? input.spokenSource ?? "estimate" : undefined });
    if (editMarks && input.mode === "typed" && (next.phonetics || next.phoneticsCap != null)) {
      // Preserve K1 and K2 even if the teacher adjusted the proposal first.
      setMarks(previous => ({ ...previous, k3: manualLanguageLimit(next) }));
    }
  }

  return <>
    <fieldset className={styles.editor} disabled={busy}>
      <legend>{manual ? "Ручная оценка" : "Черновик оценки"}</legend>
      <section className={styles.section}>
        <div className={styles.row}>
          <h4>Формальные требования</h4>
          <span className={styles.badge}>{input.mode === "audio" ? "Аудиозапись" : "Текстовый ответ"}</span>
        </div>
        {!manual && <>
          <p>Ориентир — <strong>12–15 фраз</strong>. Если число точное, оставьте второе поле пустым.</p>
          <Interval label="Число фраз" value={input.phrases} update={(phrases) => update({ ...input, phrases })} />
          {notes && <Comment label="Комментарий к объёму" rows={2} value={notes[4]} change={(v) => changeNote(4, v)} />}
          <label className={styles.field}>Полнота ответа
            <select className="input" value={input.response ?? "present"} onChange={(event) => {
              const response = event.target.value as Input["response"];
              update({ ...input, response, ...(response === "fragment" ? { phrases: null, organization: { ...organization, closing: null }, spokenSource: undefined, language: { ...language, phonetics: null, phoneticsCap: undefined } } : {}), audioReviewed: response === "present" && !!input.audioReviewed });
            }}>
              <option value="present">Полный ответ</option>{input.mode === "audio" && <option value="none">Подтверждено отсутствие ответа</option>}
              <option value="fragment">Учебный фрагмент или обрыв записи</option>
              <option value="unavailable">Ответ недоступен для проверки</option>
            </select>
          </label>
        </>}
        {input.mode === "audio" && recordingUrl && <audio aria-label="Последняя запись ответа" controls preload="none"
          style={{ width: "100%", minWidth: 0 }} src={recordingUrl} onCanPlay={() => failAudio(false)}
          onError={() => { failAudio(true); update({ ...input, audioReviewed: false }); }} />}
        {audioFailed && <p role="alert">Запись не воспроизводится. Проверьте доступ к аудио. Произношение не оценено.</p>}
        {input.mode === "audio" && <label className={styles.check}>
          <input type="checkbox" checked={!!input.audioReviewed} disabled={!recordingUrl || audioFailed || noAnswer || input.response === "unavailable" || input.response === "fragment"} onChange={(event) => {
            const audioReviewed = event.target.checked;
            update({ ...input, audioReviewed, language: { ...language, phonetics: audioReviewed ? language.phonetics : null } });
          }} />Я прослушал запись и проверил устное исполнение
        </label>}
        {conditional && !zeroK1 && !noAnswer && <p className={styles.notice}>
          {estimating ? "Ориентир по опыту преподавателя. Исполнение этого ответа не проверялось." :
            input.mode === "typed" ? "В К3 можно указать оценку произношения. Без неё результат по тексту условный." :
              "Без проверки устного исполнения результат условный. Балл К3 задаёт верхнюю границу."}
        </p>}
        {scored?.limitations.length ? <details><summary>Как учитываются объём и устное исполнение</summary>
          <ul className={styles.limitations}>{scored.limitations.map((item, index) => <li key={index}>{item}</li>)}</ul>
        </details> : null}
      </section>

      <div className={styles.mode}>
        <div className={styles.row}>
          <h4>{editMarks ? "Баллы преподавателя" : "Расчёт по критериям"}</h4>
          {result}
        </div>
        {!manual && (override ? <div className={styles.row}>
          <span>Баллы заданы вручную. Изменение аспектов их не пересчитает.</span>
          <button type="button" className="btn secondary sm" onClick={() => setOverride(false)}>Вернуть расчёт</button>
        </div> : <p>Для ручной оценки нажмите на нужный балл. Проверьте все три критерия.</p>)}
        {noAnswer ? <p>При отсутствии ответа все баллы равны нулю.</p> :
          zeroK1 && <p>При нуле за К1 остальные критерии автоматически получают ноль.</p>}
        {original && preview && <p className={styles.muted}>Было · К1 {original.k1}, К2 {original.k2}, К3 {original.k3 ?? "по записи"}.
          Сейчас · К1 {preview.k1}, К2 {preview.k2}, К3 {preview.k3 ?? "по записи"}.</p>}
        {scored?.status !== "unavailable" && scored?.range && !preview && !editMarks && <p>Предварительно — {scored.range.total.min}–{scored.range.total.max} из 10.
          Укажите точное число фраз и ошибок связи, очистите верхние границы и проверьте заполнение полей.</p>}
      </div>

      {criteria.map(({ key, label, max }, index) => {
        const locked = noAnswer || (zeroK1 && key !== "k1");
        const points = locked ? 0 : editMarks ? marks[key] : automatic[key];
        const [code, title] = label.split(" · ");
        return <section key={key} className={styles.section} aria-label={label}>
          <div className={styles.row}>
            <h4><span className={styles.badge}>{code}</span>{title}</h4>
            <PointScale label={code} ceiling={key === "k1" ? contentLimit : undefined} value={points} max={max} disabled={locked} select={(n) => choose(key, n)} />
          </div>
          {key === "k3" && !locked && recommended != null && <p className={styles.muted} aria-live="polite">
            {editMarks && points !== recommended ? "Рекомендуем " + recommended + "/3. " : ""}
            {estimating ? "Ориентир по опыту общения. " : ""}
            Лексика и грамматика · {penaltyCap(language.lg!)}/3. Качество языка · {language.wordSalad ? 0 : language.qualityCap}/3. Произношение · {sound}/3. Берём меньший балл.
          </p>}
          {key === "k3" && conditional && !estimating && !locked && scored?.k3LgCeiling != null &&
            <p className={styles.muted}>По лексике и грамматике — до {scored.k3LgCeiling} из 3.</p>}
          {!master && key === "k3" && conditional && !estimating && preview && preview.k1 > 0 && preview.k2 > 0 && !input.alternatives?.length &&
            <p className={styles.muted}>Если после прослушивания К1 и К2 сохранятся, итог составит {preview.k1 + preview.k2}
              {preview.range[1] > preview.k1 + preview.k2 && `–${preview.range[1]}`} из 10.</p>}
          {master && key === "k3" && conditional && !estimating && preview && preview.k1 > 0 &&
            <p className={styles.muted}>{pronunciationForecast(preview.range[1],preview.k1,preview.k2)}</p>}
          {!manual && key === "k1" && <>
            {strict && <fieldset className={styles.record}>
              <legend>Глубина сравнения · аспект 1</legend>
              {input.aspects[0] === "unknown" && <p role="alert">Сверьте ответ и выберите статус аспекта 1 перед утверждением.</p>}
              {contentLimit != null && contentLimit < 4 && <p className={styles.muted}>По текущим аспектам и объёму максимум за К1 — {contentLimit}/4.</p>}
              <div className={styles.actions}>
                {([["basic", "Поверхностное или смешанное"], ["developed", "Раскрыто различие способов"]] as const)
                  .map(([level, title]) => <button key={level} type="button" className={`btn sm ${depth === level ? "tinted" : "secondary"}`}
                    aria-pressed={depth === level} onClick={() => {
                      if (depth === level) return;
                      setDraft({ ...draft, teacherDepth: level });
                    }}>{title}</button>)}
              </div>
              <p className={styles.muted}>{!depth ? "Глубину можно отметить для тренировки. На балл это не влияет." :
                "Сверьте с подходом ученика. Пункты 2 и 3 задают общий предмет сравнения."}</p>
            </fieldset>}
            {draft.readings?.map(r => {
              function prediction(mark: typeof r.other) {
                if (!parsed.success) return "уточните данные";
                const aspects: Input["aspects"] = [...input.aspects];
                aspects[r.index] = mark;
                const band = scoreSpeaking4({...input,aspects}).range;
                return band ? `К1 · ${band.k1.min}–${band.k1.max}, итог · ${band.total.min}–${band.total.max}/10` : "уточните данные";
              }
              return <details key={r.index} className={styles.notice}>
                <summary>ⓘ Неоднозначная трактовка · А{r.index+1} · Узнать больше</summary>
                <p>Предложение ИИ · {r.proposed} · {prediction(r.proposed)}</p><p>{r.original}</p>
                <p>Другая трактовка · {r.other} · {prediction(r.other)}</p><p>{r.alternative}</p>
              </details>;
            })}
            <Aspects input={input} training={training} update={next=>{
              for (const r of draft.readings ?? []) {
                const status = next.aspects[r.index];
                if (status !== input.aspects[r.index] && notes)
                  changeNote(r.index, status === r.other ? r.alternative : status === r.proposed ? r.original : "");
              }
              update(next);
            }}
              notes={notes} change={changeNote} />
            {!!draft.readings?.length && <label><input type="checkbox" checked={!!draft.checkedReadings}
              onChange={e=>setDraft({...draft,checkedReadings:e.target.checked})} /> Я сверил спорные трактовки и выбрал статусы аспектов.</label>}
          </>}
          {key === "k1" && tooLong && <p role="alert">Комментарии к аспектам и объёму занимают {comments[0].length} из 6000 знаков. Сократите текст.</p>}
          {key === "k2" && !locked && <OrganizationHint input={input} manual={manual} override={override} />}
          {!manual && key === "k2" && <>
            <div className={styles.grid}>
              <Presence label="Вступление с обращением" value={organization.opening}
                update={(opening) => update({ ...input, organization: { ...organization, opening } })} />
              <Presence label="Подходящее завершение" value={organization.closing}
                update={(closing) => update({ ...input, organization: { ...organization, closing } })} />
            </div>
            <Interval label="Число ошибок логики и связок" value={organization.logicErrors}
              update={(logicErrors) => update({ ...input, organization: { ...organization, logicErrors } })} />
          </>}
          {!manual && key === "k3" && <>
            {legacy && !savedReview && <div className={styles.notice}>
              {!draft.choices ? <>
                <p>Можно разобрать повторы по утверждённым пометкам без ИИ. Заново отметьте, какие ошибки грубые.</p>
                <button type="button" className="btn secondary sm" onClick={() => {
                  const counts = groupCounts(legacy)!;
                  setDraft({ ...draft, choices: legacy.suggested, input: { ...input, language: {
                    ...language, lg: { total: counts.total, gross: counts.gross } } } });
                }}>Разобрать повторы вручную</button>
              </> : <>
                <p>В исходном черновике грубых ошибок — {initial.input.language.lg?.gross ?? "не указано"}. Сверьте каждую позицию и отметьте грубые перед утверждением.</p>
                <button type="button" className="btn secondary sm" onClick={() =>
                  setDraft({ ...draft, choices: undefined, input: { ...input, language: { ...language, lg: initial.input.language.lg } } })}>
                  Вернуть прежний подсчёт
                </button>
              </>}
            </div>}
            {review?.entries.length ? <EgeLanguageGroups speaking review={review} choices={draft.choices ?? review.confirmed ?? review.suggested} change={choices => {
              const counts = groupCounts(review, choices);
              if (!counts) return;
              const lg = { total: counts.total, gross: counts.gross };
              if (override && !manual) setFollowSound(true);
              setDraft({ ...draft, choices, input: { ...input, language: { ...language, lg } } });
            }} /> : <ErrorCounts title="Лексика и грамматика" initial={language.lg} update={(lg) => update({ ...input, language: { ...language, lg } })} />}
          </>}
          {!master && key === "k3" && !locked && input.mode === "typed" && <fieldset className={styles.record}>
            <legend>Произношение · текстовый ответ</legend>
            <div className={styles.actions}>
              {([["estimate", "По опыту общения"], ["live", "По выступлению"], [undefined, "Без оценки"]] as const)
                .map(([source, label]) => <button key={label} type="button" className={`btn sm ${input.spokenSource === source ? "tinted" : "secondary"}`}
                  aria-pressed={input.spokenSource === source} onClick={() => {
                    if (input.spokenSource === source) return;
                    update({ ...input, spokenSource: source, language: { ...language, phoneticsCap: undefined, phonetics: null } });
                    if (editMarks && input.spokenSource) setMarks(previous => ({ ...previous, k3: undefined }));
                  }}>{label}</button>)}
            </div>
            <p className={styles.muted}>{estimating ? "Выберите ориентир от 0 до 3. Ученик увидит предварительный результат с пометкой, что выступление не проверялось." :
              input.spokenSource === "live" ? "Подтверждаю, что слышал(а) выступление по этому тексту и проверил(а) связность и объём речи за первые 3 минуты." :
                "Если вы слышали выступление, выберите «По выступлению». Для прогноза без прослушивания выберите «По опыту общения»."}</p>
          </fieldset>}
          {key === "k3" && !locked && (master ? input.mode === "typed" || input.audioReviewed : input.spokenSource || (!manual && input.audioReviewed)) && <>
              <fieldset className={styles.record}>
                <legend>Произношение · предел К3</legend>
                {master && input.mode === "typed" && <p className={styles.muted}>Для текста балл служит ориентиром. Если вы слышали выступление, можно подтвердить его ниже.</p>}
                <div className={styles.grid}>
                  {soundOptions.map(([cap, title, hint]) => <button key={cap} type="button" className={styles.sound}
                    aria-pressed={language.phoneticsCap === cap}
                    onClick={() => selectSound({ ...language, phonetics: null, phoneticsCap: cap })}>
                    <strong>{cap} · {title}</strong>{!estimating && <span>{hint}</span>}
                  </button>)}
                </div>
                {master && input.mode === "typed" && <>
                  <button type="button" className="btn secondary sm" onClick={()=>selectSound({...language,phonetics:null,phoneticsCap:undefined})}>Без оценки</button>
                  {sound != null && <label className={styles.check}><input type="checkbox" checked={input.spokenSource==="live"}
                    onChange={e=>update({...input,spokenSource:e.target.checked ? "live" : "estimate",language:{...language,phonetics:null,phoneticsCap:sound}})}/>
                    Слышал(а) выступление и проверил(а) связность и объём речи за первые 3 минуты</label>}
                </>}
                {oralReviewed(input) && <p className={styles.muted}>Выберите наивысший подходящий вариант или введите точные числа. Грубые входят в общее количество. Акцент и помехи записи не считаются ошибками.</p>}
              </fieldset>
              {soundReview && input.audioReviewed && <>
                <button className="btn secondary sm" type="button" onClick={() => applySound(draft.soundChoices ? undefined : soundReview.suggested)}>
                  {draft.soundChoices ? "Вернуться к общему подсчёту" : "Разобрать повторы произношения по пометкам"}
                </button>
                {draft.soundChoices ? <EgeLanguageGroups speaking review={soundReview} choices={draft.soundChoices} change={applySound} />
                  : soundConflict(soundReview,input) && <label className={styles.field}>Почему пометок больше, чем зачётных ошибок
                    <textarea className="input" maxLength={300} value={draft.soundNote ?? ""} onChange={e=>setDraft({...draft,soundNote:e.target.value})}/>
                  </label>}
              </>}
              {oralReviewed(input) && !draft.soundChoices && (language.phoneticsCap != null ? <button className="btn secondary sm" type="button"
                onClick={() => selectSound({ ...language, phoneticsCap: undefined })}>
                Перейти к точному подсчёту
              </button> : <ErrorCounts title="Фонетика" initial={language.phonetics}
                update={(phonetics) => selectSound({ ...language, phonetics })} />)}
          </>}
          {!manual && key === "k3" && <>
            <label className={styles.field}>Предел по качеству языка
              <select className="input" value={language.qualityCap ?? ""} onChange={(event) => update({ ...input,
                language: { ...language, qualityCap: event.target.value === "" ? null : Number(event.target.value) as Input["language"]["qualityCap"] } })}>
                <option value="">Требуется проверка</option>
                {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n}/3</option>)}
              </select>
            </label>
            <label className={styles.check}><input type="checkbox" checked={!!language.wordSalad}
              onChange={(event) => update({ ...input, language: { ...language, wordSalad: event.target.checked } })} />
              Ответ состоит из несвязанных слов</label>
          </>}
          {(key !== "k1" || !notes) && comment(index)}
        </section>;
      })}
      <section className={styles.section}>
        <h4>Обратная связь ученику</h4>
        {value.evidence?.length ? <details><summary>Проверенные фрагменты ответа</summary>
          <ul className={styles.limitations}>{value.evidence.map((quote, index) => <li key={index}>{quote}</li>)}</ul>
        </details> : null}
        {textFields.map(([name, label]) => <Comment key={name} label={label} rows={name === "script" ? 5 : 3}
          value={value[name]} change={(text) => setDraft({ ...draft, [name]: text })} />)}
      </section>
      <div className={styles.footer}>
        <div aria-live="polite">{result}{breakdown}</div>
        {!manual && override && <button type="button" className="btn secondary sm"
          onClick={() => setOverride(false)}>Вернуть автоматический расчёт</button>}
        <button type="button" className="btn primary" disabled={!preview || !!unresolved} onClick={() => setConfirm(true)}>Утвердить результат</button>
      </div>
    </fieldset>
    {unresolved && <p role="alert">{unresolved}</p>}
    {confirm && preview && !unresolved && parsed.success && <WritingAnnotationDialog title="Утвердить результат Speaking №4" anchor={undefined} onClose={() => setConfirm(false)}>
      <div className={styles.report}>
        {breakdown}
        {strict && <strong>Тренировка VibeOn · советы по глубине сравнения</strong>}
        {editMarks && <strong>Баллы выставлены вручную.</strong>}
        {review && preview.k1 > 0 && <p>Подтверждаю группировку повторов и тяжесть ошибок по текущему ответу.</p>}
        <p>Ученик увидит {conditional ? "условный результат" : "оценку"} {outcome} и заполненные комментарии.</p>
        <div className={styles.actions}>
          <button type="button" className="btn primary sm" disabled={busy} onClick={() => { setConfirm(false); onPublish(parsed.data); }}>
            Утвердить и показать ученику
          </button>
          <button type="button" className="btn secondary sm" autoFocus onClick={() => setConfirm(false)}>Отмена</button>
        </div>
      </div>
    </WritingAnnotationDialog>}
  </>;
}

export function Speaking4Scoring({ master, recordingUrl, review, legacy, soundReview, mode, lgTotal, pTotal, busy, draft, published, onAnalyze, onPublish }: ScoreProps) {
  const [modeView, show] = useState<"manual" | "ai" | null>(() => draft ? "ai" : null);
  const [localOnly,setLocalOnly] = useState(false);
  const [strict, setStrict] = useState(!!draft?.rubricMode);
  const [openedManual, openManual] = useState(false);
  const [incomingDraft, setIncomingDraft] = useState(draft);
  const [draftKey, bumpDraftKey] = useState(0);
  const hint = useId();
  if (incomingDraft !== draft) {
    setIncomingDraft(draft);
    bumpDraftKey(draftKey + 1);
    if (draft) show("ai");
  }

  return <section className={styles.panel} aria-label="Оценивание ЕГЭ · Speaking №4">
    <h3>Оценивание ЕГЭ · Speaking №4</h3>
    <p className={styles.muted}>Утверждённые языковые пометки: лексика и грамматика — {lgTotal}{mode === "audio" ? `, произношение — ${pTotal}` : ""}.</p>
    <label><input type="checkbox" checked={localOnly} disabled={busy} onChange={e=>setLocalOnly(e.target.checked)} /> Учебный фрагмент или обрыв записи</label>
    {localOnly && <p role="status">Оставляем только доступный языковой разбор выше. Без полного ответа нельзя оценивать завершение, объём и итоговый балл.</p>}
    <div hidden={localOnly}>
    {modeView !== "manual" && <fieldset className={styles.record} disabled={busy}>
      <legend>Как оценивать сравнение</legend>
      <div className={styles.actions}>
        <button type="button" className={`btn sm ${!strict ? "primary" : "secondary"}`} aria-pressed={!strict} onClick={() => setStrict(false)}>ФИПИ · экзамен</button>
        <button type="button" className={`btn sm ${strict ? "primary" : "secondary"}`} aria-pressed={strict} onClick={() => setStrict(true)}>VibeOn · глубина сравнения</button>
      </div>
      <p className={styles.muted}>{strict ? "Оцените глубину сравнения для тренировки. Баллы в обоих режимах определяет шкала ФИПИ." :
        "Простое, уместное различие можно зачесть. Совет о глубине сам по себе балл не снижает."} Режим можно сменить без повторного запроса к ИИ.</p>
    </fieldset>}
    {published && <p role="status">Опубликованный результат доступен ученику.</p>}
    {draft && review && !review.version && <p className={styles.notice}>
      Черновик создан до регламента v2. Для новой рекомендации по тяжести и повторам выберите «Оценить заново с помощью ИИ». Сверьте изменения до публикации.
    </p>}
    {draft && !review && lgTotal > 0 && <p className={styles.notice}>
      В этом черновике есть только общее число ошибок. Чтобы сверить повторы, запустите оценку заново или откройте ручной разбор в К3. Утверждённые языковые пометки сохранятся.
    </p>}
    <div className={styles.actions}>
      <button type="button" className={`btn ${modeView === "manual" ? "tinted" : "secondary"}`} aria-pressed={modeView === "manual"}
        disabled={busy} onClick={() => { openManual(true); show("manual"); }}>Выставить баллы</button>
      <button type="button" className="btn secondary" disabled={busy} aria-describedby={hint}
        onClick={() => { show("ai"); onAnalyze(); }}>{draft ? "Оценить заново с помощью ИИ" : "Оценить с помощью ИИ"}</button>
      {draft && modeView !== "ai" && <button type="button" className="btn plain" disabled={busy} onClick={() => show("ai")}>Открыть черновик ИИ</button>}
    </div>
    {draft && <p className={styles.muted}>После успешной оценки новый черновик заменит текущий, включая ручные изменения. Ученик увидит обновления только после утверждения.</p>}
    <p className={styles.muted} id={hint}>ИИ получает обезличенный текст ответа и описания фотографий. Запись и сами фотографии остаются в VibeOn.</p>
    {openedManual && <div hidden={modeView !== "manual"}><ScoreEditor master={master} recordingUrl={recordingUrl} key={mode} initial={emptyDraft(mode)} manual busy={busy} onPublish={onPublish} /></div>}
    {draft && <div hidden={modeView !== "ai"}><ScoreEditor master={master} soundReview={soundReview} strict={strict} review={review} legacy={legacy} recordingUrl={recordingUrl} key={draftKey} initial={draft} manual={false} busy={busy} onPublish={onPublish} /></div>}
    </div>
  </section>;
}
