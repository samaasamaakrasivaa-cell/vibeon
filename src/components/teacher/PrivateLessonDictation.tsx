"use client";

import { useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { Dictate } from "../ai/Dictate";
import { appendDictation } from "@/lib/ai/teacher-dictation";

const labels = {
  ru: {
    processing: "При диктовке аудио отправляется в Yandex SpeechKit. Русская расшифровка может передаваться модели в Yandex AI Studio для расстановки знаков препинания.",
    cancel: "Отменить диктовку",
    limit: (n: number) => `Достигнут предел ${n} символов.`,
    truncated: (n: number) => `Часть диктовки не добавлена. Предел — ${n} символов.`,
  },
  en: {
    processing: "Dictation sends audio to Yandex SpeechKit. Russian transcripts may be sent to a model in Yandex AI Studio to add punctuation.",
    cancel: "Cancel dictation",
    limit: (n: number) => `The ${n}-character limit has been reached.`,
    truncated: (n: number) => `Part of the dictation was left out. Limit: ${n} characters.`,
  },
} as const;

export function PrivateLessonDictation({ lang, initialText, maxLength, placeholder, onBusy }: {
  lang: "ru" | "en"; initialText: string; maxLength: number; placeholder: string; onBusy: (busy: boolean) => void;
}) {
  const t = labels[lang];
  const { pending } = useFormStatus();
  const text = useRef<HTMLTextAreaElement>(null);
  const [notice, setNotice] = useState(initialText.length >= maxLength ? t.limit(maxLength) : "");

  function append(transcript: string) {
    const field = text.current;
    if (!field) return;
    const result = appendDictation(field.value, transcript, maxLength);
    field.value = result.text;
    setNotice(result.truncated ? t.truncated(maxLength) : result.text.length >= maxLength ? t.limit(maxLength) : "");
  }

  return <>
    <p id="observation-dictation-processing" className="small muted m-0">{t.processing}</p>
    <div className="dictbox">
      <textarea id="lesson-observation" name="observation" rows={4} maxLength={maxLength} className="input" ref={text}
        placeholder={placeholder} aria-describedby="observation-privacy observation-dictation-processing observation-dictation-limit" defaultValue={initialText}
        onChange={(event) => setNotice(event.currentTarget.value.length >= maxLength ? t.limit(maxLength) : "")} />
      <Dictate round lang="ru-RU" onText={append} disabled={pending}
        className="[&_.dict-err]:w-52 [&_.dict-err]:whitespace-normal!"
        describedBy="observation-dictation-processing" cancelLabel={t.cancel}
        onBusy={onBusy} />
    </div>
    <p id="observation-dictation-limit" className={notice ? "small text-bad m-0" : "sr-only"} role="status">{notice}</p>
  </>;
}
