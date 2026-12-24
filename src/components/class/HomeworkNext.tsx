"use client";
import { useEffect, useRef, useState } from "react";
import { priorityProgress, priorityLabel, required, optionalLabel } from "@/lib/homework-priority";
import { describeAction, type StepInfo } from "@/lib/homework-progress";

export function focusStep(step: StepInfo, requested = 0) {
  const block = document.getElementById("task-" + step.id);
  if (!block) return;
  const n = step.missing.includes(requested) ? requested : step.missing[0];
  const selectors: Record<string,string> = {
    gap: ".tk-lines .tk-gapw", drag: ".tk-lines .tk-gapw", dropdown: ".tk-lines .tk-gapw",
    test: "[data-hw-item]", tf: ".tk-tf", errors: ".tk-lines > li", open: "textarea.textarea",
    translate: ".tk-line", transform: ".tk-line", dictation: ".tk-line", essay: "textarea.textarea",
  };
  const row = step.action === "fill" && n && selectors[step.type] ?
    block.querySelectorAll<HTMLElement>(selectors[step.type])[n - 1] : undefined;
  const action = step.action === "check" ? ".tk-bar .primary" :
    ["finish","submit"].includes(step.action) ? "[data-hw-submit]" : "";
  const target = row ?? (action ? block.querySelector<HTMLElement>(action) : null) ?? block;
  const input = "textarea, input:not([type=hidden]), button:not(:disabled), [contenteditable=true]";
  const field = target.matches(input) ? target : target === block ? block : target.querySelector<HTMLElement>(input) ?? target;
  if (field.tabIndex < 0) field.tabIndex = -1;
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: "center", inline: "nearest" });
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    field.animate([{outline:"3px solid #007aff"}, {outline:"3px solid transparent"}], { duration: 1800 });
}

export function HomeworkNext({ plan, myLessons, steps, actions, en, saving, pending, go, hideProgress }: {
  plan?: (step:StepInfo,series:boolean)=>React.ReactNode; myLessons:()=>void; steps: StepInfo[]; actions: StepInfo[]; en: boolean; saving: boolean; pending: number;
  go: (step: StepInfo, item?: number) => void; hideProgress?: boolean;
}) {
  const {essential,optional,recommended,extra,essentialReady,skipped} = priorityProgress(steps);
  const previous = useRef(essential.remaining);
  const [finished, setFinished] = useState(false);
  const [notice, setNotice] = useState("");
  const first = actions[0];
  const revision = steps.filter(s=>s.phase==="revision").length;
  const blocked = steps.filter(s => s.phase === "blocked").length;
  const total = essential.total;
  useEffect(() => {
    if (saving) return;
    if (essential.remaining || skipped) setFinished(false);
    else if (previous.current && !blocked && total) setFinished(true);
    previous.current = essential.remaining;
  }, [essential.remaining, skipped, blocked, total, saving]);
  // Read the latest assignment only when following a link. Saving an answer must not move focus.
  const linkTarget = useRef({ steps, en, go });
  useEffect(() => { linkTarget.current = { steps, en, go }; }, [steps, en, go]);
  useEffect(() => {
    function follow(changed: boolean) {
      const { steps, en, go } = linkTarget.current;
      setNotice("");
      const url = new URL(location.href);
      if (!url.hash.startsWith("#task-")) return;
      const step = steps.find(s => "#task-" + s.id === url.hash);
      if (!step) return setNotice(en ? "This assignment is no longer available." : "Эта выдача больше недоступна.");
      const q = url.searchParams;
      if (q.has("generation") && Number(q.get("generation")) !== step.generation ||
        q.has("planVersion") && Number(q.get("planVersion")) !== step.planVersion ||
        q.has("batch") && q.get("batch") !== step.batch)
        return setNotice(en ? "The assignment has changed. Open the current attempt." : "Выдача изменилась. Открой текущую попытку.");
      if (step.phase === "completed") setNotice(en ? "This exercise is already complete" : "Это упражнение уже выполнено");
      const item = Number(q.get("item"));
      if (!changed) return focusStep(step, item);
      // A native fragment change can otherwise be reverted by the next App Router render.
      // Sync the current entry without creating another navigation or requesting lesson data.
      window.history.replaceState(null, "", url);
      go(step, item);
    }
    const timer = window.setTimeout(() => follow(false), 350);
    const navigate = () => { clearTimeout(timer); follow(true); };
    window.addEventListener("hashchange", navigate);
    return () => { clearTimeout(timer); window.removeEventListener("hashchange", navigate); };
  }, []);
  const [detail, label] = first ? describeAction(first, en) : ["",""];
  // Compact progress hides a redundant initial prompt, not the next optional exercise.
  const starting = !!hideProgress && !!first && first.phase === "unstarted" && !first.filled && first.action === "fill" &&
    !(essentialReady && !required(first));
  if (starting && !notice && !optional.total && !revision && !pending && !blocked) return null;
  if (!total && !optional.total && !blocked && !notice) return null;
  return <section className="mb-4 rounded-2xl p-4 flex flex-wrap items-center gap-3" style={{ background:"var(--accent-bg)" }}>
    <div className="grow min-w-0" aria-live="polite">
      {!!notice && <p className="m-0 small">{notice}</p>}
      {saving && <span className="sr-only">{en ? "Waiting for save confirmation" : "Ждём подтверждения сохранения"}</span>}
      {!hideProgress && (!total && optional.total>0 && !essential.blocked ? <b>{en?"Optional practice":"Практика по желанию"}</b> :
        !!total && <b>{optional.total ? en ? `For class — ${essential.done} of ${total}` : `К уроку — ${essential.done} из ${total}` :
          <>{finished && !skipped && !saving ? en ? "All done! " : "Всё готово! " : ""}
          {en ? `${essential.done} of ${total} complete` : `Выполнено ${essential.done} из ${total}`}
          {!!essential.remaining && (en ? ` · ${essential.remaining} left` : ` · Осталось ${essential.remaining}`)}</>}</b>)}
      {!!optional.total && <>
        <div className="small">{en ? `Optional practice — ${optional.done} of ${optional.total}` :
          `Дополнительная практика — ${optional.done} из ${optional.total}`}</div>
        <div className="small muted">{[
          recommended.total > 0 && `${priorityLabel("recommended", en)} · ${recommended.done}/${recommended.total}`,
          extra.total > 0 && `${priorityLabel("extra", en)} · ${extra.done}/${extra.total}`,
        ].filter(Boolean).join(" · ")}</div>
        {essentialReady && !saving && <p className="m-0 mt-1"><strong>{en?"You’re ready for class.":"К уроку всё готово."}</strong>
          {!!optional.remaining && (en ? optional.remaining===2 ? " Two optional exercises are available." :
            ` Optional exercises available — ${optional.remaining}.` : optional.remaining===2 ?
              " Осталось два упражнения по желанию." : ` Осталось по желанию — ${optional.remaining}.`)}</p>}
      </>}
      {!!revision && <div className="small">{en?"Revision":"На доработке"} · {revision}</div>}
      {first && !starting && <div className="small">{first.help && (en ? "Marked for discussion · " : "Отмечено для разбора · ")}{required(first)?detail:optionalLabel(first,en)}</div>}
      {!!pending && <div className="small">{en ? "Awaiting teacher review" : "На проверке у преподавателя"} · {pending}</div>}
      {!!blocked && <div className="small">{en ? "Teacher needs to check the task" : "Преподавателю нужно проверить задание"} · {blocked}</div>}
    </div>
    {first && plan && <div key={first.id}>{plan?.(first,false)}</div>}
    {essentialReady && !!optional.total && <button className="btn primary sm" disabled={saving} onClick={myLessons}>{en?"My lessons":"К моим урокам"}</button>}
    {first && !starting && <button className="btn primary sm" disabled={saving} onClick={() => go(first)}>{essentialReady && !required(first) && first.action!=="check" && first.phase!=="revision" ? en?"Continue practice":"Продолжить практику" : label}</button>}
  </section>;
}

