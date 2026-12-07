"use client";

import type { Ref } from "react";
import { AnnotatedResponse } from "@/components/placement/AnnotatedResponse";
import { applyEdits, type Edit } from "@/lib/ai/check-core";
import type { SpeechRemark } from "@/lib/ai/speech-review";
import { useT } from "@/lib/i18n/client";
import type { ResponseEdit } from "@/lib/placement/ai-feedback";

export function speechAnnotation({ category, ...remark }: SpeechRemark): ResponseEdit {
  return { ...remark, part: 0, criterion: category, category, kind: category === "transcription" ? "uncertain" : "error" };
}

export function speakingReviewAnnotations(edits: Edit[], uncertain: SpeechRemark[] = []): ResponseEdit[] {
  return [
    ...edits.map(({ start, end, original, corrected, explanation, category, type }): ResponseEdit => ({
      start, end, original, corrected, explanation, part: 0, criterion: category,
      category: category === "word_order" ? "phrasing" : category === "task" ? "register" : category,
      kind: type === "improvement" ? "suggestion" : "error",
    })),
    ...uncertain.map(speechAnnotation),
  ];
}

export function SpeakingFeedback({ text, annotations, rawText, fallbackCorrected, passageRef }: {
  text: string; annotations: ResponseEdit[]; rawText?: string; fallbackCorrected?: string; passageRef?: Ref<HTMLDivElement>;
}) {
  const { t } = useT();
  const corrections = annotations.filter((edit) => edit.category !== "transcription" && edit.kind !== "uncertain" &&
    edit.start >= 0 && edit.end > edit.start && text.slice(edit.start, edit.end) === edit.original);
  const corrected = corrections.length ? applyEdits(text, corrections) : fallbackCorrected ?? "";

  return <div className="speech-feedback">
    {text && <AnnotatedResponse kind="speaking" text={text} edits={annotations} correctedText={corrected} passageRef={passageRef} />}
    {!text && !!corrected && <details><summary className="small">{t("air.corrected")}</summary>
      <div className="tpassage plpassage">{corrected}</div>
    </details>}
    {annotations.some((annotation) => annotation.category === "transcription") &&
      <p className="small muted m-0">{t("air.speechAsrHint")}</p>}
    {rawText && <details><summary className="small">{t("air.speechRaw")}</summary>
      <div className="tpassage plpassage speech-raw">{rawText}</div>
    </details>}
  </div>;
}
