"use client";

import { useState } from "react";
import { parse } from "@/lib/tasks/parse";
import {
  blankTerm,
  convert,
  decodeSet,
  encodeSet,
  pairLists,
  prefix,
  validSet,
  type SetData,
  type Term,
} from "@/lib/tasks/wordset";
import { suggestExample } from "@/lib/teacher/wordset-example";

function lines(value: string) {
  const parsed = parse("wordset", value);
  return parsed.kind === "wordset" ? parsed.items : [];
}

export function WordSetEditor({
  value,
  update,
  en,
  fresh,
  working,
  title,
  options,
}: {
  value: string;
  update: (v: string) => void;
  en: boolean;
  fresh: boolean;
  working: (busy: boolean) => void;
  title: string;
  options: unknown;
}) {
  const data = decodeSet(value);
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const [approve, setApprove] = useState(false);
  const [level, setLevel] = useState("B1");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [previous, setPrevious] = useState<string>();
  const t = (ru: string, english: string) => (en ? english : ru);
  const change = (next: SetData) => update(encodeSet(next));
  const old = lines(value);
  function download({ entries, ...wordset }: SetData) {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ type: "wordset", title, entries, wordset, options }, null, 2)], {
        type: "application/json",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "wordset.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const english = lines(left),
    russian = lines(right);
  const merged = pairLists(english, russian);
  const bad =
    [...english, ...russian].some((e) => !e.tr) ||
    !english.length ||
    !russian.length ||
    [left, right].some((x) => x.trimStart().startsWith(prefix));
  const pairing: SetData = { translation: true, definition: true, examples: true, entries: merged.entries };
  const possible = !bad && validSet(decodeSet(encodeSet(pairing))) && encodeSet(pairing).length <= 50000;
  const start = (next: SetData) => {
    setPrevious(value);
    change(next);
  };
  if (!data)
    return (
      <div className="field mt-4">
        <div className="flex gap-2 flex-wrap">
          {!value.trim() && (
            <button
              className="btn secondary"
              onClick={() => start({ ...convert([], "translation"), entries: [blankTerm()] })}
            >
              {t("Добавить слово", "Add a word")}
            </button>
          )}
          {!!value.trim() && (
            <>
              <span className="hint">
                {t("Второй столбец старого списка — что это?", "Choose the legacy second column")}
              </span>
              {(["translation", "definition"] as const).map((side) => (
                <button
                  key={side}
                  className="btn secondary"
                  disabled={!decodeSet(encodeSet(convert(old, side)))}
                  onClick={() => start(convert(old, side))}
                >
                  {side === "translation" ? t("Русский перевод", "Russian translation") : "English definition"}
                </button>
              ))}
            </>
          )}
        </div>
        {fresh && (
          <details className="mt-3">
            <summary className="cursor-pointer">
              {t("Объединить два списка EN и RU", "Combine EN and RU lists")}
            </summary>
            <p className="hint">
              {t(
                "Вставьте копии списков. Сначала порядок EN, затем новые слова RU. Исходные карточки сохранятся.",
                "Paste copies. EN order first, then RU-only words. Originals stay unchanged.",
              )}
            </p>
            {(["EN", "RU"] as const).map((side, i) => (
              <label key={side} className="field">
                {side}
                <textarea
                  className="textarea"
                  aria-label={side}
                  rows={4}
                  value={i ? right : left}
                  placeholder={i ? "book — бронировать — We book a table." : "book — to reserve — I book a room."}
                  onChange={(e) => {
                    (i ? setRight : setLeft)(e.target.value);
                    setApprove(false);
                  }}
                />
              </label>
            ))}
            {(left || right) && (
              <>
                <b>
                  {t("Предпросмотр", "Preview")} · {merged.entries.length}
                </b>
                {merged.entries.map((e) => (
                  <div key={e.word} style={{ overflowWrap: "anywhere" }} className="mt-2">
                    <b>{e.word}</b>
                    <div>EN · {e.definition || "—"}</div>
                    <div>RU · {e.translation || "—"}</div>
                    {e.examples.map((x) => (
                      <div key={x}>
                        <i>{x}</i>
                      </div>
                    ))}
                  </div>
                ))}
                {!possible && (
                  <p role="alert">
                    {t(
                      "Проверьте оба списка, значения и длину полей.",
                      "Check both lists, meanings and field lengths.",
                    )}
                  </p>
                )}
                {merged.conflict && (
                  <label className="block">
                    <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} />
                    {t(
                      "Есть разные значения. Сохранить все в одной карточке или исправьте списки выше.",
                      "Different meanings. Keep all in one card or edit the lists above.",
                    )}
                  </label>
                )}
                <button
                  className="btn secondary"
                  disabled={!possible || (merged.conflict && !approve)}
                  onClick={() => start(pairing)}
                >
                  {t("Заменить черновик по предпросмотру", "Replace draft from preview")}
                </button>
              </>
            )}
          </details>
        )}
      </div>
    );
  const edit = (index: number, patch: Partial<Term>) =>
    change({ ...data, entries: data.entries.map((row, i) => (i === index ? { ...row, ...patch } : row)) });
  const missing = data.entries
    .map((row, i) =>
      !row.examples.some((x) => x.trim()) &&
      row.word.trim() &&
      ((data.translation && row.translation.trim()) || (data.definition && row.definition.trim()))
        ? i
        : -1,
    )
    .filter((i) => i >= 0);
  async function generate(current: SetData) {
    setBusy(true);
    working(true);
    const entries = current.entries.slice();
    let added = 0;
    for (const i of missing.slice(0, 5)) {
      const row = entries[i];
      const example = await suggestExample(
        row.word.trim(),
        current.translation ? row.translation.trim() : "",
        current.definition ? row.definition.trim() : "",
        level,
      ).catch(() => null);
      if (example) {
        entries[i] = { ...row, examples: [example] };
        added++;
      }
    }
    change({ ...current, entries });
    setBusy(false);
    working(false);
    setMessage(
      t("Добавлено", "Added") +
        " " +
        added +
        " / " +
        Math.min(5, missing.length) +
        ". " +
        (added < Math.min(5, missing.length)
          ? t(
              "Часть примеров недоступна. Проверьте значение или введите вручную.",
              "Some examples unavailable. Check meanings or enter manually.",
            )
          : t("Проверьте перед сохранением.", "Review before saving.")),
    );
  }
  return (
    <fieldset disabled={busy} className="field mt-4 min-w-0 border-0 p-0">
      <p className="hint">
        {t(
          "Заполните хотя бы одно видимое значение в каждой строке. Выключенные поля сохранятся в редакторе.",
          "Provide at least one visible meaning per row. Disabled fields stay in the editor.",
        )}
      </p>
      <div className="flex flex-wrap gap-3">
        {(["translation", "definition", "examples"] as const).map((key) => (
          <label key={key} className="flex gap-2 items-center">
            <input
              type="checkbox"
              role="switch"
              checked={data[key]}
              disabled={key !== "examples" && data[key] && !(data.translation && data.definition)}
              onChange={(e) => change({ ...data, [key]: e.target.checked })}
            />
            {key === "translation"
              ? t("Русский перевод", "Russian translation")
              : key === "definition"
                ? "English definition"
                : t("Примеры", "Examples")}
          </label>
        ))}
      </div>
      {data.entries.map((row, i) => (
        <div className="card mt-3" key={i} style={{ minWidth: 0, padding: 12 }}>
          <div className="flex items-center justify-between">
            <b>{i + 1}</b>
            <button
              className="btn plain sm"
              disabled={data.entries.length === 1}
              onClick={() => change({ ...data, entries: data.entries.filter((_, j) => i !== j) })}
            >
              {t("Убрать строку", "Remove row")}
            </button>
          </div>
          {(["word", "definition", "translation"] as const).map(
            (k) =>
              (k === "word" || data[k]) && (
                <label className="field" key={k}>
                  {k === "word"
                    ? t("Слово или фраза", "Word or phrase")
                    : k === "definition"
                      ? "English definition"
                      : t("Русский перевод", "Russian translation")}
                  <input
                    className="input"
                    value={row[k]}
                    maxLength={k === "word" ? 120 : k === "translation" ? 200 : 400}
                    onChange={(e) => edit(i, { [k]: e.target.value })}
                  />
                </label>
              ),
          )}
          {data.examples && (
            <label className="field">
              {t("Примеры · до 12 строк по 400 знаков", "Examples · up to 12 lines of 400 characters")}
              <textarea
                className="textarea"
                rows={2}
                lang="en"
                value={row.examples.join("\n")}
                onChange={(e) => {
                  const examples = e.target.value.split("\n");
                  if (examples.length <= 12 && examples.every((x) => x.length <= 400))
                    edit(i, { examples: e.target.value ? examples : [] });
                }}
              />
            </label>
          )}
        </div>
      ))}
      <button
        className="btn secondary mt-2"
        onClick={() => change({ ...data, entries: [...data.entries, blankTerm()] })}
      >
        {t("Добавить слово", "Add a word")}
      </button>
      {data.examples && !!missing.length && (
        <div className="mt-3">
          <label>
            {t("Уровень", "Level")}{" "}
            <select value={level} onChange={(e) => setLevel(e.target.value)}>
              {["A1", "A2", "B1", "B2", "C1", "C2"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <p className="hint">
            {t(
              "ИИ · до 5 запросов за нажатие, в пределах тарифа.",
              "AI · up to 5 requests per click, subject to plan limits.",
            )}
          </p>
          <button className="btn secondary" onClick={() => void generate(data)}>
            {busy ? "…" : t("Сгенерировать недостающие примеры", "Generate missing examples")}
          </button>
        </div>
      )}
      <span role="status">{message}</span>
      <button type="button" className="btn secondary sm" disabled={!validSet(data)} onClick={() => download(data)}>
        {t("Скачать набор JSON", "Download set JSON")}
      </button>
      {previous !== undefined && (
        <button className="btn plain sm" onClick={() => update(previous)}>
          {t("Вернуть исходный список", "Restore original list")}
        </button>
      )}
    </fieldset>
  );
}