export function ExitHomework({ en, actions, done, unsafe, audio, stay, leave, retry, plan, title }: {
  plan?: (step: StepInfo) => React.ReactNode; title: (step: StepInfo) => string;
  en: boolean; actions: StepInfo[]; done: number; unsafe: boolean; audio:boolean;
  stay: (step?: StepInfo) => void; leave: () => void; retry: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} onCancel={event => { if (event.target === event.currentTarget) stay(); }} className="card m-auto w-full max-w-md backdrop:bg-black/30">
    <h3>{unsafe ? en ? "Some changes may be lost" : "Можно потерять несохранённые ответы" :
      en ? "Done for today?" : "На сегодня всё?"}</h3>
    {audio && <p>{en ? "Your recording is only on this device. Stay to save it." : "Запись пока только на устройстве. Останься, чтобы сохранить её."}</p>}
    {!unsafe && <p>{en ? `${done} of ${done+actions.length} complete` : `Выполнено ${done} из ${done+actions.length}`}</p>}
    {!unsafe && actions.slice(0,3).map(s => <div key={s.id} className="mb-3 flex flex-wrap items-center gap-2">
      <button type="button" className="alink grow min-w-0 text-left break-words" onClick={() => stay(s)}>
        {plan && <b className="block">{title(s)}</b>}
        {describeAction(s,en)[0]}
      </button>
      {plan?.(s)}
    </div>)}
    <div className="mt-4 flex flex-wrap gap-2">
      {unsafe && !audio && <button className="btn primary sm" onClick={retry}>{en ? "Retry save" : "Повторить сохранение"}</button>}
      <button className="btn tinted sm" onClick={() => stay(unsafe ? undefined : actions[0])}>{unsafe ? en ? "Stay" : "Остаться" : en ? "Continue" : "Продолжить"}</button>
      <button className="btn plain sm" onClick={leave}>{unsafe ? en ? "Leave anyway" : "Всё равно выйти" : en ? "Leave" : "Выйти"}</button>
    </div>
  </dialog>;
}
