"use client";

import { useRef } from "react";
import { useFormStatus } from "react-dom";
import { Dictate } from "../ai/Dictate";

const labels = {
  ru: {
    processing: "При диктовке аудио отправляется в Yandex SpeechKit. Русская расшифровка может передаваться модели в Yandex AI Studio для исправления английских терминов.",
    cancel: "Отменить диктовку",
  },
  en: {
    processing: "Dictation sends audio to Yandex SpeechKit. Russian transcripts may be sent to a model in Yandex AI Studio to correct English terms.",
    cancel: "Cancel dictation",
  },
} as const;

export function PrivateLessonDictation({ lang, initialText, maxLength, placeholder, onBusy }: {
  lang: "ru" | "en"; initialText: string; maxLength: number; placeholder: string; onBusy: (busy: boolean) => void;
}) {
  const t = labels[lang];
  const { pending } = useFormStatus();
  const text = useRef<HTMLTextAreaElement>(null);

  function append(transcript: string) {
    const field = text.current;
    if (!field) return;
    const separator = field.value && !/\s$/.test(field.value) ? " " : "";
    const addition = (separator + transcript).slice(0, Math.max(0, maxLength - field.value.length)).replace(/[\uD800-\uDBFF]$/, "");
    if (addition.trim()) field.value += addition;
  }

  return <>
    <p id="observation-dictation-processing" className="small muted m-0">{t.processing}</p>
    <div className="dictbox">
      <textarea id="lesson-observation" name="observation" rows={4} maxLength={maxLength} className="input" ref={text}
        placeholder={placeholder} aria-describedby="observation-privacy observation-dictation-processing" defaultValue={initialText} />
      <Dictate round lang="ru-RU" onText={append} disabled={pending}
        className="[&_.dict-err]:w-52 [&_.dict-err]:whitespace-normal!"
        describedBy="observation-dictation-processing" cancelLabel={t.cancel}
        onBusy={onBusy} />
    </div>
  </>;
}
