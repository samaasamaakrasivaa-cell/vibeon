"use client";

import { useEffect, useRef, useState } from "react";
import { required as essential, priorityLabel } from "@/lib/homework-priority";
import { homeworkUrl, type StepInfo } from "@/lib/homework-progress";
import { fragments, fragmentText, modes, times, type Conditions, type FragmentRules } from "@/lib/study/fragments";
import { openingReady, takeOpening, transferOpening, type ShortOpening } from "@/lib/class/short-opening";
import { logChoice } from "@/lib/study/plan-actions";
import { homeworkTarget } from "@/lib/study/homework-target";
import { TYPES, isType } from "@/lib/tasks/catalog";
import { Icon } from "@/components/Icon";
import { PlanHomework } from "./PlanHomework";

type Props = {
  lesson: string; steps: StepInfo[]; rules: FragmentRules; en: boolean; planning: boolean;
  go?: (step: StepInfo, item?: number) => void; disabled?: boolean;
  onOpening?: (opening?: ShortOpening) => void;
  onNotes?: () => void; onAll?: () => void;
};

function chunk({ id, batch, generation, planVersion }: StepInfo, items: number[]) {
  return items.length ? { id, batch, generation, version: planVersion, items } : undefined;
}

const segments = "seg grid! w-full min-w-0 grid-cols-2 @min-[30rem]:grid-cols-4";
const option = "min-w-0 min-h-9! px-1.5! py-1! justify-center text-center leading-tight whitespace-normal aria-pressed:ring-1 aria-pressed:ring-accent/60";
const defaults: Conditions = { minutes: 0, mode: "any" };
const storageKey = (lesson: string) => "homework:fragments:" + lesson;

export function resetFragments(lesson: string) {
  try { sessionStorage.removeItem(storageKey(lesson)); } catch { /* Private browsing. */ }
}

