"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "../Dialog";
import { compareWriting } from "@/lib/class/homework-comparison-text";
import type { Comparison } from "@/lib/class/homework-comparison";

type Props = { lessonId: string; taskId: string; generation?: number; en: boolean; onClose: () => void };

function AnswerVersion({ value, label, accepted, en, changes }: {
  changes?: ReturnType<typeof compareWriting>[];
  value: Comparison["current"]; label: string; accepted: boolean; en: boolean;
}) {
  return <section className="min-w-0 rounded-2xl p-4 bg-surface2 whitespace-pre-wrap [overflow-wrap:anywhere]">
    <h3 className="mb-3"><span className={accepted ? "pill green" : "pill grey"}>{label}</span></h3>
    {value.recording && <audio className="w-full" controls preload="none" aria-label={label} src={value.recording} />}
    {value.rows?.map(({ text, edited, notes }, i) => <div key={i} className="mb-3 last:mb-0">
      <p className="m-0">{value.rows!.length > 1 && <span className="muted">{i + 1}. </span>}{changes?.[i]?.[accepted ? "current" : "old"].map((piece, index) => piece.changed ?
        <mark key={index} className="rounded-sm bg-accent-bg text-text underline decoration-accent underline-offset-2">{piece.text}</mark> :
        piece.text) ?? text}</p>
      {edited !== undefined && <details className="mt-2 small">
        <summary className="cursor-pointer">{en ? "Teacher’s version" : "Вариант преподавателя"}</summary>
        <p>{edited}</p>
      </details>}
      {notes.map(({ quote, replacement, note }, j) =>
        <div key={j} className="mt-2 small rounded-xl bg-surface p-3">
          <q>{quote}</q>{replacement !== undefined && <> → {replacement || (en ? "Remove" : "Убрать")}</>}
          {note && <div className="mt-1">{note}</div>}
        </div>)}
    </div>)}
    {!!value.comments.length && <div className="mt-3 pt-3 border-t border-sep">
      <b className="small">{en ? "Feedback" : "Отзыв"}</b>
      {value.comments.map((text, i) => <p key={i} className="my-1">{text}</p>)}
    </div>}
  </section>;
}

export function HomeworkComparison({ lessonId, taskId, generation, ...props }: Props) {
  const params = new URLSearchParams({ taskId });
  if (generation !== undefined) params.set("generation", String(generation));
  const url = `/api/class/${encodeURIComponent(lessonId)}/comparison?${params}`;
  // Remount before drawing a new learner, even if the previous request is still in flight.
  return <ComparisonDialog key={url} url={url} lessonId={lessonId} taskId={taskId} generation={generation} {...props} />;
}

function ComparisonDialog({ url, lessonId, taskId, generation, en, onClose }: Props & { url: string }) {
  const panel = useRef<HTMLDivElement>(null);
  const reported = useRef(false);
  const [view, setView] = useState<Comparison | null>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        const data = response.ok ? await response.json() as Comparison : null;
        if (!controller.signal.aborted) setView(data);
      } catch {
        if (!controller.signal.aborted) setView(null);
      }
    }
    void read();
    return () => controller.abort();
  }, [url, retry]);

  const changes = useMemo(() => {
    const previous = view?.previous?.rows;
    if (!previous || !view?.current.rows || previous.length !== view.current.rows.length) return;
    return view.current.rows.map((row, i) => compareWriting(previous[i].text, row.text));
  }, [view]);

  useEffect(() => {
    if (!view?.previous || !view.current) return;
    function report() {
      if (reported.current || document.hidden || !panel.current?.closest("dialog")?.open) return;
      reported.current = true;
      window.dispatchEvent(new CustomEvent("vibeon:homework-compared", { detail: { lessonId, taskId, generation } }));
    }
    report();
    document.addEventListener("visibilitychange", report);
    return () => document.removeEventListener("visibilitychange", report);
  }, [view, lessonId, taskId, generation]);

  const previousLabel = view?.previousIsFirst
    ? (en ? "First version" : "Первая версия")
    : (en ? "Previous version" : "Предыдущая версия");
  const currentLabel = view?.previous
    ? (en ? "After revision" : "После доработки")
    : (en ? "Accepted answer" : "Принятый ответ");

  return <Dialog open wide onClose={onClose}
    title={view?.previous ? en ? "Accepted revision" : "Принятая доработка" : en ? "Feedback" : "Отзыв"}>
    {view?.title && <div className="mb-3 muted [overflow-wrap:anywhere]">{view.title}</div>}
    {view === undefined ? <p role="status">{en ? "Loading…" : "Загрузка…"}</p> :
      !view ? <div role="alert">
        <p>{en ? "Could not open this answer. Check your connection and the current assignment." :
          "Не удалось открыть ответ. Проверьте соединение и актуальность выдачи."}</p>
        <button type="button" className="btn secondary sm" onClick={() => { setView(undefined); setRetry(retry + 1); }}>
          {en ? "Retry" : "Повторить"}
        </button>
      </div> :
      <div ref={panel} className={view.previous ? "grid gap-3 md:grid-cols-2" : ""} onPlayCapture={event => {
        if (event.target instanceof HTMLAudioElement && !event.target.paused) {
          for (const other of event.currentTarget.querySelectorAll("audio")) if (other !== event.target) other.pause();
        }
      }}>
        {view.previous && <AnswerVersion changes={changes} value={view.previous} label={previousLabel} accepted={false} en={en} />}
        <AnswerVersion changes={changes} value={view.current} label={currentLabel} accepted en={en} />
      </div>}
  </Dialog>;
}
