"use client";

import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Icon } from "@/components/Icon";
import { useT } from "@/lib/i18n/client";
import type { StudentAnswers } from "@/lib/placement/report-publication";
import { printPart, toWord } from "@/lib/report-export";
import { PlacementAnswers } from "./PlacementAnswers";

type ExportKind = "report" | "answers";
type Props = {
  id: string;
  publicationId?: string;
  name: string;
  answers: StudentAnswers;
  children: ReactNode;
};

export function StudentPlacementReport({ id, publicationId, name, answers, children }: Props) {
  const { t } = useT();
  const [wrongOnly, setWrongOnly] = useState(false);
  const [exportKind, setExportKind] = useState<ExportKind>();
  const exportTarget = useRef<HTMLDivElement>(null);
  const questions = [...answers.core, ...[...answers.reading, ...answers.listening].flatMap((part) => part.questions)];
  const wrong = questions.filter((question) => !question.ok).length;
  const filterLabel = t(wrongOnly ? "pl.studentMistakesOnly" : "pl.studentAllQuestions");

  function download(kind: ExportKind, format: "pdf" | "word") {
    flushSync(() => setExportKind(kind));
    try {
      const target = exportTarget.current;
      if (!target) return;
      for (const section of target.querySelectorAll("details")) section.open = true;
      if (format === "pdf") printPart(target, true);
      else toWord(target, [t("pl.title"), name, kind === "answers" ? filterLabel : t("pl.studentFullReport")].filter(Boolean).join(" - "));
    } finally {
      setExportKind(undefined);
    }
  }

  function downloads(kind: ExportKind) {
    const label = t(kind === "report" ? "pl.studentDownloadReport" : "pl.studentDownloadAnswers");
    return (
      <div className="flex flex-wrap items-center gap-1 noprint" role="group" aria-label={label}>
        <span className="small muted mr-1">{label}</span>
        <button type="button" className="btn plain sm" onClick={() => download(kind, "pdf")}><Icon name="dl" size="sm" />PDF</button>
        <button type="button" className="btn plain sm" onClick={() => download(kind, "word")}><Icon name="dl" size="sm" />Word</button>
      </div>
    );
  }

  const noMistakes = <p className="muted mt-2" role="status">{t("tp.noErrors")}</p>;
  return (
    <>
      <div className="mb-3">{downloads("report")}</div>
      {children}
      <section className="noprint mt-6">
        <h2 className="mb-1">{t("pl.answers")}</h2>
        <p className="small muted mt-0 mb-3">{t("pl.studentAnswersHint")}</p>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="seg xs" role="group" aria-label={t("pl.answers")}>
            <button type="button" aria-pressed={!wrongOnly} onClick={() => setWrongOnly(false)}>{t("pl.studentAllQuestions")} · {questions.length}</button>
            <button type="button" aria-pressed={wrongOnly} onClick={() => setWrongOnly(true)}>{t("pl.studentMistakesOnly")} · {wrong}</button>
          </div>
          {downloads("answers")}
        </div>
        {wrongOnly && wrong === 0 && noMistakes}
        <PlacementAnswers id={id} d={answers} teacher={false} reveal={[]} publicationId={publicationId} wrongOnly={wrongOnly} />
      </section>
      {exportKind && <div className="placement-report-export" ref={exportTarget}>
        {exportKind === "report" ? children : <p>{t("pl.title")} · {name}</p>}
        <h2>{exportKind === "report" ? t("pl.answers") : `${t("pl.answers")} · ${filterLabel}`}</h2>
        {exportKind === "answers" && wrongOnly && wrong === 0 && noMistakes}
        <PlacementAnswers id={id} d={answers} teacher={false} reveal={[]} forExport wrongOnly={exportKind === "answers" && wrongOnly} />
      </div>}
    </>
  );
}
