"use client";

import { useEffect, useState } from "react";
import { comparisonGuide, type ComparisonGuide } from "@/lib/speaking4-comparison";
import { comparisonChoices, refreshedOptions, withOptionSubjects } from "@/lib/speaking4-options";
import { useT } from "@/lib/i18n/client";
import { EgeSourcePicker } from "./EgeSourcePicker";
import { EgeOriginal } from "./EgeOriginal";
import { fileEndpoint, parseSourceId, type SourceUpload } from "@/lib/ege-source";
import {
  gradingFacts,
  speaking4Draft,
  speaking4Requirements,
  speaking4Condition,
  suggestionFacts,
  type Speaking4Condition as Condition,
  type Speaking4Confirmation,
  type Speaking4Preview,
  type Speaking4State,
} from "@/lib/ege-speaking-4";
import { Speaking4Review, type LanguageInput } from "./Speaking4Review";
import { ComparisonExamples, Speaking4Suggestions } from "./Speaking4Suggestions";
import { Speaking4PhotoDraft } from "./Speaking4PhotoDraft";
import styles from "./Speaking4Condition.module.css";

const fields = [
  ["topic", "Тема проекта", "Точная формулировка из задания"],
  ["situation", "Ситуация и адресат", "Кому и зачем нужно оставить сообщение?"],
] as const;
const guideFields = [
  ["subject", "Предмет сравнения", 500],
  ["axis", "Основание сравнения", 180],
  ["categories", "Сопоставляемые категории", 820],
  ["statement", "Формулировка различия", 1200],
] as const;
const planLabels = ["Описание и различия", "Преимущества", "Недостатки", "Мнение"];
const facts = [
  ["who", "Кто или что изображено", "Например, two people. Возраст укажите только при уверенности."],
  ["action", "Что происходит", "Например, they are riding bikes"],
  ["place", "Где", "Если видно на снимке"],
  ["details", "Важные детали", "Что связано с темой проекта?"],
] as const;

