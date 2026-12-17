"use client";

import { useEffect, useRef, useState } from "react";
import type { ComparisonOption } from "@/lib/speaking4-options";

const failures: Record<number, string> = {
  402: "Для подсказок нужен тариф с проверкой ИИ.",
  409: "Условие изменилось или недоступно. Откройте проверку заново.",
  422: "Не удалось подобрать сопоставимые варианты. Сверьте пункты 2 и 3 плана и действия на фото.",
  423: "Автоматический запрос уже выполнялся. Если варианты не появились, повторите запрос кнопкой.",
  429: "Достигнут лимит запросов. Попробуйте позже.",
};

export function Speaking4Suggestions({ endpoint, command, manual, auto, hint, onResult }: {
  endpoint: string;
  command: string;
  manual: string;
  auto: boolean;
  hint: string;
  onResult: (value: { subject: string; options: ComparisonOption[] }) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const started = useRef(false);
  const mounted = useRef(false);
  // Parent keys this component by the complete request context. Ignore responses
  // after changing a source, editing facts or confirming a different revision.
  async function generate(body: string) {
    setPending(true);
    setError("");
    try {
      const result = await fetch(endpoint + "/suggestions", {
        method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store",
        signal: AbortSignal.timeout(40000),
      });
      if (!result.ok) throw new Error(String(result.status));
      const data = await result.json();
      if (mounted.current) onResult(data);
    } catch (e) {
      if (mounted.current) setError(failures[Number(e instanceof Error && e.message)] ??
        "Не удалось получить варианты. Повторите запрос или заполните поля вручную.");
    } finally {
      if (mounted.current) setPending(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    if (auto && !started.current && !hint) {
      started.current = true;
      void generate(command);
    }
    return () => { mounted.current = false; };
  }, [auto, command, hint]);
  return <>
    <button className="btn tinted sm" type="button" disabled={pending || !!hint}
      onClick={() => void generate(manual)}>Предложить варианты сравнения с ИИ</button>
    <div className="small muted" role="status">{pending ? "Подбираем варианты по плану и описаниям фото…" :
      hint || error || "ИИ использует тему, план и описания фотографий. Ответ ученика и сами фото не отправляются."}</div>
  </>;
}
