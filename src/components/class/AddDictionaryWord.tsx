"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { dictionaryOptions } from "@/lib/ai/dictionary";
import { translationText } from "@/lib/ai/lesson-translation";
import { useT } from "@/lib/i18n/client";
import { Icon } from "../Icon";

// Remount on a new selection, word or recipient. No Translate result is accepted here.
export function AddDictionaryWord({ lessonId, query, taskId, sentence, add }: {
  lessonId: string;
  query: string;
  taskId?: string;
  sentence?: string;
  add: (meaning: string) => Promise<void>;
}) {
  const { lang, t } = useT();
  const ru = lang === "ru";
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<string[]>([]);
  const [error, setError] = useState("");
  const context = taskId && sentence && sentence !== query && sentence.length <= 320 && translationText(sentence);
  useLayoutEffect(() => () => active.current?.abort(), []);

  async function prepare() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const endpoint = taskId ? "context-dictionary" : "dictionary";
      const response = await fetch(`/api/class/${encodeURIComponent(lessonId)}/${endpoint}`, {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ v2: true, intent: "add", query, taskId, ...(context ? { sentence: context } : {}) }),
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || data.source !== "alice" && data.source !== "mock-alice" || !Array.isArray(data.meanings)) {
        setError(t(response.status === 429 ? "cls.dictLimit" : "cls.dictUnavailable"));
        return;
      }
      const meanings = dictionaryOptions(data.meanings);
      if (meanings.length === 1) await add(meanings[0]);
      else if (meanings.length) setChoices(meanings);
      else setError(t("cls.contextNoResult"));
    } catch {
      if (!controller.signal.aborted) setError(t("cls.dictUnavailable"));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="mt-2" data-ai-word>
    <div className="small muted">{context
      ? (ru ? "Alice AI подберёт значение по предложению" : "Alice AI will use the sentence for context")
      : (ru ? "Значение для словаря подберёт Alice AI" : "Alice AI will suggest a meaning for your dictionary")}</div>
    {choices.length ? <>
      <div className="small">{ru ? "Выберите значение" : "Choose a meaning"}</div>
      <div className="flex flex-wrap gap-2">{choices.map(choice =>
        <button type="button" className="btn secondary sm" key={choice} onClick={() => void add(choice)}>{choice}</button>
      )}</div>
    </> : <button type="button" className="btn primary sm" onClick={prepare} disabled={busy}>
      <Icon name="plus" size="sm" />{busy ? t("cls.dictLoading") : ru ? "Добавить в словарь" : "Add to dictionary"}
    </button>}
    {error && <div className="small" role="status">{error}</div>}
  </div>;
}
