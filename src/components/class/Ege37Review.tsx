"use client";
import { useEffect, useRef, useState } from "react";
import { EgeSourcePicker } from "@/components/ai/EgeSourcePicker";
import { fileEndpoint, parseSourceId, type SourceCard, type SourceUpload } from "@/lib/ege-source";
import type { EgeConditionPreview } from "@/lib/ege-condition";
import { writingField, type WritingField } from "@/lib/homework-writing";
import {
  assess37,
  crossing37,
  revised37,
  subrequests37,
  ambiguous37,
  language37,
  unresolved37,
  signs37,
  locate37,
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
  decisions?: boolean[];
  restore?: (saved: Language37, explicit?: boolean) => void;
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
            К2 · 0–1 нарушение дают 2 балла, 2–3 дают 1, от 4 дают 0. К3 · По большей из двух групп ЛГ и ОП до
            2 ошибок дают 2 балла, 3–4 дают 1, от 5 дают 0.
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
      group: String(
        1 +
          field.spans.findIndex(
            (x) =>
              x.kind === s.kind &&
              x.kind !== "punctuation" &&
              field.text.slice(x.start, x.end) === field.text.slice(s.start, s.end) &&
              x.replacement === s.replacement,
          ) || i + 1,
      ),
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
export function Ege37Review({
  endpoint,
  taskId,
  batchId,
  slot,
  teacher,
  field,
  decisions,
  restore,
  original,
}: Props) {
  const restoreCurrent = useRef(restore);
  useEffect(() => {
    restoreCurrent.current = restore;
  }, [restore]);
  const [open, setOpen] = useState(!teacher),
    [state, setState] = useState<State>(),
    [busy, setBusy] = useState(false),
    [notice, notify] = useState("");
  const [language, setLanguage] = useState<Language37>(),
    [prompt, setPrompt] = useState<Prompt37>(),
    [facts, setFacts] = useState<Facts37>(),
    [images, setImages] = useState<string[]>([]);
  const [range, setRange] = useState({ start: 0, end: 0 });
  const query = new URLSearchParams({ taskId, slot, ...(batchId ? { batchId } : {}) }).toString();
  const api = endpoint + "/ege37";
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (teacher) return;
    const wake = (event: Event) => {
      if (
        event.type === "ege37-refresh" &&
        endpoint !== "/api/homework/" + (event as CustomEvent<string>).detail
      )
        return;
      refresh((n) => n + 1);
    };
    window.addEventListener("ege37-refresh", wake);
    window.addEventListener("online", wake);
    window.addEventListener("pageshow", wake);
    return () => {
      window.removeEventListener("ege37-refresh", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("pageshow", wake);
    };
  }, [teacher, endpoint]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = (remaining: number) =>
      void fetch(api + "?" + query + (teacher ? "" : "&view=published"), { cache: "no-store" })
        .then(async (r) => {
          if (!r.ok && r.status < 500 && !teacher) {
            if (active) setState(undefined);
            return;
          }
          if (!r.ok) throw Error();
          const value: State = await r.json();
          if (!active) return;
          setState(value);
          if (value.stale)
            notify(
              "Источник изменён или удалён. Заново выберите условие. Предыдущий разбор остался в истории.",
            );
          if (teacher && value.draft) restoreCurrent.current?.(value.draft.language);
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
          if (active && !teacher) {
            setState(undefined);
            if (remaining > 0) retry = setTimeout(() => load(remaining - 1), remaining === 2 ? 1000 : 3000);
          }
          if (active && teacher) notify("Ответ недоступен. Обновите страницу.");
        });
    load(teacher ? 0 : 2);
    return () => {
      clearTimeout(retry);
      active = false;
    };
  }, [open, api, query, teacher, revision]);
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
              {i < 5 ? labels[i] : "accepted" in a ? (a.accepted ? "А4 ✓" : "А4 ×") : "К2"} «{a.quote}»{" "}
              {a.why} {"languageFix" in a && a.languageFix && <>Языковая правка — {a.languageFix}. </>}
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
  const currentLanguage = { ...languageFor(field ?? { text: original, spans: [] }), decisions };
  const lang = language ?? currentLanguage;
  const scope = scope37(lang);
  const crossing = crossing37(original, scope);
  const editorChanged =
    !!field &&
    (JSON.stringify(writingField.safeParse(field).data) !==
      JSON.stringify(writingField.safeParse(lang.field).data) ||
      JSON.stringify(decisions ?? []) !== JSON.stringify(lang.decisions ?? []));
  const outdated = editorChanged || (field && field.text !== original);
  const saved = !outdated && !!state?.draft && JSON.stringify(lang) === JSON.stringify(state.draft.language);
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
  const issues = facts ? unresolved37(facts, score) : [];
  function evidenceInput(item: { quote: string; occurrence?: number }, change: (patch: object) => void) {
    let coordinates = "";
    if (item.quote)
      try {
        const pos = locate37(original, item.quote, item.occurrence);
        coordinates = "[" + pos.start + ", " + pos.end + ")";
      } catch {
        coordinates = original.includes(item.quote) ? "Укажите номер вхождения" : "Нет точного совпадения";
      }
    return (
      <>
        {input("Цитата", item.quote, (quote) => change({ quote, occurrence: undefined }))}
        {item.quote && (
          <label>
            Вхождение {coordinates}
            <input
              type="number"
              min={1}
              max={20000}
              value={item.occurrence ?? ""}
              onChange={(e) => change({ occurrence: Number(e.target.value) || undefined })}
            />
          </label>
        )}
      </>
    );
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
    if (!state || outdated || (action !== "language" && !saved)) return;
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
              : { facts, ...(action === "publish" ? { language: lang } : {}) }),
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
              {field?.text !== original
                ? "Верните исходный текст в редакторе. Изменённый ответ нельзя использовать для проверки."
                : "Пометки изменились. Возьмите текущие пометки, подтвердите их и повторите оценку."}
            </p>
          )}
          <p>
            Всего {scope.raw} · в зачёте {scope.n} слов{" "}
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
          {outdated && state.draft && restore && (
            <button
              type="button"
              onClick={() => {
                restore(state.draft!.language, true);
                setLanguage(state.draft!.language);
                setFacts(draftFacts(state.draft));
              }}
            >
              Восстановить сохранённые пометки ЕГЭ 37
            </button>
          )}
          {field && editorChanged && (
            <button
              type="button"
              disabled={field.text !== original}
              onClick={() => {
                setLanguage(currentLanguage);
                setFacts(undefined);
              }}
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
                {input("Первопричина · одинаковое правило и исправление", g.cause ?? "", (cause) =>
                  change({ ...g, cause }),
                )}
                {input("Группа повтора", g.group, (group) => change({ ...g, group }))}
                <label>
                  Зависит от правки
                  <select
                    value={g.dependsOn ?? ""}
                    onChange={(e) => change({ ...g, dependsOn: Number(e.target.value) || undefined })}
                  >
                    <option value="">Самостоятельная</option>
                    {lang.field.spans.slice(0, i).map((v, j) => (
                      <option key={j} value={j + 1}>
                        {j + 1} · {original.slice(v.start, v.end)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            );
          })}
          <details>
            <summary>Подсчёт слов и исключения</summary>
            <label>
              Выделите в оригинале целые слова, включая первое слово искусственного повтора
              <textarea
                rows={8}
                readOnly
                value={original}
                onSelect={(e) => {
                  const t = e.currentTarget;
                  const index = (pos: number) => Array.from(t.value.slice(0, pos)).length;
                  setRange({ start: index(t.selectionStart), end: index(t.selectionEnd) });
                }}
              />
            </label>
            {(["service", "address", "quote", "padding"] as const).map((reason, i) => (
              <button
                type="button"
                className="btn secondary sm"
                key={reason}
                disabled={range.end <= range.start}
                onClick={() =>
                  setLanguage({
                    ...lang,
                    header: reason === "address" ? undefined : lang.header,
                    exclusions: [...lang.exclusions, { ...range, reason }],
                  })
                }
              >
                {
                  [
                    "Служебное поле",
                    "Адрес или дата над обращением",
                    "Скопированный вопрос",
                    "Оставить первое в повторе",
                  ][i]
                }
              </button>
            ))}
            {lang.exclusions.map((e, i) => (
              <p key={i}>
                «
                {"line" in e
                  ? original.split("\n")[e.line - 1]
                  : Array.from(original).slice(e.start, e.end).join("")}
                »
                <button
                  type="button"
                  onClick={() =>
                    setLanguage({ ...lang, exclusions: lang.exclusions.filter((_, j) => j !== i) })
                  }
                >
                  Вернуть
                </button>
              </p>
            ))}
            <p>{scope.words.map((w) => (w.n || "×") + " " + w.quote).join(" · ")}</p>
          </details>
          {!!scope.address && (
            <label>
              Спорная шапка · одна ошибка К2 в обоих случаях
              <select
                value={lang.header ?? ""}
                onChange={(e) => setLanguage({ ...lang, header: e.target.value as Language37["header"] })}
              >
                <option value="">Сверить обе ветви</option>
                <option value="exclude">
                  Э26 с. 38 · исключить · {Math.min(scope.n, scope.branchN)} слов
                </option>
                <option value="count">Э26 с. 177 · включить · {Math.max(scope.n, scope.branchN)} слов</option>
              </select>
            </label>
          )}
          {!language37.safeParse(lang).success && (
            <p role="alert">
              Проверьте диапазоны без пересечений, шапку, первопричины и связи правок. Для зависимости укажите
              общую причину.
            </p>
          )}
          <button
            type="button"
            className="btn secondary"
            disabled={
              !language37.safeParse(lang).success || !!outdated || lang.field.text !== original || saved
            }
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
                  {input("Имя адресата", prompt.recipient, (recipient) =>
                    setPrompt({ ...prompt, recipient }),
                  )}
                  {prompt.incoming.map((q, i) => (
                    <div key={i}>
                      {input("Запрос " + (i + 1), q, (v) =>
                        setPrompt({
                          ...prompt,
                          checked: false,
                          incoming: prompt.incoming.map((x, j) => (i === j ? v : x)),
                          parts: prompt.parts.map((x, j) => (i === j ? subrequests37(v) : x)),
                        }),
                      )}
                      {input(
                        "Состав запроса · точные фрагменты через |",
                        prompt.parts[i]?.join("|") ?? "",
                        (v) =>
                          setPrompt({
                            ...prompt,
                            checked: false,
                            parts: prompt.parts.map((x, j) => (j === i ? v.split("|") : x)),
                          }),
                      )}
                    </div>
                  ))}
                  {ambiguous37(prompt.original, prompt.incoming, prompt.parts) && (
                    <label>
                      <input
                        type="checkbox"
                        checked={!!prompt.checked}
                        onChange={(e) => setPrompt({ ...prompt, checked: e.target.checked })}
                      />{" "}
                      Сверены три смысловых запроса, все их части и точная тема после письма. Лишние и
                      риторические вопросы исключены.
                    </label>
                  )}
                  {input("Инструкция после письма", prompt.instruction, (instruction) =>
                    setPrompt({ ...prompt, checked: false, instruction }),
                  )}
                  {input("Точная тема А4", prompt.focus, (focus) =>
                    setPrompt({ ...prompt, checked: false, focus }),
                  )}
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
                        setFacts({
                          ...facts,
                          ...(k === "questions" &&
                          Object.keys(patch).some((key) =>
                            [
                              "quote",
                              "occurrence",
                              "accepted",
                              "intent",
                              "boundaryDecision",
                              "duplicateOf",
                            ].includes(key),
                          )
                            ? { word141: undefined, noBoundaryRequest: undefined }
                            : {}),
                          [k]: facts[k].map((x, j) => (j === i ? revised37(x, patch) : x)),
                        });
                      return (
                        <div key={i}>
                          <strong>
                            {k === "aspects"
                              ? labels[i]
                              : k === "questions"
                                ? "А4 · Вопрос " + (i + 1)
                                : "К2 · Организация"}
                          </strong>
                          {"sign" in a && (i < 3 || !facts.components) && (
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
                              {input(
                                "Какой ответ ожидается · одинаковый смысл учитывается один раз",
                                a.intent,
                                (intent) => change({ intent }),
                              )}
                              {input(
                                "Минимальная языковая правка без смены смысла",
                                a.languageFix ?? "",
                                (languageFix) => change({ languageFix }),
                              )}
                              <label>
                                Дублирует вопрос
                                <select
                                  value={a.duplicateOf ?? ""}
                                  onChange={(e) =>
                                    change({ duplicateOf: Number(e.target.value) || undefined })
                                  }
                                >
                                  <option value="">Новая информация</option>
                                  {facts.questions.slice(0, i).map((q, j) => (
                                    <option key={j} value={j + 1}>
                                      {q.quote}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              {crossing && (
                                <label>
                                  Решение о границе запроса
                                  <select
                                    value={a.boundaryDecision ?? ""}
                                    onChange={(e) =>
                                      change({
                                        boundaryDecision: e.target.value || undefined,
                                        ...(e.target.value === "continues" ? { accepted: false } : {}),
                                      })
                                    }
                                  >
                                    <option value="">По оригиналу</option>
                                    <option value="continues">
                                      Продолжается за срезом · не зачесть, пояснить ниже
                                    </option>
                                    <option value="ends">
                                      Подтверждаю завершение вопроса · пояснить ниже
                                    </option>
                                  </select>
                                </label>
                              )}
                            </>
                          )}
                          {"group" in a && input("Группа", a.group, (group) => change({ group }))}
                          {evidenceInput(a, change)}
                          {input("Обоснование", a.why, (why) => change({ why }))}
                          {input("accepted" in a ? "Вариант по теме задания" : "Рекомендация", a.fix, (fix) =>
                            change({ fix }),
                          )}
                          {input("Спорная трактовка или альтернатива", a.alternative ?? "", (alternative) =>
                            change({ alternative, resolution: "" }),
                          )}
                          {(a.alternative || ("boundaryDecision" in a && a.boundaryDecision)) &&
                            input("Решение учителя и основание", a.resolution ?? "", (resolution) =>
                              change({ resolution }),
                            )}
                          {k !== "aspects" && (
                            <button
                              type="button"
                              onClick={() =>
                                setFacts({
                                  ...facts,
                                  word141: undefined,
                                  noBoundaryRequest: undefined,
                                  [k]:
                                    k === "questions"
                                      ? facts.questions
                                          .filter((_, j) => j !== i)
                                          .map((q) => ({ ...q, duplicateOf: undefined }))
                                      : facts[k].filter((_, j) => j !== i),
                                })
                              }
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
                            word141: undefined,
                            noBoundaryRequest: undefined,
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
              {facts && (
                <>
                  <h4>А5 и А6 · функции письма</h4>
                  <p>
                    «See you soon» не обещает переписку. Допуск Э26 для пропуска запятой после обращения не
                    распространяется на завершающую фразу.
                  </p>
                  {[
                    "Благодарность или радость",
                    "Ожидание письменного ответа",
                    "Неформальное обращение",
                    "Завершающая фраза",
                    "Подпись именем",
                  ].map((label, i) => {
                    const items =
                      facts.components ?? Array.from({ length: 5 }, () => ({ met: false, quote: "" }));
                    const item = items[i];
                    const change = (patch: object) =>
                      setFacts({
                        ...facts,
                        components: items.map((x, j) => (i === j ? { ...x, ...patch } : x)),
                      });
                    return (
                      <div key={label}>
                        <label>
                          {label}
                          <select
                            value={String(item.met)}
                            onChange={(e) => change({ met: e.target.value === "true" })}
                          >
                            <option value="true">Есть</option>
                            <option value="false">Нет</option>
                          </select>
                        </label>
                        {item.met && evidenceInput(item, change)}
                      </div>
                    );
                  })}
                  {!facts.components && (
                    <button
                      type="button"
                      onClick={() =>
                        setFacts({
                          ...facts,
                          components: Array.from({ length: 5 }, () => ({ met: false, quote: "" })),
                        })
                      }
                    >
                      Подтвердить отсутствие всех пяти элементов
                    </button>
                  )}
                  <p>
                    А5 {signs37(facts)[3]} · А6 {signs37(facts)[4]}
                  </p>
                  {crossing && (
                    <div>
                      <p>
                        Фрагмент на границе 140 слов · «{crossing.quote}». Сверьте конец запроса по оригиналу.
                        Для незавершённого вопроса снимите зачёт и укажите продолжение.
                      </p>
                      {score &&
                        "missingRequest" in score &&
                        score.missingRequest &&
                        input(
                          "Если это не вопрос, укажите основание. Иначе добавьте полный вопрос А4",
                          facts.noBoundaryRequest ?? "",
                          (noBoundaryRequest) => setFacts({ ...facts, noBoundaryRequest }),
                        )}
                    </div>
                  )}
                  {scope.boundary && (
                    <label>
                      К3 для слова 141 · «{scope.boundary.quote}»
                      <select
                        value={facts.word141 ?? ""}
                        onChange={(e) =>
                          setFacts({ ...facts, word141: (e.target.value as Facts37["word141"]) || undefined })
                        }
                      >
                        <option value="">Сверить при наличии ошибки</option>
                        <option value="exclude">Основной срез до 140</option>
                        <option value="include">Учесть последнее слово вопроса по решению эксперта</option>
                      </select>
                    </label>
                  )}
                  <label>
                    Дескриптор К3 · владение базовыми средствами
                    <select
                      value={facts.descriptor ?? ""}
                      onChange={(e) =>
                        setFacts({
                          ...facts,
                          descriptorReason: undefined,
                          descriptor: (e.target.value as Facts37["descriptor"]) || undefined,
                        })
                      }
                    >
                      <option value="">Сверить с подсчётом</option>
                      <option value="basic">Подсчёт соответствует дескриптору</option>
                      <option value="review">Пограничный случай · объяснить решение</option>
                    </select>
                  </label>
                  {facts.descriptor === "review" &&
                    input(
                      "Основание после экспертной сверки без дополнительного штрафа",
                      facts.descriptorReason ?? "",
                      (descriptorReason) => setFacts({ ...facts, descriptorReason }),
                    )}
                  {issues.map((issue) => (
                    <p key={issue}>{issue}</p>
                  ))}
                </>
              )}
              {score ? (
                summary(score)
              ) : (
                <p>Проверьте обоснования, вхождения цитат и границы зачётной части.</p>
              )}
              <button
                type="button"
                disabled={!score}
                className="btn secondary"
                onClick={() => void act("save")}
              >
                Сохранить разбор
              </button>
              <button
                type="button"
                disabled={!score || !!issues.length}
                className="btn primary"
                onClick={() => void act("publish")}
              >
                Опубликовать ЕГЭ 37
              </button>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
