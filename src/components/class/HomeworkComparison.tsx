"use client";

import { useEffect, useState } from "react";
import { Dialog } from "../Dialog";
import type { Comparison } from "@/lib/class/homework-comparison";

type Props = { lessonId: string; taskId: string; generation?: number; en: boolean; onClose: () => void };

function AnswerVersion({ value, label, accepted, en }: {
  value: Comparison["current"]; label: string; accepted: boolean; en: boolean;
}) {
  return <section className="min-w-0 rounded-2xl p-4 bg-surface2 whitespace-pre-wrap [overflow-wrap:anywhere]">
    <h3 className="mb-3"><span className={accepted ? "pill green" : "pill grey"}>{label}</span></h3>
    {value.recording && <audio className="w-full" controls preload="none" aria-label={label} src={value.recording} />}
    {value.rows?.map(({ text, edited, notes }, i) => <div key={i} className="mb-3 last:mb-0">
      <p className="m-0">{value.rows!.length > 1 && <span className="muted">{i + 1}. </span>}{text}</p>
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
  return <ComparisonDialog key={url} url={url} {...props} />;
}

function ComparisonDialog({ url, en, onClose }: Pick<Props, "en" | "onClose"> & { url: string }) {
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
      <div className={view.previous ? "grid gap-3 md:grid-cols-2" : ""}>
        {view.previous && <AnswerVersion value={view.previous} label={en ? "Before revision" : "До доработки"} accepted={false} en={en} />}
        <AnswerVersion value={view.current} label={en ? "Accepted answer" : "Принятый ответ"} accepted en={en} />
      </div>}
  </Dialog>;
}
