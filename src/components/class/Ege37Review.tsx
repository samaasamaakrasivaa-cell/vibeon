"use client";
import { useEffect, useState } from "react";
import { EgeSourcePicker } from "@/components/ai/EgeSourcePicker";
import { fileEndpoint, parseSourceId, type SourceCard, type SourceUpload } from "@/lib/ege-source";
import type { EgeConditionPreview } from "@/lib/ege-condition";
import type { WritingField } from "@/lib/homework-writing";
import {
  assess37,
  extract37,
  facts37,
  prompt37,
  scope37,
  type Facts37,
  type Language37,
  type Prompt37,
  type Report37,
} from "@/lib/ege37";
import styles from "./Ege37Review.module.css";

type Draft = { language: Language37; prompt?: Prompt37; facts?: Facts37 };
type State = {
  stale?: boolean;
  attempt: string;
  previous: string | null;
  cards: SourceCard[];
  linked?: string;
  draft?: Draft;
  report?: { score: Report37; field: WritingField; facts?: Facts37 };
};
type Props = {
  endpoint: string;
  taskId: string;
  batchId?: string;
  slot: string;
  teacher: boolean;
  field?: WritingField;
  original: string;
};
const labels = ["А1", "А2", "А3", "А5 · Вежливость", "А6 · Стиль"];
function summary(s: Report37) {
  return (
    <div role="status">
      <strong>ЕГЭ 37 · {s.total} из 6</strong> · К1 {s.k1} · К2 {s.k2} · К3 {s.k3}
      <p>
        {s.n} слов.{" "}
        {s.reason === "SHORT" ? (
          "Менее 90 слов. Работа не оценивается по критериям."
        ) : (
          <>
            {s.signs?.map((sign, i) => "А" + (i + 1) + " " + sign).join(" · ")} · А4 зачтено {s.count}.
            {s.reason === "COMM_ZERO" ? (
              " При К1 = 0 остальные критерии обнуляются."
            ) : (
              <>
                {" "}
                Организация {s.org}, ЛГ {s.lg}, ОП {s.op}.
              </>
            )}
          </>
        )}
      </p>
      <details>
        <summary>Почему такой балл</summary>
        <p>
          37.WC.01 · При объёме менее 90 слов итог 0. От 155 слов оцениваются первые 140, для конца вопроса А4
          возможен допуск одного слова.
        </p>
        {s.reason !== "SHORT" && (
          <p>
            37.SCORE.01 · Отсутствуют {s.signs?.filter((x) => x === "−").length}, частично раскрыты{" "}
            {s.signs?.filter((x) => x === "±").length}. Для полного А4 нужны три разных уместных запроса.
          </p>
        )}
        {!!s.k1 && (
          <p>
            К2 · 0–1 нарушение дают 2 балла, 2–3 дают 1, от 4 дают 0. К3 · По большей из двух групп ЛГ и ОП до 2
            ошибок дают 2 балла, 3–4 дают 1, от 5 дают 0.
          </p>
        )}
      </details>
    </div>
  );
}
function languageFor(field: WritingField): Language37 {
  return {
    field,
    exclusions: [],
    groups: field.spans.map((s, i) => ({
      group: String(i + 1),
      route:
        s.countsAsError === false
          ? "ignore"
          : ["grammar", "vocabulary", "collocation"].includes(s.kind)
            ? "LG"
            : ["spelling", "punctuation"].includes(s.kind)
              ? "OP"
              : "ignore",
    })),
  };
}
function draftFacts(d?: Draft): Facts37 | undefined {
  if (!d?.prompt || d.facts || scope37(d.language).n < 90) return d?.facts;
  return {
    aspects: labels.map(() => ({ quote: "", sign: "+", why: "", fix: "" })),
    questions: [],
    organisation: [],
  };
}
export function Ege37Review({ endpoint, taskId, batchId, slot, teacher, field, original }: Props) {
  const [open, setOpen] = useState(!teacher),
    [state, setState] = useState<State>(),
    [busy, setBusy] = useState(false),
    [notice, notify] = useState("");
  const [language, setLanguage] = useState<Language37>(),
    [prompt, setPrompt] = useState<Prompt37>(),
    [facts, setFacts] = useState<Facts37>(),
    [images, setImages] = useState<string[]>([]);
  const query = new URLSearchParams({ taskId, slot, ...(batchId ? { batchId } : {}) }).toString();
  const api = endpoint + "/ege37";
  useEffect(() => {
    if (!open) return;
    let active = true;
    void fetch(api + "?" + query, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const value: State = await r.json();
        if (!active) return;
        setState(value);
        if (value.stale)
          notify("Источник изменён или удалён. Заново выберите условие. Предыдущий разбор остался в истории.");
        setLanguage(value.draft?.language);
        setPrompt(value.draft?.prompt);
        const selected = parseSourceId(value.draft?.prompt?.sourceId ?? "");
        if (selected?.mode === "lesson")
          setImages(
            selected.items.flatMap((item) => {
              const card = value.cards.find((c) => c.taskId === item.taskId && c.slide === item.slide);
              return card?.image ? [card.image] : [];
            }),
          );
        setFacts(draftFacts(value.draft));
      })
      .catch(() => {
        if (active && teacher) notify("Ответ недоступен. Обновите страницу.");
      });
    return () => {
      active = false;
    };
  }, [open, api, query, teacher]);
  if (!teacher) {
    const r = state?.report;
    if (!r || r.field.text !== original) return null;
    return (
      <section className={styles.box}>
        {summary(r.score)}
        {r.field.spans.map((s, i) => (
          <p key={i}>
            «{original.slice(s.start, s.end)}» {s.replacement} {s.note}
          </p>
        ))}
        {r.facts &&
          [...r.facts.aspects, ...r.facts.questions, ...r.facts.organisation].map((a, i) => (
            <p key={i}>
              {i < 5 ? labels[i] : "accepted" in a ? (a.accepted ? "А4 ✓" : "А4 ×") : "К2"} «{a.quote}» {a.why}{" "}
              {a.fix}
            </p>
          ))}
      </section>
    );
  }
  if (!open)
    return (
      <button type="button" className="btn secondary" onClick={() => setOpen(true)}>
        ЕГЭ 37 · Личное письмо
      </button>
    );
  const lang = language ?? languageFor(field ?? { text: original, spans: [] });
  const scope = scope37(lang);
  const outdated = field && field.text !== original;
  const saved = !!state?.draft && JSON.stringify(lang) === JSON.stringify(state.draft.language);
  const ready = saved && !!prompt && prompt37.safeParse(prompt).success;
  const reviewed =
    ready && !!state?.draft?.prompt && JSON.stringify(prompt) === JSON.stringify(state.draft.prompt);
  let score: Report37 | undefined;
  if (reviewed)
    try {
      score = assess37(lang, scope.n < 90 ? undefined : facts37.parse(facts));
    } catch {
      /* require valid evidence */
    }
  async function read(sourceId: string, upload?: SourceUpload) {
    setBusy(true);
    notify("");
    try {
      const r = await fetch(endpoint + "/ege-condition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId, batchId, slot, action: "read", sourceId, profile: "37" }),
      });
      if (!r.ok) throw Error();
      const value: EgeConditionPreview = await r.json();
      setImages(upload?.originalImages ?? value.originalImages);
      setPrompt(extract37(upload?.text ?? value.text, sourceId, value.sourceRevision));
      setFacts(undefined);
      return true;
    } catch {
      notify("Источник недоступен. Выберите другой или введите условие вручную.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function act(action: "language" | "assess" | "manual" | "save" | "publish") {
    if (!state) return;
    if (action === "publish" && !window.confirm("Опубликовать проверенные пометки и оценку ученику?")) return;
    setBusy(true);
    notify("");
    try {
      const r = await fetch(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          taskId,
          slot,
          batchId,
          attempt: state.attempt,
          previous: state.previous,
          confirmed: true,
          ...(action === "language"
            ? { language: lang }
            : action === "assess" || action === "manual"
              ? { prompt }
              : { facts }),
        }),
      });
      if (!r.ok) {
        notify(
          r.status === 409
            ? "Ответ, источник или черновик изменился. Обновите страницу."
            : r.status === 422
              ? "Сверьте цитаты и границы оценки."
              : "Проверка недоступна. Черновик сохранён без изменений.",
        );
        return;
      }
      const value: State = await r.json();
      setState({ ...state, ...value });
      if (value.draft?.prompt) setPrompt(value.draft.prompt);
      setLanguage(value.draft?.language);
      setFacts(draftFacts(value.draft));
      notify(action === "publish" ? "Опубликовано ученику." : "Закрытый черновик сохранён.");
    } catch {
      notify("Проверьте соединение и обновите страницу.");
    } finally {
      setBusy(false);
    }
  }
  function input(label: string, value: string, change: (s: string) => void, long = false) {
    return (
      <label>
        {label}
        {long ? (
          <textarea rows={6} value={value} onChange={(e) => change(e.target.value)} />
        ) : (
          <input value={value} onChange={(e) => change(e.target.value)} />
        )}
      </label>
    );
  }
  return (
    <section className={styles.box} aria-label="ЕГЭ 37">
      <strong>ЕГЭ 37 · Личное письмо · 2027</strong>
      {notice && <p role="status">{notice}</p>}
      {state && (
        <fieldset disabled={busy}>
          <legend>1. Сверьте оригинал и пометки</legend>
          {outdated && (
            <p role="alert">
              Верните исходный текст в редакторе. Изменённый ответ нельзя использовать для проверки.
            </p>
          )}
          <p>
            {scope.n} слов{" "}
            {scope.n >= 155
              ? "· проверяются первые 140"
              : scope.n < 90
                ? "· менее 90"
                : scope.n < 100 || scope.n > 140
                  ? "· вне рекомендуемого интервала"
                  : ""}
          </p>
          <div className={styles.letter}>
            {scope.body}
            <span>{scope.tail}</span>
          </div>
          {field && (
            <button
              type="button"
              disabled={field.text !== original}
              onClick={() => setLanguage(languageFor(field))}
            >
              Взять текущие пометки редактора
            </button>
          )}
          {lang.groups.map((g, i) => {
            const s = lang.field.spans[i];
            const change = (v: typeof g) =>
              setLanguage({ ...lang, groups: lang.groups.map((x, j) => (i === j ? v : x)) });
            return (
              <div key={i}>
                «{original.slice(s.start, s.end)}» {s.replacement} {s.note}
                <select
                  value={g.route}
                  onChange={(e) => change({ ...g, route: e.target.value as typeof g.route })}
                >
                  <option value="ignore">Не учитывать</option>
                  <option value="LG">ЛГ</option>
                  <option value="OP">ОП</option>
                </select>
                {input("Группа повтора", g.group, (group) => change({ ...g, group }))}
              </div>
            );
          })}
          <details>
            <summary>Подсчёт слов и исключения</summary>
            {original.split("\n").map((line, i) => (
              <label key={i}>
                {line}
                <select
                  value={lang.exclusions.find((e) => e.line === i + 1)?.reason ?? ""}
                  onChange={(e) => {
                    const exclusions = lang.exclusions.filter((x) => x.line !== i + 1);
                    if (e.target.value)
                      exclusions.push({
                        line: i + 1,
                        reason: e.target.value as (typeof exclusions)[number]["reason"],
                      });
                    setLanguage({ ...lang, exclusions });
                  }}
                >
                  <option value="">Считать</option>
                  <option value="service">Служебная строка</option>
                  <option value="address">Адрес или дата над обращением</option>
                  <option value="quote">Скопированный вопрос</option>
                </select>
              </label>
            ))}
            <p>{scope.words.map((w) => (w.n || "×") + " " + w.quote).join(" · ")}</p>
          </details>
          <button
            type="button"
            className="btn secondary"
            disabled={!!outdated || lang.field.text !== original || saved}
            onClick={() => void act("language")}
          >
            Подтвердить полный ответ и сохранить пометки приватно
          </button>
          {saved && (
            <>
              <h4>2. Сверьте задание целиком</h4>
              <EgeSourcePicker
                cards={state.cards}
                linked={state.linked}
                value={prompt?.sourceId ?? ""}
                busy={busy}
                speaking={false}
                endpoint={fileEndpoint(endpoint + "/ege-condition", taskId, batchId, "writing")}
                en={false}
                onPick={read}
              />
              {images.map((src) => (
                <img key={src} src={src} alt="Оригинал условия" />
              ))}
              {prompt && (
                <>
                  {input(
                    "Полное условие",
                    prompt.original,
                    (v) => setPrompt(extract37(v, prompt.sourceId, prompt.sourceRevision)),
                    true,
                  )}
                  {input("Имя адресата", prompt.recipient, (recipient) => setPrompt({ ...prompt, recipient }))}
                  {prompt.incoming.map((q, i) => (
                    <div key={i}>
                      {input("Запрос " + (i + 1), q, (v) =>
                        setPrompt({ ...prompt, incoming: prompt.incoming.map((x, j) => (i === j ? v : x)) }),
                      )}
                    </div>
                  ))}
                  {input("Инструкция после письма", prompt.instruction, (instruction) =>
                    setPrompt({ ...prompt, instruction }),
                  )}
                  {input("Точная тема А4", prompt.focus, (focus) => setPrompt({ ...prompt, focus }))}
                  {input("Объём", prompt.volume, (volume) => setPrompt({ ...prompt, volume }))}
                  {!ready && <p>Нужны точные фрагменты полного условия, включая три запроса и инструкцию.</p>}
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!ready}
                    onClick={() => void act("assess")}
                  >
                    Подтвердить условие и проверить ЕГЭ 37
                  </button>
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={!ready}
                    onClick={() => void act("manual")}
                  >
                    Подтвердить условие и разобрать вручную
                  </button>
                </>
              )}
            </>
          )}
          {reviewed && (
            <>
              {facts &&
                (["aspects", "questions", "organisation"] as const).map((k) => (
                  <section key={k}>
                    {facts[k].map((a, i) => {
                      const change = (patch: object) =>
                        setFacts({ ...facts, [k]: facts[k].map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                      return (
                        <div key={i}>
                          <strong>
                            {k === "aspects"
                              ? labels[i]
                              : k === "questions"
                                ? "А4 · Вопрос " + (i + 1)
                                : "К2 · Организация"}
                          </strong>
                          {"sign" in a && (
                            <select value={a.sign} onChange={(e) => change({ sign: e.target.value })}>
                              {["+", "±", "−"].map((s) => (
                                <option key={s}>{s}</option>
                              ))}
                            </select>
                          )}
                          {"accepted" in a && (
                            <>
                              <label>
                                <input
                                  type="checkbox"
                                  checked={a.accepted}
                                  onChange={(e) => change({ accepted: e.target.checked })}
                                />{" "}
                                Зачесть
                              </label>
                              {input("Смысл запроса", a.intent, (intent) => change({ intent }))}
                            </>
                          )}
                          {"group" in a && input("Группа", a.group, (group) => change({ group }))}
                          {input("Цитата", a.quote, (quote) => change({ quote }))}
                          {input("Обоснование", a.why, (why) => change({ why }))}
                          {input("Рекомендация", a.fix, (fix) => change({ fix }))}
                          {k !== "aspects" && (
                            <button
                              type="button"
                              onClick={() => setFacts({ ...facts, [k]: facts[k].filter((_, j) => j !== i) })}
                            >
                              Убрать
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {k !== "aspects" && (
                      <button
                        type="button"
                        onClick={() =>
                          setFacts({
                            ...facts,
                            [k]: [
                              ...facts[k],
                              {
                                quote: "",
                                why: "",
                                fix: "",
                                ...(k === "questions" ? { intent: "", accepted: false } : { group: "" }),
                              },
                            ],
                          })
                        }
                      >
                        {k === "questions" ? "Добавить вопрос" : "Добавить замечание К2"}
                      </button>
                    )}
                  </section>
                ))}
              {score ? summary(score) : <p>Проверьте обоснования и уникальные цитаты в зачётной части.</p>}
              <button type="button" disabled={!score} className="btn secondary" onClick={() => void act("save")}>
                Сохранить разбор
              </button>
              <button type="button" disabled={!score} className="btn primary" onClick={() => void act("publish")}>
                Опубликовать ЕГЭ 37
              </button>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
