"use client";

import { useEffect, useState } from "react";
import { comparisonSubject, planComparison } from "@/lib/speaking4-comparison";
import { useT } from "@/lib/i18n/client";
import { EgeSourcePicker } from "./EgeSourcePicker";
import { EgeOriginal } from "./EgeOriginal";
import { fileEndpoint, parseSourceId, type SourceUpload } from "@/lib/ege-source";
import {
  speaking4Draft,
  speaking4Requirements,
  speaking4Condition,
  type Speaking4Condition as Condition,
  type Speaking4Confirmation,
  type Speaking4Preview,
  type Speaking4State,
} from "@/lib/ege-speaking-4";
import { Speaking4Review, type LanguageInput } from "./Speaking4Review";
import { Speaking4PhotoDraft } from "./Speaking4PhotoDraft";
import styles from "./Speaking4Condition.module.css";

const fields = [
  ["topic", "Тема проекта", "Точная формулировка из задания"],
  ["situation", "Ситуация и адресат", "Кому и зачем нужно оставить сообщение?"],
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
  batchId,
  language,
  mode,
  disabled,
}: {
  lessonId: string;
  taskId: string;
  batchId?: string;
  language?: LanguageInput;
  recordingUrl?: string;
  mode: "audio" | "typed";
  disabled?: boolean;
}) {
  const { lang } = useT();
  const endpoint = `/api/homework/${encodeURIComponent(lessonId)}/speaking4`;
  const query = new URLSearchParams({ task: taskId, ...(batchId ? { batch: batchId } : {}) }).toString();
  const [state, setState] = useState<Speaking4State>();
  const [selected, select] = useState("");
  const [preview, show] = useState<Speaking4Preview>();
  const [photoPages, setPhotoPages] = useState<number[]>([]);
  const [editingGuide, editGuide] = useState(false);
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
        editGuide(false);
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
  const subject = draft && comparisonSubject(draft.plan);
  const guide = draft ? (editingGuide ? draft.differences ?? "" :
    planComparison(draft.plan, draft.photos, draft.differences)) : "";
  const saved =
    !!confirmed &&
    selected === confirmed.sourceId &&
    (!preview || preview.sourceRevision === confirmed.sourceRevision) &&
    JSON.stringify(draft) === JSON.stringify(confirmed.condition);
  async function run(action: "read" | "confirm", id = selected, upload?: SourceUpload) {
    if (!state || busy || !id) return false;
    if (action === "read" && draft && !saved && !window.confirm("Заменить несохранённый черновик?")) return false;
    const command = { taskId, batchId, sourceId: id, action };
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
        editGuide(false);
        setDraft(
          confirmed?.sourceId === id && confirmed.sourceRevision === data.sourceRevision ? confirmed.condition : data.draft,
        );
      } else {
        const value = await request<Speaking4Confirmation>(endpoint, {
          ...command,
          sourceRevision: preview?.sourceRevision ?? confirmed?.sourceRevision,
          expectedBinding: state.previousBinding,
          condition: draft && { ...draft, differences: guide || undefined },
        });
        setState({ ...state, confirmed: value, previousBinding: value.binding });
        editGuide(false);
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
    setPhotoPages(photoPages.includes(index) ? photoPages.filter((page) => page !== index) : [...photoPages, index]);
    setDraft({ ...draft, photos: speaking4Draft("").photos, differences: undefined });
  }
  const parsed = speaking4Condition.safeParse(draft && { ...draft, differences: guide || undefined });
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
          if (path[0] === "differences") return "сократите описание различий";
          return code === "too_big" ? `Сократите «${label}»` : label;
        });
  const planItems = draft?.plan.split("\n") ?? [];
  const requirements = preview ? speaking4Requirements(preview.text) : [];
  function setPlanItem(index: number, value: string) {
    if (!draft) return;
    const next = Array.from({ length: 4 }, (_, position) => planItems[position] ?? "");
    next[index] = value.replace(/\s*\r?\n\s*/gu, " ");
    setDraft({ ...draft, plan: next.join("\n") });
  }
  return (
    <>
      <fieldset disabled={busy} className={styles.panel}>
        <legend>Условие ЕГЭ · Speaking №4</legend>
        {state && (
          <>
            <EgeSourcePicker
              cards={state.cards ?? []}
              value={preview || saved ? selected : ""}
              speaking
              busy={busy}
              en={lang === "en"}
              endpoint={fileEndpoint(endpoint, taskId, batchId, "speaking")}
              onPick={(id, upload) => run("read", id, upload)}
            />
            {saved && !preview && parseSourceId(selected)?.mode !== "file" && parseSourceId(selected)?.mode !== "manual" && (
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
                      onChange={(e) => setDraft({ ...draft, [name]: e.target.value })}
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
              {preview && photoPages.length > 0 && !saved && (
                <Speaking4PhotoDraft
                  key={preview.sourceRevision + ":" + photoPages.join(",")}
                  images={photoPages.map((i) => preview.originalImages[i])}
                  topic={draft.topic}
                  plan={draft.plan}
                  autoFill
                  canFill={draft.photos.some((photo) => !photo.who.trim() || !photo.action.trim())}
                  remote={{ endpoint: endpoint + "/photo-draft", taskId, batchId }}
                  onResult={({ photos, differences }) =>
                    setDraft((current) => {
                      if (!current) return current;
                      const next: Condition["photos"] = [{ ...current.photos[0] }, { ...current.photos[1] }];
                      next.forEach((photo, i) => {
                        for (const [field] of facts) if (!photo[field].trim()) photo[field] = photos[i][field];
                      });
                      return {
                        ...current,
                        photos: next,
                        differences: current.differences?.trim() ? current.differences : differences || undefined,
                      };
                    })
                  }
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
                            setDraft({ ...draft, photos });
                          }}
                        />
                      </label>
                    ))}
                  </div>
                ))}
              </div>
              <div className={styles.card}>
                <strong>Что сравниваем по пунктам 2 и 3</strong>
                <span>{subject || "Проверьте, о чьих преимуществах и недостатках говорится в плане."}</span>
                <label>
                  Смысловое различие · пример для учителя
                  <textarea className="textarea" rows={3} value={guide} maxLength={1200}
                    placeholder="Назовите два способа по общему признаку. Например, самостоятельное и совместное исследование."
                    onChange={(event) => {
                      editGuide(true);
                      setDraft({ ...draft, differences: event.target.value || undefined });
                    }}
                  />
                </label>
                {draft.differences && draft.differences !== guide &&
                  <details><summary>Прежнее описание фотографий</summary>{draft.differences}</details>}
                <p className="small muted">Сверьте с фото, как люди выполняют задачу. Группа на снимке ещё не означает, что работой руководит преподаватель. Ученик может обосновать другой вариант. Этот пример не влияет на балл.</p>
              </div>
              {!!missing.length && <p className="small muted">Проверьте поля — {missing.join(", ")}.</p>}
              {!saved && (
                <button
                  className="btn primary sm"
                  type="button"
                  disabled={!parsed.success}
                  onClick={() => void run("confirm")}
                >
                  Подтвердить условие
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
          batchId={batchId}
          language={language}
          disabled={disabled || busy}
          binding={saved ? confirmed?.binding : undefined}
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
