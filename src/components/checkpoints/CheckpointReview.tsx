"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { confirmCheckpoint } from "@/lib/checkpoints/actions";
import { pointMark, type checkpointResult, type PointMark } from "@/lib/checkpoints/definition";
import type { CheckpointLanguage } from "@/lib/checkpoints/language";
import { useT } from "@/lib/i18n/client";
import { Icon } from "../Icon";
import { CheckpointAnswerCard } from "./CheckpointAnswerCard";
import { CheckpointQuestionNote } from "./CheckpointQuestionNote";
import { CheckpointResponseLanguage } from "./CheckpointResponseLanguage";
import { CheckpointReport, type CheckpointReportMeta } from "./CheckpointReport";

type Result = ReturnType<typeof checkpointResult>;

export function CheckpointReview({ id, result, published, language, questionNotes, meta, publishedScores }: {
  meta: CheckpointReportMeta; publishedScores?: { correct: number; total: number };
  id: string; result: Result; published: boolean; language?: Record<string, CheckpointLanguage>;
  questionNotes?: Record<string, string>;
}) {
  const { t } = useT();
  const [decisions, setDecisions] = useState<Record<string, boolean | null>>({});
  const [points, setPoints] = useState<Record<string, { max: string; score: string }>>({});
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  const input: Record<string, boolean | PointMark | null> = {};
  const rows = result.rows.map(row => {
    const change = points[row.id];
    if (change) {
      const parsed = pointMark.safeParse({ max: Number(change.max), score: Number(change.score) });
      if (!change.score.trim() || !parsed.success) return { ...row, score: null, right: null };
      input[row.id] = parsed.data;
      return { ...row, ...parsed.data, right: parsed.data.score === parsed.data.max };
    }
    const decision = decisions[row.id];
    if (decision === undefined) return row;
    input[row.id] = decision;
    const right = decision ?? row.automatic;
    return { ...row, right, score: Number(right) };
  });
  const unmarked = rows.some(row => row.score === null);
  const graded = rows.filter(row => row.graded);
  const total = graded.reduce((sum, row) => sum + Math.round(row.max * 100), 0) / 100;
  const correct = graded.reduce((sum, row) => sum + Math.round((row.score ?? 0) * 100), 0) / 100;

  const changed = Object.keys(decisions).length > 0 || Object.keys(points).length > 0;

  return <div className="flex flex-col gap-3">
    <CheckpointReport meta={meta} rows={rows}
      correct={!changed ? publishedScores?.correct ?? correct : correct}
      total={!changed ? publishedScores?.total ?? total : total}
      pending={unmarked} draft={!published || changed} renderRow={(_row, index, duration) => {
        const row = rows[index];
        const original = result.rows[index];
        const fields = points[row.id] ?? {
          max: original.score === null ? "" : String(original.max), score: original.score === null ? "" : String(original.score),
        };
        const edit = (name: "max" | "score", value: string) =>
          setPoints(current => ({ ...current, [row.id]: { ...fields, ...current[row.id], [name]: value } }));
        const overridden = row.right !== row.automatic;
        const decisionLabel = overridden ? (row.right ? "pl.creditUndo" : "st.checkpointRestoreAnswer") :
          row.right ? "st.checkpointRejectAnswer" : "pl.creditAccept";
        return <CheckpointAnswerCard key={row.id} row={row} number={index + 1} duration={duration}
          audio={row.recording ? <CheckpointResponseLanguage id={id} itemId={row.id}
            recording={row.recording} answer={row.value} initial={language?.[row.id]} /> : undefined}
          actions={<>
            <CheckpointQuestionNote id={id} itemId={row.id} note={questionNotes?.[row.id]} />
            {!row.manual && row.type !== "test-multi" && row.answered && <button className="plflag prcredit" type="button" disabled={pending}
              onClick={() => setDecisions(current => ({ ...current, [row.id]: overridden ? null : !row.right }))}>
              <Icon name={overridden ? "undo" : row.right ? "close" : "check"} size="sm" />{t(decisionLabel)}
            </button>}
          </>}>
          {row.stage !== row.questionTopic && <div className="small muted">{row.stage}</div>}
          {!row.graded && <div className="small muted">{t("st.checkpointPractice")}</div>}
          {row.answered && (row.type === "open" || row.type === "essay") && <CheckpointResponseLanguage id={id} itemId={row.id}
            answer={row.value} initial={language?.[row.id]} />}
          {row.right && row.expected && row.expected !== row.value && <p className="small mb-0">{t("pl.correct")} <b>{row.expected}</b></p>}
          {row.key && <p className="small">Ключ для преподавателя · {row.key}</p>}
          {row.first && row.first !== row.value && <p className="small muted">Первый ответ · {row.first}</p>}
          {row.manual && <div className="grid gap-3 sm:grid-cols-2 mt-3">
            <label className="field">Максимальный балл
              <input className="input" type="number" min="0.01" max="1000" step="0.01" inputMode="decimal" value={fields.max}
                disabled={pending} onChange={event => edit("max", event.target.value)} />
            </label>
            <label className="field">Балл ученика
              <input className="input" type="number" min="0" max={fields.max || undefined} step="0.01" inputMode="decimal"
                value={fields.score} readOnly={!row.answered} disabled={pending} onChange={event => edit("score", event.target.value)} />
            </label>
            {points[row.id] && row.score === null &&
              <p className="small muted sm:col-span-2 m-0">Укажите максимум больше нуля и балл от нуля до максимума.</p>}
          </div>}
        </CheckpointAnswerCard>;
      }} />
    <section className="card">
      <h2 className="mt-0">{published ? "Результат опубликован" : "Проверка среза"}</h2>
      {!published && <p className="muted m-0">{unmarked ? "Оцените открытые ответы и опубликуйте результат." :
        "После публикации результат появится у ученика в «Моих тестах» и в прогрессе."}</p>}
    </section>
    {error && <p className="alert" role="alert">{error}</p>}
    <button className="btn primary self-start" disabled={pending || unmarked} onClick={() => start(async () => {
      try {
        const response = await confirmCheckpoint(id, input);
        if (response.error) return setError(response.error);
        setDecisions({}); setPoints({}); setError(""); router.refresh();
      } catch { setError("Не удалось сохранить оценки. Попробуйте ещё раз."); }
    })}>Сохранить и опубликовать результат</button>
  </div>;
}
