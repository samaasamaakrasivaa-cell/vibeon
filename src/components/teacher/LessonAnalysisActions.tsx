"use client";

import { useState } from "react";
import { Submit } from "../auth/Submit";
import { PrivateLessonDictation } from "./PrivateLessonDictation";

type LessonAnalysisActionsProps = {
  lessonId: string;
  state: "draft" | "private" | "published" | null;
  pending: boolean;
  observation: { note: string } | null;
  observationMax: number;
  summary: string;
  lang: "ru" | "en";
  generate: (formData: FormData) => Promise<void>;
  saveObservation: (formData: FormData) => Promise<void>;
  approvePrivate: (formData: FormData) => Promise<void>;
  publish: (formData: FormData) => Promise<void>;
};

const labels = {
  ru: {
    draft: "Черновик виден только вам",
    private: "Утверждён",
    published: "Опубликован для ученика",
    pending: "Готовим анализ…",
    generate: "Сгенерировать анализ",
    again: "Сгенерировать ещё раз",
    observation: "Наблюдение преподавателя",
    example: "Что получилось, где ученик путался, что учесть в следующий раз.",
    privacy: "Заметка только для вас. Она попадёт в анализ вместе с работой на платформе.",
    saveObservation: "Сохранить наблюдение",
    summary: "Анализ",
    approve: "Утвердить",
    publish: "Показать ученику",
  },
  en: {
    draft: "Only you can see this draft",
    private: "Approved",
    published: "Shared with the student",
    pending: "Preparing the analysis…",
    generate: "Generate analysis",
    again: "Generate again",
    observation: "Teacher’s observation",
    example: "What went well, where the student got stuck, and what to keep in mind next time.",
    privacy: "Your note stays private. It is included in the analysis with the platform work.",
    saveObservation: "Save observation",
    summary: "Analysis",
    approve: "Approve",
    publish: "Share with the student",
  },
} as const;

export function LessonAnalysisActions({
  lessonId, state, pending, observation, observationMax, summary, lang,
  generate, saveObservation, approvePrivate, publish,
}: LessonAnalysisActionsProps) {
  const t = labels[lang];
  const [dictating, setDictating] = useState(false);
  return (
    <div id={`lesson-analysis-actions-${lessonId}`} className="flex min-w-0 flex-col gap-3">
      {state && <p className="small muted m-0" role="status">{pending ? t.pending : t[state]}</p>}
      <form action={saveObservation} className="card flex flex-col gap-3" onSubmit={(event) => { if (dictating) event.preventDefault(); }}>
        <div className="field">
          <label htmlFor="lesson-observation">{t.observation}</label>
          <PrivateLessonDictation lang={lang} initialText={observation?.note ?? ""} maxLength={observationMax}
            placeholder={t.example} onBusy={setDictating} />
          <p id="observation-privacy" className="small muted m-0">{t.privacy}</p>
        </div>
        <fieldset disabled={dictating} className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0">
          <Submit className="btn secondary sm">{t.saveObservation}</Submit>
          {state !== "private" && state !== "published" && <Submit className="btn primary sm" formAction={generate}>{state === "draft" ? t.again : t.generate}</Submit>}
        </fieldset>
      </form>
      {state === "draft" && (
        <form action={approvePrivate} className="card flex flex-col gap-3">
          <label htmlFor="lesson-analysis-summary" className="field">{t.summary}
            <textarea id="lesson-analysis-summary" name="summary" className="textarea" rows={14} maxLength={4000} defaultValue={summary} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Submit className="btn primary sm">{t.approve}</Submit>
            <Submit className="btn secondary sm" formAction={publish}>{t.publish}</Submit>
          </div>
        </form>
      )}
      {state === "private" && summary && <p className="card m-0 whitespace-pre-line">{summary}</p>}
      {state === "private" && (
        <form action={publish}>
          <Submit className="btn primary sm">{t.publish}</Submit>
        </form>
      )}
      {state === "published" && summary && <p className="card m-0 whitespace-pre-line">{summary}</p>}
    </div>
  );
}