async function request<T>(url: string, command?: unknown): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    ...(command ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) } : {}),
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export function Speaking4Condition({
  recordingUrl,
  lessonId,
  taskId,
  slot,
  batchId,
  language,
  mode,
  disabled,
}: {
  lessonId: string;
  taskId: string;
  slot?: string;
  batchId?: string;
  language?: LanguageInput;
  recordingUrl?: string;
  mode: "audio" | "typed";
  disabled?: boolean;
}) {
  const { lang } = useT();
  const endpoint = `/api/homework/${encodeURIComponent(lessonId)}/speaking4`;
  const query = new URLSearchParams({ task: taskId, ...(slot ? { slot } : {}), ...(batchId ? { batch: batchId } : {}) }).toString();
  const [state, setState] = useState<Speaking4State>();
  const [selected, select] = useState("");
  const [preview, show] = useState<Speaking4Preview>();
  const [photoPages, setPhotoPages] = useState<number[]>([]);
  const [edits, setEdits] = useState<Partial<ComparisonGuide>>({});
  const [options, setOptions] = useState<Speaking4Confirmation["options"]>();
  const [undo, setUndo] = useState<{ edits: Partial<ComparisonGuide>; options: Speaking4Confirmation["options"] }>();
  const [draft, setDraft] = useState<Condition>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, reload] = useState(0);
  useEffect(() => {
    let current = true;
    setError("");
    request<Speaking4State>(endpoint + "?" + query)
      .then((value) => {
        if (!current) return;
        setState(value);
        select(value.confirmed?.sourceId ?? value.recommended ?? taskId);
        setEdits({});
        setOptions(value.confirmed?.options);
        setUndo(undefined);
        setDraft(value.confirmed?.condition);
        show(undefined);
      })
      .catch(() => {
        if (current) setError("Не удалось открыть условие. Проверьте доступ к упражнению.");
      });
    return () => {
      current = false;
    };
  }, [endpoint, query, taskId, refresh]);

  const confirmed = state?.confirmed;
  const choices = draft ? comparisonChoices(draft.plan, draft.photos, options, draft.guide?.subject) : [];
  const priorGuide = draft?.guide;
  // Recover an empty or subject-only legacy record without mixing an edited pair with another axis.
  const generated = draft && (priorGuide?.axis || priorGuide?.categories || priorGuide?.statement ? priorGuide :
    choices[0]?.guide ?? (priorGuide?.subject ? priorGuide : comparisonGuide(draft.plan, draft.photos, draft.differences)));

  const guide = generated && { ...generated, ...edits };
  const selectedChoice = choices.find(choice => guideFields.every(([key]) => choice.guide[key] === guide?.[key]));
  const sameTask = !!confirmed && !!draft && selected === confirmed.sourceId &&
    (!preview || preview.sourceRevision === confirmed.sourceRevision) &&
    JSON.stringify(gradingFacts(draft)) === JSON.stringify(gradingFacts(confirmed.condition));
  const saved = sameTask && !Object.keys(edits).length && JSON.stringify(draft) === JSON.stringify(confirmed?.condition);
  const saveGuide = sameTask && (JSON.stringify(options) !== JSON.stringify(confirmed?.options) ||
    (!!guide?.statement && !confirmed?.condition.guide?.statement));
  const command = { taskId, slot, batchId, sourceId: selected, sourceRevision: preview?.sourceRevision ?? confirmed?.sourceRevision,
    expectedBinding: state?.previousBinding };
  const factsForAI = draft && { topic: draft.topic, plan: draft.plan, photos: draft.photos };
  const manual = JSON.stringify({ ...command, draft: factsForAI });
  const hint = !draft?.topic.trim() ? "Укажите тему проекта." :
    draft.plan.split("\n").filter(s => s.trim()).length !== 4 ? "Заполните четыре пункта плана, включая преимущества и недостатки." :
    draft.photos.some(p => !p.who.trim() || !p.action.trim()) ? "Для каждого фото укажите, кто изображён и что происходит." :
    !suggestionFacts.safeParse(factsForAI).success ? "Проверьте длину полей условия." : "";
  // Keep the confirmed teacher wording through edits to the underlying facts.
  // Choosing a new source or changing pages explicitly clears the draft instead.
  const savedGuide = draft?.guide && confirmed?.condition.guide && selected === confirmed.sourceId &&
    (!preview || preview.sourceRevision === confirmed.sourceRevision) ? draft.guide : undefined;
  const missingGuide = !guide || guideFields.some(([key]) => !guide[key].trim());
  const condition = draft && { ...draft, guide };
  async function run(action: "read" | "confirm", id = selected, upload?: SourceUpload) {
    if (!state || busy || !id) return false;
    if (action === "read" && draft && !saved && !window.confirm("Заменить несохранённый черновик?")) return false;
    const command = { taskId, slot, batchId, sourceId: id, action };
    setBusy(true);
    setError("");
    try {
      if (action === "read") {
        const data = await request<Speaking4Preview>(endpoint, command);
        if (upload) {
          data.text = upload.text;
          data.originalText = upload.text;
          data.draft = speaking4Draft(upload.text);
          data.originalImages = upload.originalImages;
        }
        select(id);
        setPhotoPages(data.originalImages.length > 2 ? [] : data.originalImages.map((_, i) => i));
        show(data);
        setEdits({});
        const current = confirmed?.sourceId === id && confirmed.sourceRevision === data.sourceRevision;
        setOptions(current ? confirmed.options : undefined);
        setUndo(undefined);
        setDraft(current ? confirmed.condition : data.draft);
      } else {
        const value = await request<Speaking4Confirmation>(endpoint, {
          ...command,
          sourceRevision: preview?.sourceRevision ?? confirmed?.sourceRevision,
          expectedBinding: state.previousBinding,
          options,
          condition,
        });
        setState({ ...state, confirmed: value, previousBinding: value.editRevision ?? value.binding });
        setEdits({});
        setOptions(value.options);
        setUndo(undefined);
        setDraft(value.condition);
      }
      return true;
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      setError(
        code === "409"
          ? "Условие изменилось. Обновите данные и сверьте их ещё раз."
          : code === "429"
            ? "Слишком много запросов. Попробуйте позже."
            : code === "422"
              ? "Проверьте доступ к выбранным материалам или выберите другие слайды."
              : "Не удалось обработать условие. Попробуйте ещё раз.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  function togglePhotoPage(index: number) {
    if (!draft) return;
    if (
      (draft.differences?.trim() || draft.photos.some((photo) => Object.values(photo).some((value) => value.trim()))) &&
      !window.confirm("При смене страниц описания обеих фотографий будут очищены. Продолжить?")
    )
      return;
    setEdits({});
    setUndo(undefined);
    setOptions(undefined);
    setPhotoPages(photoPages.includes(index) ? photoPages.filter((page) => page !== index) : [...photoPages, index]);
    setDraft({ ...draft, photos: speaking4Draft("").photos, differences: undefined, guide: undefined });
  }
  const parsed = speaking4Condition.safeParse(condition);
  const missing =
    parsed.success || !draft
      ? []
      : parsed.error.issues.map(({ path, code }) => {
          const label =
            path[0] === "photos"
              ? `Фото ${Number(path[1]) + 1} · ${facts.find(([key]) => key === path[2])?.[1]}`
              : path[0] === "question"
                ? "Заключительный вопрос"
                : fields.find(([key]) => key === path[0])?.[1];
          if (path[0] === "plan") return "четыре пункта плана ответа";
          if (path[0] === "guide") return "сократите текст ориентира";
          if (path[0] === "differences") return "сократите описание различий";
          return code === "too_big" ? `Сократите «${label}»` : label;
        });
  const planItems = draft?.plan.split("\n") ?? [];
  const requirements = preview ? speaking4Requirements(preview.text) : [];
  function setPlanItem(index: number, value: string) {
    if (!draft) return;
    const next = Array.from({ length: 4 }, (_, position) => planItems[position] ?? "");
    next[index] = value.replace(/\s*\r?\n\s*/gu, " ");
    setOptions(undefined);
    setUndo(undefined);
    setDraft({ ...draft, guide: savedGuide, differences: undefined, plan: next.join("\n") });
  }
  return (
    <>
      <fieldset disabled={busy} className={styles.panel}>
        <legend>Условие ЕГЭ · Speaking №4</legend>
        {state && (
          <>
            <EgeSourcePicker
              linked={state.linked} cards={state.cards ?? []}
              value={preview || sameTask ? selected : ""}
              speaking
              busy={busy}
              en={lang === "en"}
              endpoint={fileEndpoint(endpoint, taskId, batchId, "speaking")}
              onPick={(id, upload) => run("read", id, upload)}
            />
            {sameTask && !preview && parseSourceId(selected)?.mode !== "file" && parseSourceId(selected)?.mode !== "manual" && (
              <button type="button" className="btn secondary sm" onClick={() => void run("read")}>
                Сверить с оригиналом
              </button>
            )}
            {state.previousBinding && !confirmed && <p role="status">Источник изменился. Подтвердите условие заново.</p>}
            {saved && <p role="status">Условие сохранено для этого упражнения.</p>}
          </>
        )}
        {busy && <p role="status">Обработка…</p>}
        {error && (
          <div role="alert">
            {error}{" "}
            <button type="button" className="btn secondary sm" onClick={() => reload(refresh + 1)}>
              Обновить данные
            </button>
          </div>
        )}
        {draft && (
          <div className={styles.compare}>
            {preview && <EgeOriginal text={preview.originalText ?? preview.text} images={preview.originalImages} />}
            <div className={styles.fields}>
              <div className={styles.grid}>
                {fields.map(([name, label, hint]) => (
                  <label key={name}>
                    {label}
                    <textarea
                      className="textarea"
                      rows={2}
                      value={draft[name]}
                      placeholder={hint}
                      onChange={(e) => {
                        setOptions(undefined);
                        setUndo(undefined);
                        setDraft({ ...draft, guide: savedGuide, [name]: e.target.value });
                      }}
                    />
                  </label>
                ))}
              </div>
              <fieldset className={styles.fields}>
                <legend>План ответа</legend>
                {planLabels.map((label, index) => (
                  <label key={label}>
                    {index + 1}. {label}
                    <textarea
                      className="textarea"
                      rows={2}
                      placeholder="Формулировка из задания"
                      value={planItems[index] ?? ""}
                      onChange={(event) => setPlanItem(index, event.target.value)}
                    />
                  </label>
                ))}
              </fieldset>
              <label>
                Заключительный вопрос
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="О чём нужно высказать мнение и что объяснить?"
                  value={draft.question}
                  onChange={(event) => setDraft({ ...draft, question: event.target.value })}
                />
              </label>
              {requirements.length > 0 && (
                <div>
                  <b>Требования из задания</b>
                  <ul>
                    {requirements.map((requirement) => (
                      <li key={requirement}>{requirement}</li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="small muted">
                Сверьте обе фотографии. Укажите видимые факты, без догадок о возрасте, месте и намерениях людей. Действие
                можно описать в Present Continuous.
              </p>
              {preview && preview.originalImages.length > 1 && !saved && (
                <details open={preview.originalImages.length > 2}>
                  <summary>Выбрать страницы с фотографиями</summary>
                  <p>Выберите страницу с обеими фотографиями или две страницы в порядке ответа.</p>
                  <div className={styles.bar}>
                    {preview.originalImages.map((_, i) => (
                      <button
                        type="button"
                        key={i}
                        className={photoPages.includes(i) ? "btn tinted sm" : "btn secondary sm"}
                        aria-pressed={photoPages.includes(i)}
                        disabled={!photoPages.includes(i) && photoPages.length >= 2}
                        onClick={() => togglePhotoPage(i)}
                      >
                        Страница {i + 1}
                        {photoPages.includes(i) ? ` · №${photoPages.indexOf(i) + 1}` : ""}
                      </button>
                    ))}
                  </div>
                </details>
              )}
              {preview && photoPages.length > 0 && (!saved || missingGuide) && (
                <Speaking4PhotoDraft
                  key={preview.sourceRevision + ":" + photoPages.join(",")}
                  images={photoPages.map((i) => preview.originalImages[i])}
                  topic={draft.topic}
                  plan={draft.plan}
                  photoRevision={JSON.stringify(draft.photos)}
                  autoFill={!sameTask}
                  canFill={missingGuide || draft.photos.some((photo) => !photo.who.trim() || !photo.action.trim())}
                  remote={{ endpoint: endpoint + "/photo-draft", taskId, batchId }}
                  onResult={({ photos, differences, comparison, options: variants }) => {
                    setOptions(variants);
                    setDraft((current) => {
                      if (!current) return current;
                      const next: Condition["photos"] = [{ ...current.photos[0] }, { ...current.photos[1] }];
                      next.forEach((photo, i) => {
                        for (const [field] of facts) if (!photo[field].trim()) photo[field] = photos[i][field];
                      });
                      const suggestion = comparisonChoices(current.plan, next, variants, comparison?.subject)[0]?.guide ??
                        comparisonGuide(current.plan, next, differences, comparison);
                      const prior = current.guide;
                      const keep = prior?.axis || prior?.categories || prior?.statement;
                      return { ...current, photos: next, guide: keep ? prior : { ...suggestion, subject: prior?.subject || suggestion.subject } };
                    });
                  }}
                />
              )}
              <div className={styles.grid}>
                {draft.photos.map((picture, index) => (
                  <div className={styles.card} key={index}>
                    <b>Фото {index + 1}</b>
                    {preview && photoPages.length === 2 && (
                      <img
                        className={styles.image}
                        src={preview.originalImages[photoPages[index]]}
                        alt={`Фото ${index + 1}`}
                      />
                    )}
                    {facts.map(([name, label, hint]) => (
                      <label key={name}>
                        {label}
                        {(name === "place" || name === "details") && " · необязательно"}
                        <textarea
                          className="textarea"
                          rows={2}
                          placeholder={hint}
                          value={picture[name]}
                          onChange={(e) => {
                            const photos: Condition["photos"] = [...draft.photos];
                            photos[index] = { ...picture, [name]: e.target.value };
                            setOptions(undefined);
                            setUndo(undefined);
                            setDraft({ ...draft, photos, guide: savedGuide, differences: undefined });
                          }}
                        />
                      </label>
                    ))}
                  </div>
                ))}
              </div>
              {guide && <section className={styles.guide} aria-label="Общее основание сравнения">
                <strong>Смысловое различие</strong>
                <p className="small muted">Сверьте с пунктами 2 и 3 плана. Это пример для учителя. Ученик может обосновать другое сравнение.</p>
                <Speaking4Suggestions key={endpoint + manual} endpoint={endpoint} command={JSON.stringify(command)}
                  manual={manual} hint={hint} auto={saved && missingGuide && !choices.length && !busy && !priorGuide?.axis && !priorGuide?.categories && !priorGuide?.statement}
                  onApply={({ option, subject }) => {
                    const ordinary = options?.find(o => !o.teacherSubject && o.subject)?.subject || options?.[0]?.subject || draft.guide?.subject;
                    const chosen = { ...option, subject: ordinary || undefined, teacherSubject: subject };
                    setUndo({ edits, options });
                    setOptions([chosen, ...withOptionSubjects(options, ordinary).filter(o => o.axis !== chosen.axis)].slice(0, 3));
                    setEdits({ subject, axis: chosen.axis, categories: chosen.first + " vs " + chosen.second, statement: chosen.statement });
                  }}
                  onResult={({ subject, options: variants }) => {
                    setUndo(undefined);
                    setOptions(previous => refreshedOptions(previous, withOptionSubjects(variants, subject), guide.axis));
                    setDraft(current => {
                      if (!current) return current;
                      if (current.guide?.axis || current.guide?.categories || current.guide?.statement) {
                        return current.guide.subject ? current : { ...current, guide: { ...current.guide, subject } };
                      }
                      const first = comparisonChoices(current.plan, current.photos, variants, current.guide?.subject || subject)[0];
                      return first ? { ...current, guide: first.guide } : current;
                    });
                  }} />
                {savedGuide && !sameTask && <p role="status">Условие изменилось. Сохранённый ориентир оставлен для сверки. Проверьте его перед подтверждением.</p>}
                {choices.length > 0 && <>
                  <div className={styles.choices} role="group" aria-label="Варианты смыслового различия">
                    {choices.map((choice, i) => <button key={choice.guide.axis} type="button"
                      aria-pressed={selectedChoice === choice} onClick={() => {
                        // Keep the teacher's baseline while browsing several options.
                        // A new manual edit starts a new selection sequence.
                        setUndo(baseline => selectedChoice && baseline ? baseline : { edits, options });
                        setEdits(choice.guide);
                      }}>
                      <span>{choice.teacherIdea ? "Ваша идея" : i === 0 ? "Рекомендуемый вариант" : "Вариант " + (i + 1)}</span>
                      <b>{choice.guide.axis}</b>
                      <span>{choice.guide.categories}</span>
                    </button>)}
                  </div>
                  <p className="small muted">Выбор заполнит все четыре поля. Можете изменить любой текст.</p>
                  {undo && <button className="btn secondary sm" type="button"
                    onClick={() => { setEdits(undo.edits); setOptions(undo.options); setUndo(undefined); }}>Отменить выбор</button>}
                  {selectedChoice && <ComparisonExamples {...selectedChoice} />}
                </>}
                {guideFields.map(([key, title, maxLength]) =>
                  <label key={key}>{title}
                    <textarea className="textarea" rows={key === "statement" ? 4 : 2}
                      value={guide[key]} maxLength={maxLength}
                      onChange={(event) => {
                        const text = event.target.value;
                        setEdits({ ...guide, [key]: text });
                      }} />
                  </label>)}
                {missingGuide && <p className="small muted">Ориентир можно дополнить вручную. Он не влияет на баллы.</p>}
                {draft.differences && draft.differences !== guide.statement &&
                  <details><summary>Прежнее описание фотографий</summary>{draft.differences}</details>}
                {!!Object.keys(edits).length && <button type="button" className="btn secondary sm"
                  onClick={() => { setEdits({}); if (undo) setOptions(undo.options); setUndo(undefined); }}>Отменить правки ориентира</button>}
              </section>}
              {!!missing.length && <p className="small muted">Проверьте поля — {missing.join(", ")}.</p>}
              {(!saved || saveGuide) && (
                <button
                  className="btn primary sm"
                  type="button"
                  disabled={!parsed.success}
                  onClick={() => void run("confirm")}
                >
                  {sameTask ? "Сохранить ориентир" : "Подтвердить условие"}
                </button>
              )}
            </div>
          </div>
        )}
      </fieldset>
      {language?.text.trim() ? (
        <Speaking4Review
          recordingUrl={mode === "audio" && recordingUrl?.startsWith("/api/class/" + lessonId + "/recording/") &&
            /^\/api\/class\/[\w-]{1,60}\/recording\/[\w-]{24}\.(webm|ogg|mp4|wav)$/u.test(recordingUrl) ? recordingUrl : undefined}
          key={`${query}:${language.reviewId ?? "typed"}:${confirmed?.binding ?? ""}`}
          mode={mode}
          endpoint={endpoint + "/review"}
          query={query}
          taskId={taskId}
          slot={slot}
          batchId={batchId}
          language={language}
          disabled={disabled || busy}
          binding={sameTask ? confirmed?.binding : undefined}
        />
      ) : (
        <p className="small muted">
          {mode === "audio"
            ? "Сначала расшифруйте запись и проверьте языковые ошибки."
            : "Добавляйте пометки на исходном тексте без замены слов."}
        </p>
      )}
    </>
  );
}
