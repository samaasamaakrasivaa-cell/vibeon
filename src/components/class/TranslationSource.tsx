"use client";

import { useT } from "@/lib/i18n/client";
import type { TranslationSource as Source } from "@/lib/ai/lesson-translation";

export function TranslationSource({ source, personal }: { source?: Source; personal?: string[] }) {
  const { lang } = useT();
  if (!source) return null;
  return <>
    {!!personal?.length && <div className="small break-words">
      <b>{lang === "ru" ? "Мои слова" : "My words"}</b> · {personal.join("; ")}
    </div>}
    <div className="small muted">{source === "mock" ? (lang === "ru" ? "Тестовый перевод" : "Mock translation") :
      <a href="https://translate.yandex.ru/" target="_blank" rel="noreferrer">
        {lang === "ru" ? "Яндекс Перевод" : "Powered by Yandex Translate"}
      </a>}</div>
    {source === "yandex-translate" && <div className="small muted">{lang === "ru"
      ? "Машинный перевод. Идиомы могут переводиться буквально."
      : "Machine translation. Idioms may be translated literally."}</div>}
  </>;
}
