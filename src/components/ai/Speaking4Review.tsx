"use client";
import { useEffect, useState } from "react";
import {
  recognitionId,
  speaking4Mark,
  acceptedMarks,
  type Speaking4Draft,
  type Speaking4Mark,
  type Speaking4ReviewState,
} from "@/lib/speaking4-review";
import { Speaking4Scoring } from "./Speaking4Scoring";
import styles from "./Speaking4Condition.module.css";

export type LanguageInput = {
  restore?: (marks: Speaking4Mark[]) => void;
  text: string;
  reviewId?: string;
  revision?: string;
  marks: Speaking4Mark[];
};
const errors: Record<string, string> = {
  format: "ИИ вернул неполный разбор. Повторите оценку по критериям.",
  format_json: "Ответ ИИ не удалось прочитать. Повторите оценку по критериям.",
  format_aspects: "ИИ не заполнил все части разбора К1. Повторите оценку по критериям.",
  format_language: "ИИ не вернул корректный разбор К3. Повторите оценку по критериям.",
  input_size: "Проверьте границы ответа. Нет текста или превышен лимит объёма задания и пометок.",
  invalid: "Не удалось проверить отправленные данные. Обновите страницу и сверьте поля.",
  incomplete: "Подтвердите границы фраз, аспекты и все обязательные параметры расчёта.",
  evidence: "Не удалось сверить примеры с ответом. Проверьте текст и повторите оценивание.",
  truncated: "Разбор оборвался. Можно повторить оценивание или выставить баллы вручную.",
  timeout: "Время ожидания истекло. Попробуйте позже.",
  off: "ИИ сейчас отключён. Доступно ручное оценивание.",
  limit: "Лимит ИИ исчерпан. Доступно ручное оценивание.",
  tariff: "Оценивание с ИИ недоступно на этом тарифе.",
  provider: "Сервис оценки не ответил. Сохранённые результаты не изменились.",
  stale: "Ответ, условие или проверка изменились. Обновите страницу для сверки.",
};
export function Speaking4Review({
  recordingUrl,
  endpoint,
  query,
  taskId,
  slot,
  batchId,
  language,
  mode,
  binding,
  disabled,
}: {
  endpoint: string;
  query: string;
  taskId: string;
  slot?: string;
  batchId?: string;
  language: LanguageInput;
  recordingUrl?: string;
  mode: "typed" | "audio";
  binding?: string;
  disabled?: boolean;
}) {
  const speechWorkflow = mode === "audio" || !!language.reviewId;
  const [state, setState] = useState<Speaking4ReviewState>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [until, cut] = useState(language.text.length);
  const [limit, limitTime] = useState(false);
  const [decisions, decide] = useState<Record<string, string>>({});
  useEffect(() => {
    let current = true;
    if (mode === "typed") setState(undefined);
    fetch(endpoint + "?" + query, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const data: Speaking4ReviewState = await r.json();
        if (!current) return;
        setState(data);
        if (mode === "audio" && data.until && data.until < language.text.length) {
          cut(data.until);
          limitTime(true);
        }
        const choices: Record<string, string> = {};
        language.marks.forEach((m) => {
          if (m.kind !== "transcription") return;
          const old = data.marks?.find(
            (x) => x.kind === m.kind && recognitionId(data.reviewId, x) === recognitionId(language.reviewId, m),
          );
          if (old) choices[recognitionId(language.reviewId, m)] = old.replacement;
        });
        decide(choices);
      })
      .catch(() => {
        if (current) setError(mode === "audio"
          ? "Нужен отправленный ответ. Для аудио сначала проверьте расшифровку."
          : "Не удалось открыть проверку отправленного ответа.");
      });
    return () => {
      current = false;
    };
  }, [endpoint, query, mode, language.text, language.reviewId, language.revision]);
  const stop = mode === "audio" && limit ? until : language.text.length;
  const uncertain = language.marks
    .map((m) => ({ ...m, i: recognitionId(language.reviewId, m) }))
    .filter((m) => m.kind === "transcription" && m.start < stop);
  const marks = !speechWorkflow ? state?.marks ?? [] : acceptedMarks(
    language.marks.filter(m => mode === "audio" || (m.kind !== "pronunciation" && m.kind !== "transcription")).map((m) =>
      m.kind === "transcription"
        ? { ...m, suggestion: m.replacement, replacement: decisions[recognitionId(language.reviewId, m)] ?? "" }
        : m,
    ),
    language.text,
    stop,
  );
  const staleWriting = !speechWorkflow && !!state?.approved && state.approved !== language.revision;
  const ready = !!state?.approved && (!speechWorkflow
    ? !staleWriting && state.until === language.text.length
    : state.reviewId === language.reviewId &&
      state.until === stop &&
      JSON.stringify(marks) === JSON.stringify(state.marks?.map((m) => speaking4Mark.parse(m))));
  const overlap = uncertain.some((m, index) =>
    uncertain.slice(index + 1).some((other) => m.start < other.end && m.end > other.start),
  );
  const unresolved = mode === "audio" && (overlap || uncertain.some((m) => decisions[m.i] === undefined));
  const invalidCut = stop <= 0 || language.marks.some((m) => m.start < stop && m.end > stop);
  async function send(action: "language" | "analyze" | "publish", draft?: Speaking4Draft) {
    if (!state || busy || disabled || (action !== "language" && !ready)) return;
    setBusy(action);
    setError("");
    setNotice("");
    try {
      const command = {
        taskId,
        slot,
        batchId,
        source: state.source,
        version: state.version,
        action,
        ...(action === "language"
          ? { text: language.text, reviewId: language.reviewId, marks, until: stop }
          : { binding, approved: state.approved, draft }),
      };
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      const result = await response.json();
      if (result.version) setState((old) => (!response.ok && old ? { ...old, version: result.version } : result));
      if (!response.ok) {
        const explanation = response.status === 429 ? "Проверка уже запущена или исчерпан лимит запросов. Повторите позже."
          : response.status === 400 ? errors.invalid : errors[result.error] ?? errors.stale;
        setError(action === "analyze" && result.version && state.draft
          ? "Новая оценка не получена. Ниже открыт предыдущий черновик. " + explanation : explanation);
        return;
      }
      if (action === "analyze") setNotice("Новый черновик готов. Проверьте сравнение в К1 и языковые ошибки в К3.");
      if (action === "publish") {
        setNotice("Результат опубликован для ученика.");
        window.dispatchEvent(new CustomEvent("speaking4-published"));
      }
    } catch {
      setError("Не удалось получить подтверждение. Обновите страницу перед повторной отправкой.");
    } finally {
      setBusy("");
    }
  }
  return (
    <section className={styles.card}>
      <strong>Языковая проверка · Speaking №4</strong>
      <fieldset className={styles.panel} disabled={!!busy || disabled}>
        {mode === "audio" && (
          <>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={limit}
                  onChange={(e) => {
                    limitTime(e.target.checked);
                    cut(e.target.checked ? 0 : language.text.length);
                  }}
                />{" "}
                Запись длиннее трёх минут
              </span>
            </label>
            {limit && (
              <label>
                Поставьте курсор после последнего слова, сказанного за 180 секунд
                <textarea
                  className="textarea"
                  rows={6}
                  readOnly
                  value={language.text}
                  onSelect={(e) => cut(e.currentTarget.selectionEnd)}
                />
                {stop > 0 && <span>Конец оцениваемого отрывка — …{language.text.slice(Math.max(0, stop - 70), stop)}</span>}
                {invalidCut && "Укажите границу вне пометок."}
              </label>
            )}
            {uncertain.length > 0 && <p>Сверьте серые фрагменты с записью. Они не считаются ошибками.</p>}
            {overlap && <p role="alert">Устраните пересечение серых пометок в разборе речи.</p>}
            {uncertain.map((m) => (
              <div key={m.i} className={styles.bar}>
                <span>«{language.text.slice(m.start, m.end)}»</span>
                <button
                  type="button"
                  className="btn secondary sm"
                  aria-pressed={decisions[m.i] === ""}
                  onClick={() => decide({ ...decisions, [m.i]: "" })}
                >
                  Оставить как есть
                </button>
                {m.replacement && (
                  <button
                    type="button"
                    className="btn secondary sm"
                    aria-pressed={decisions[m.i] === m.replacement}
                    onClick={() => decide({ ...decisions, [m.i]: m.replacement })}
                  >
                    Подтвердить «{m.replacement}»
                  </button>
                )}
                {decisions[m.i] !== undefined && <small>✓ {decisions[m.i] || "Без замены"}</small>}
              </div>
            ))}
          </>
        )}
        {speechWorkflow && !ready && state?.approved && state.marks && language.restore && (
          <button className="btn secondary sm" type="button" onClick={() => language.restore?.(state.marks!)}>
            Восстановить утверждённые пометки
          </button>
        )}
        {ready && !unresolved ? (
          <span role="status">Языковые пометки утверждены.</span>
        ) : speechWorkflow ? (
          <button
            type="button"
            className="btn secondary sm"
            disabled={!state || unresolved || invalidCut}
            onClick={() => void send("language")}
          >
            {marks.length ? "Утвердить языковые пометки" : "Подтвердить отсутствие ошибок"}
          </button>
        ) : state && <span>{staleWriting ? errors.stale : "Сначала подтвердите пометки в письменном ответе."}</span>}
        {ready && !binding && <span>Для оценки подтвердите условие выше.</span>}
      </fieldset>
      {error && <p className={styles.warning} role="alert">{error}</p>}
      {notice && <span role="status">{notice}</span>}
      {ready && !unresolved && binding && (
        <Speaking4Scoring master={!!state?.assessmentVersion}
          recordingUrl={recordingUrl}
          key={state?.approved + binding}
          mode={mode}
          busy={!!state?.readOnly || !!busy || !!disabled}
          lgTotal={marks.filter((m) => m.countsAsError && m.kind !== "pronunciation").length}
          pTotal={marks.filter((m) => m.countsAsError && m.kind === "pronunciation").length}
          published={state?.published}
          draft={state?.draft}
          review={state?.review}
          legacy={state?.legacy}
          soundReview={state?.soundReview}
          onAnalyze={() => void send("analyze")}
          onPublish={(d) => void send("publish", d)}
        />
      )}
      {busy && <span role="status">{busy === "analyze" ? "Разбираем ответ по критериям…" : "Сохраняем…"}</span>}

    </section>
  );
}
