"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { useT } from "@/lib/i18n/client";
import { setManualCredit } from "@/lib/placement/manual-credit-actions";
import { revealState, toggleReveal } from "@/lib/placement/actions";
import type { ReviewData } from "@/lib/placement/review";
import type { StudentAnswers } from "@/lib/placement/report-publication";
import { Icon } from "../Icon";
import { Flag } from "./Flag";

/**
 * Разбор ответов. Учитель видит скрипты и «глазиком» открывает их ученику;
 * ученик видит скрипт, только пока учитель его открыл (страница спрашивает раз в 3 секунды).
 */
export const fmtSec = (ms: number) => (ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))} с` : `${Math.floor(ms / 60000)} мин ${Math.round((ms % 60000) / 1000)} с`);

type AnswerText = Omit<StudentAnswers["reading"][number], "questions"> & Partial<Pick<ReviewData["reading"][number], "script" | "plays">> & {
  questions: (StudentAnswers["reading"][number]["questions"][number] & Partial<Pick<ReviewData["reading"][number]["questions"][number], "tried">>)[];
};
export type ManualCredits = Record<string, { source: string; eventId: string | null; credited: boolean }>;

type Answers = {
  core: (StudentAnswers["core"][number] & Partial<Pick<ReviewData["core"][number], "tried" | "cf" | "typo" | "ms">>)[];
  reading: AnswerText[];
  listening: AnswerText[];
};

/** only — показать один раздел (разбор под своим блоком в выводе системы), без карточки и заголовка. */
export function PlacementAnswers({ id, d, teacher, reveal: initial, only, wrongOnly = false, publicationId, manualCredits, forExport = false }: { id: string; d: Answers; teacher: boolean; reveal: string[]; only?: "core" | "vocab" | "reading" | "listening"; wrongOnly?: boolean; publicationId?: string; manualCredits?: ManualCredits; forExport?: boolean }) {
  const { t } = useT();
  const router = useRouter();
  const [open, setOpen] = useState<Record<string, string>>({});
  const [rev, setRev] = useState<string[]>(initial);
  const [revealPending, start] = useTransition();
  const [revealError, setRevealError] = useState<string | null>(null);
  const [creditPending, startCredit] = useTransition();
  const [creditError, setCreditError] = useState<string | null>(null);
  const credit = (itemId: string, current: ManualCredits[string]) => startCredit(async () => {
    setCreditError(null);
    const result = await setManualCredit(id, itemId, current.source, current.eventId, !current.credited).catch(() => null);
    if (result?.ok) router.refresh();
    else setCreditError(itemId);
  });
  useEffect(() => {
    if (teacher || forExport) return;
    let stop = false;
    const tick = async () => { const r = await revealState(id, publicationId).catch(() => null); if (!stop && r) setOpen(r); };
    void tick();
    const h = setInterval(tick, 3000);
    return () => { stop = true; clearInterval(h); };
  }, [id, teacher, publicationId, forExport]);
  const flip = (itemId: string) => start(async () => {
    setRevealError(null);
    const result = await toggleReveal(id, itemId).catch(() => null);
    if (!result?.ok) {
      setRevealError(itemId);
      return;
    }
    setRev((r) => (r.includes(itemId) ? r.filter((x) => x !== itemId) : [...r, itemId]));
  });
  const L = ["A1", "A2", "B1", "B2", "C1"];
  // сквозная нумерация в порядке показа — чтобы ссылаться на вопрос в разговоре и в PDF
  const num = new Map<string, number>();
  for (const part of ["core", "vocab"] as const) for (const l of L) for (const x of d.core) if ((part === "vocab") === !!x.vocab && x.level === l) num.set(x.id, num.size + 1);
  for (const x of [...d.reading, ...d.listening]) for (const q of x.questions) num.set(q.id, num.size + 1);
  const tried = (list: (string | null)[]) => teacher && list.length > 0 && <div className="small muted"><Icon name="pencil" size="sm" /> {t("pl.tried")}: {list.map((v) => v ?? t("pl.dontKnow")).join(" → ")}</div>;
  const creditButton = (itemId: string) => {
    const entry = manualCredits?.[itemId];
    return entry && <>
      <button type="button" className="plflag prcredit" disabled={creditPending} onClick={() => credit(itemId, entry)}>
        <Icon name={entry.credited ? "undo" : "check"} size="sm" />{t(entry.credited ? "pl.creditUndo" : "pl.creditAccept")}
      </button>
      {creditError === itemId && <span className="small text-bad" role="alert">{t("pl.creditFailed")}</span>}
    </>;
  };
  return (
    <div className="flex flex-col gap-4">
      {(["core", "vocab"] as const).filter((part) => !only || only === part).map((part) => { const list = d.core.filter((x) => (part === "vocab") === !!x.vocab && (!wrongOnly || !x.ok)); return list.length > 0 && (
      <section key={part} className={only ? "" : "card"}>
        {!only && <h3 className="mt-0">{t(part === "vocab" ? "pl.part.vocab" : "pl.part.core")}</h3>}
        {L.filter((l) => list.some((x) => x.level === l)).map((l) => (
          <div key={l} className="mb-3">
            <div className="plab">{l}</div>
            <div className="flex flex-col gap-2">
              {list.filter((x) => x.level === l).map((x) => (
                <div key={x.id} className={`plans ${x.ok ? "ok" : "bad"}`}>
                  <div className="pranswer-line"><div className="flex min-w-0 items-start gap-2 grow"><span className="plnum">{num.get(x.id)}</span><Icon name={x.ok ? "check" : "close"} size="sm" /><div className="grow">
                    {x.base && <span className="plbase sm">{x.base}</span>} {x.type === "transform" ? <><span>{x.q}</span><br /><span>{x.frame}</span></> : <span>{x.q}</span>}
                    <div className="small mt-1">{x.ok ? <b>{x.given}</b> : <>{x.dk ? <span className="pill grey">{t("pl.dontKnow")}</span> : <s className="muted">{x.given || t("pl.noAnswer")}</s>} → <b>{x.right}</b></>}</div>
                    {tried(x.tried ?? [])}
                    <div className="small muted">{x.hinted && <span className="pill orange mr-1">{t("pl.withHint")}</span>}
                      {teacher && x.type === "fix" && <span className="pill violet mr-1">{t("pr.fixPill")}</span>}
                      {teacher && x.cf === 1 && !x.ok && <span className="pill red mr-1">{t("pr.sureWrongPill")}</span>}
                      {teacher && x.cf === 0 && <span className="pill grey mr-1">{t("pr.unsurePill")}</span>}
                      {teacher && x.typo && <span className="pill grey mr-1">{t("pr.typoPill")}</span>}
                      {x.topic}{x.explain ? ` · ${x.explain}` : ""}</div>
                  </div></div>{teacher && typeof x.ms === "number" && <span className={`plms ${x.ms < 3000 ? "fast" : x.ms > 60000 ? "slow" : ""}`} title={x.ms < 3000 ? t("pl.fastHint") : undefined}>{fmtSec(x.ms)}</span>}
                  {teacher && <div className="pranswer-actions noprint">
                    <Flag itemId={x.id} attempt={id} />
                    {creditButton(x.id)}
                  </div>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </section>
      ); })}
      {[...(!only || only === "reading" ? d.reading : []), ...(!only || only === "listening" ? d.listening : [])].filter((x) => !wrongOnly || x.questions.some((q) => !q.ok)).map((x) => (
        <section key={x.id} className="card flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="pill grey">{t(x.kind === "reading" ? "pl.part.reading" : "pl.part.listening")} · {x.level}</span>
            <h3 className="m-0 grow">{x.title}</h3>
            {teacher && typeof x.plays === "number" && <span className="small muted">{t("pl.playsUsed", { n: x.plays })}</span>}
            {teacher && <Flag itemId={x.id} attempt={id} />}
            {teacher && x.kind === "listening" && x.script && (
              <button type="button" className={`btn sm ${rev.includes(x.id) ? "primary" : "secondary"}`} aria-pressed={rev.includes(x.id)} disabled={revealPending} onClick={() => flip(x.id)} title={t(rev.includes(x.id) ? "pl.hideScriptFromStudent" : "pl.eyeHint")}>
                <Icon name={rev.includes(x.id) ? "eye" : "eyeoff"} size="sm" />{rev.includes(x.id) ? t("pl.hideScriptFromStudent") : t("pl.showScript")}
              </button>
            )}
          </div>
          {x.passage && <details><summary className="small">{t("pl.textShow")}</summary><div className="tpassage plpassage mt-2">{x.passage}</div></details>}
          {!forExport && x.audio && <audio controls src={x.audio} className="w-full" preload="none" />}
          {revealError === x.id && <p className="small text-bad m-0" role="alert">{t("pl.scriptUpdateFailed")}</p>}
          {teacher && x.script && <details>
            <summary className="btn secondary sm w-fit">{t("pl.readScript")}</summary>
            <div className="tpassage plscript mt-2">{x.script}</div>
          </details>}
          {!teacher && open[x.id] && <div className="tpassage plscript"><div className="small mb-1 font-bold"><Icon name="eye" size="sm" /> {t("pl.script")}</div>{open[x.id]}</div>}
          {x.questions.filter((q) => !wrongOnly || !q.ok).map((q) => (
            <div key={q.id} className={`plans ${q.ok ? "ok" : "bad"}`}>
              <div className="pranswer-line"><div className="grow flex min-w-0 items-start gap-2"><span className="plnum">{num.get(q.id)}</span><Icon name={q.ok ? "check" : "close"} size="sm" /><div className="grow">
                <span>{q.q}</span>
                <div className="small mt-1">{q.ok ? <b>{q.options[Number(q.given)] ?? String(q.given ?? "")}</b> : <>{q.dk ? <span className="pill grey">{t("pl.dontKnow")}</span> : <s className="muted">{q.given === null ? t("pl.noAnswer") : q.options[Number(q.given)] ?? String(q.given)}</s>} → <b>{q.options[q.answer]}</b></>}</div>
                {tried(q.tried ?? [])}
                {q.explain && <div className="small muted">{q.explain}</div>}
              </div></div>{teacher && <div className="pranswer-actions noprint"><Flag itemId={x.id} qid={q.id} attempt={id} />{creditButton(q.id)}</div>}</div>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