export function ShortHomework({ lesson, steps, rules, en, go, planning, disabled, onNotes, onAll, onOpening }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [choice, setChoice] = useState(defaults);
  const [started, setStarted] = useState<ReturnType<typeof chunk>>();
  const conditionsButton = useRef<HTMLButtonElement>(null);
  const pendingFilter = useRef<Promise<void> | undefined>(undefined);
  const exposureRef = useRef<{ id: string; target: ReturnType<typeof homeworkTarget> | null; expires: number } | undefined>(undefined);

  const register = (opening: ShortOpening, conditions: Conditions, restored: boolean) => {
    const exposure = { id: opening.id, target: opening.target };
    exposureRef.current = opening;
    const record = async () => {
      // Restoring conditions alone is not an exposure. Only an explicit click
      // starts a fresh one if there is no corresponding filter in this document.
      if (restored) await logChoice(lesson, { kind: "filter", ...conditions, exposure });
      await logChoice(lesson, { kind: "open", ...conditions, exposure });
    };
    // Next queues open behind filter both on restore and on a quick in-class click.
    const twoRequests = restored || !!pendingFilter.current;
    onOpening?.({ ...opening, ready: openingReady(record(), twoRequests ? 1600 : 800) });
  };

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey(lesson)) || "null");
      if (times.includes(saved?.minutes) && modes.includes(saved?.mode)) {
        const conditions = { minutes: saved.minutes, mode: saved.mode };
        setChoice(conditions);
        setExpanded(true);
        // Link from the dashboard. Recompute the chunk from the current attempt,
        // never from a saved answer or a cached list of missing lines.
        const match = go && fragments(steps, rules, conditions).suggestion;
        if (go) {
          const href = match ? homeworkUrl(lesson, match.step) : "";
          const pending = takeOpening(href);
          if (match && location.pathname + location.search + location.hash === href) {
            setStarted(chunk(match.step, match.items));
            if (pending && conditions.minutes) {
              const target = homeworkTarget(lesson, steps, match.step);
              // Log in the destination so leaving the dashboard cannot abort the opening.
              register({ id: pending.id, expires: pending.expires, target }, conditions, pending.restored);
            }
          }
        }
      }
    } catch { /* The same controls work without browser storage. */ }
  }, [lesson]);

  const { minutes, mode } = choice;
  const { required, suggestion: next, later } = fragments(steps, rules, choice);
  const optional = next && !essential(next.step);
  const recording = later?.action === "record";
  const current = started && steps.find(s => s.id === started.id && s.batch === started.batch && s.generation === started.generation && s.planVersion === started.version);
  const left = started?.items.filter(n => current?.missing.includes(n));
  const finished = current && !disabled && (current.phase === "completed" || current.action === "check" || current.action === "fill" && !left?.length);
  const items = next && next.step === current && left?.length ? left : next?.items ?? [];
  const [detail, label] = next ? fragmentText(next.step, items, en) : ["", ""];
  const type = next?.step.type;
  const title = type && isType(type) ? TYPES[type][en ? "en" : "ru"] : "";
  const filter = (value: Conditions) => {
    onOpening?.();
    const step = fragments(steps, rules, value).suggestion?.step;
    const exposure = value.minutes && globalThis.crypto?.randomUUID
      ? { id: globalThis.crypto.randomUUID(), target: step ? homeworkTarget(lesson, steps, step) : null }
      : undefined;
    exposureRef.current = exposure && { ...exposure, expires: Date.now() + value.minutes * 60_000 };
    const request = logChoice(lesson, { kind: "filter", ...value, exposure }).catch(() => {});
    pendingFilter.current = exposure ? openingReady(request) : undefined;
    if (go) {
      const current = pendingFilter.current;
      void request.then(() => { if (pendingFilter.current === current) pendingFilter.current = undefined; });
    }
  };
  const selection = () => {
    if (!next || !minutes || !globalThis.crypto?.randomUUID) {
      void logChoice(lesson, { kind: "open", ...choice }).catch(() => {});
      return;
    }
    const target = homeworkTarget(lesson, steps, next.step);
    const recorded = exposureRef.current;
    if (recorded && recorded.expires > Date.now() && JSON.stringify(recorded.target) === JSON.stringify(target))
      return { opening: { id: recorded.id, target, expires: recorded.expires }, restored: false };
    return { opening: { id: globalThis.crypto.randomUUID(), target, expires: Date.now() + minutes * 60_000 }, restored: true };
  };
  const change = (value: Conditions) => {
    setChoice(value);
    setStarted(undefined);
    try { sessionStorage.setItem(storageKey(lesson), JSON.stringify(value)); } catch { /* In memory only. */ }
    filter(value);
  };
  const reset = () => {
    resetFragments(lesson);
    setChoice(defaults);
    setStarted(undefined);
    setExpanded(false);
    onAll?.();
    filter(defaults);
  };
  const open = () => {
    const selected = selection();
    if (next && go) {
      setStarted(chunk(next.step, items));
      go(next.step, items[0]);
      if (selected) register(selected.opening, choice, selected.restored);
      else onOpening?.();
    }
  };

  if (!Object.keys(rules).length) return null;
  const labels = en ? ["Any", "No microphone", "No sound", "Writing only"] :
    ["Любые", "Без микрофона", "Без звука", "Только письменные"];
  return <section className="w-full min-w-0 my-2 wrap-anywhere">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <button type="button" className="btn plain sm min-w-0 max-w-full whitespace-normal text-left" aria-expanded={expanded}
        onClick={() => { if (!expanded) change(choice); setExpanded(!expanded); }}>
        <Icon name="clock" size="sm" />{en ? "What can I do now?" : "Что я могу сделать сейчас?"}
      </button>
      {(expanded || minutes !== 0 || mode !== "any") &&
        <button type="button" className="btn plain sm" onClick={reset}>{en ? "Show all" : "Показать всё"}</button>}
    </div>
    {expanded && <div className="mt-2 p-3 rounded-2xl flex flex-col gap-3" style={{ background: "var(--surface2)" }}>
      <div className="@container flex flex-col gap-2">
        <div className={segments} role="group" aria-label={en ? "Time available" : "Сколько есть времени"}>
          {times.map(time => <button key={time} type="button"
            className={option} aria-pressed={minutes === time} onClick={() => change({ minutes: time, mode })}>
            {time ? time + (en ? " min" : " минут") : en ? "No limit" : "Без ограничения"}
          </button>)}
        </div>
        <div className={segments} role="group" aria-label={en ? "Conditions" : "Условия"}>
          {modes.map((value, i) => <button key={value} type="button" className={option}
            ref={value === mode ? conditionsButton : null} aria-pressed={mode === value} onClick={() => change({ minutes, mode: value })}>{labels[i]}</button>)}
        </div>
      </div>
      <div aria-live="polite" className="small">
        {finished && <div className="mb-1">{en ? "That part is done. Ready to continue?" : "С этой частью всё. Продолжим?"}</div>}
        {next ? <>
          {optional && <span className="pill violet mr-1">{priorityLabel(next.step.priority ?? "essential", en)}</span>}
          <strong>{title}</strong> · {detail}
          {!!items.length && <div className="muted">{en ? "A suggested amount, not a time limit." : "Это ориентир. Таймера нет."}</div>}
        </> : !recording && (en ? "No steps match these conditions." : "Под эти условия пока нет подходящих шагов.")}
        {mode === "noMic" && recording && !onNotes && <p className="muted mt-2">{en ?
          "If notes are allowed, jot down keywords in a private note on your device." :
          "Если задание разрешает подсказки, запиши опорные слова в личных заметках на устройстве."}</p>}
        {optional && required.length > 0 && !later && <div>{en ? "Required work remains in the full assignment." : "В полной версии остались обязательные задания."}</div>}
        {later && <div className="mt-1">
          <strong>{priorityLabel(later.priority ?? "essential", en)}</strong> · {recording ?
            en ? "A recording is left. Choose a time when you can speak." : "Осталась запись. Выбери время, когда сможешь говорить." :
            isType(later.type) && TYPES[later.type][en ? "en" : "ru"]}
        </div>}
      </div>
      <div className="flex flex-wrap items-center gap-2 [&>.btn]:max-w-full [&>.btn]:whitespace-normal">
        {next && (go || disabled ?
          <button type="button" className="btn primary sm" disabled={disabled} onClick={open}>{label}</button> :
          <a className="btn primary sm" href={homeworkUrl(lesson, next.step)} onClick={async event => {
            const href = homeworkUrl(lesson, next.step);
            event.currentTarget.setAttribute("href", href);
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.defaultPrevented) return;
            const selected = selection();
            if (!selected) return;
            const link = event.currentTarget;
            const pending = pendingFilter.current;
            if (pending && !selected.restored) {
              // Navigating immediately can abort the filter request on a slow connection.
              // Never follow a stale link after another choice, reset or double click.
              event.preventDefault();
              await pending;
              if (pendingFilter.current !== pending || !link.isConnected || link.getAttribute("href") !== href) return;
              pendingFilter.current = undefined;
              location.assign(transferOpening(href, selected.opening));
            } else link.href = transferOpening(href, selected.opening, selected.restored);
          }}>{label}</a>)}
        {!next && <>
          <button type="button" className="btn secondary sm" onClick={() => { change(defaults); conditionsButton.current?.focus(); }}>{en ? "Change conditions" : "Изменить условия"}</button>
          {go ? <button type="button" className="btn plain sm" onClick={reset}>{en ? "All exercises" : "Все задания"}</button> :
            <a className="btn plain sm" href={homeworkUrl(lesson)} onClick={reset}>{en ? "All exercises" : "Все задания"}</a>}
        </>}
        {planning && later && !disabled && <PlanHomework lessonId={lesson} steps={steps} step={later}
          en={en} noMic={mode === "noMic"} onNotes={onNotes} />}
      </div>
    </div>}
  </section>;
}
