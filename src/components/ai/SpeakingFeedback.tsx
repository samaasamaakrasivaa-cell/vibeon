"use client";

import type { Ref } from "react";
import { AnnotatedResponse, type ReviewPresentation } from "@/components/placement/AnnotatedResponse";
import type { Edit } from "@/lib/ai/check-core";
import type { SpeechRemark } from "@/lib/ai/speech-review";
import { useT } from "@/lib/i18n/client";
import type { ResponseEdit } from "@/lib/placement/ai-feedback";

export function speechAnnotation({ category, ...remark }: SpeechRemark): ResponseEdit {
  return { ...remark, part: 0, criterion: category, category, kind: category === "transcription" ? "uncertain" : "error" };
}

export function speakingReviewAnnotations(edits: Edit[], uncertain: SpeechRemark[] = []): ResponseEdit[] {
  return [
    ...edits.map(({ start, end, original, corrected, explanation, category, type, by }): ResponseEdit => ({
      start, end, original, corrected, explanation, part: 0, criterion: category,
      category: category === "word_order" ? "phrasing" : category === "task" ? "register" : category,
      kind: category === "transcription" ? "uncertain" : category === "pronunciation" || (by === "teacher" && !corrected.trim())
        ? "context" : type === "improvement" ? "suggestion" : "error",
    })),
    ...uncertain.filter((remark) => !edits.some((edit) => edit.category === "transcription" &&
      edit.start <= remark.start && edit.end >= remark.end)).map(speechAnnotation),
  ];
}

export function SpeakingFeedback({ text, annotations, presentation, passageRef, selfCheckOriginal }: {
  text: string; annotations: ResponseEdit[]; presentation?: ReviewPresentation; passageRef?: Ref<HTMLDivElement>; selfCheckOriginal?: string;
}) {
  const { t } = useT();
  return <div className="speech-feedback">
    {text && <AnnotatedResponse kind="speaking" text={text} edits={annotations}
      reviewPresentation={selfCheckOriginal === undefined ? presentation ?? {} : undefined} passageRef={passageRef} />}
    {annotations.some((annotation) => annotation.category === "transcription") &&
      <p className="small muted m-0">{t("air.speechAsrHint")}</p>}
    {selfCheckOriginal && <details><summary className="small">{t("air.speechRaw")}</summary>
      <div className="tpassage plpassage speech-raw">{selfCheckOriginal}</div>
    </details>}
  </div>;
}

export function RawSpeakingTranscript({ text }: { text?: string }) {
  const { t } = useT();
  return text ? <details className="speech-source">
    <summary className="small muted">{t("air.speechViewRaw")}</summary>
    <div className="tpassage plpassage speech-raw">{text}</div>
  </details> : null;
}
