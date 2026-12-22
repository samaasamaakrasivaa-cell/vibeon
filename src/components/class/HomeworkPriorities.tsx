"use client";
import { useState } from "react";
import { priorityLabel as priorityName } from "@/lib/homework-priority";
import { priorities, priorityAllowed, type Priority, type PrioritySnapshot } from "@/lib/class/homework-priority";
import { homeworkTaskDone } from "@/lib/homework-review";
import { TYPES } from "@/lib/tasks/catalog";
import { KeyCtx, TaskCard, type TaskData } from "../tasks/TaskView";
import { Dialog } from "../Dialog";

type Exercise = TaskData & { hidden: boolean; section: string; homeworkOnly?: boolean };
export type Recipient = {
  name: string; sid: string; instanceId: string; snapshot: PrioritySnapshot; assigned: Set<string>;
};

export function minimumLabel(tasks: Exercise[], values: Record<string, Priority>, en: boolean) {
  const count = {essential:0, recommended:0, extra:0, material:0, words:0};
  for (const task of tasks) {
    if (task.type === "wordset" || task.section === "words") count.words++;
    else if (homeworkTaskDone(task, undefined) === null) count.material++;
    else count[values[task.id] ?? "essential"]++;
  }
  return [...priorities.map(p => priorityName(p,en) + " — " + count[p]),
    ...(count.material ? [(en ? "Materials" : "Материалы") + " — " + count.material] : []),
    ...(count.words ? [(en ? "Words" : "Слова") + " — " + count.words] : [])].join(" · ");
}

export function mixedLabel(id: string, recipients: Recipient[], en: boolean) {
  const values = new Set(recipients.map(r => r.snapshot.values[id] ?? "essential"));
  return values.size > 1 ? en ? "Mixed priorities" : "Разные приоритеты" : priorityName([...values][0] ?? "essential",en);
}

function ExercisePreview({ task, index, en }: { task: Exercise; index: number; en: boolean }) {
  const kind = TYPES[task.type];
  const title = task.title.trim() || (en ? "Exercise " : "Упражнение ") + (index + 1);
  return <aside id="hw-priority-preview" className="hw-priority-preview" aria-label={en ? "Exercise preview" : "Предпросмотр упражнения"}>
    <p className="hw-priority-kicker" role="status">{en ? "Preview" : "Предпросмотр"} · {title}</p>
    <p className="small muted m-0 mb-2">{en ? kind.en : kind.ru}. {en ? "This is how the exercise looks in the lesson." : "Так упражнение выглядит в уроке."}</p>
    <KeyCtx.Provider value={true}>
      <TaskCard task={task} index={index} teacherPreview />
    </KeyCtx.Provider>
  </aside>;
}

export function PriorityEditor({tasks, members, initial, selected, en, close, save}: {
  tasks: Exercise[]; members: Recipient[]; initial?: string; selected?: string; en: boolean;
  close: () => void; save: (ids: string[], priority: Priority, sid: string|undefined, all: boolean) => Promise<boolean>;
}) {
  const group = members.length > 1;
  const [recipient, setRecipient] = useState(group ? selected ?? "" : "");
  const [include, setInclude] = useState(false);
  const [checked, setChecked] = useState<string[]>(initial ? [initial] : []);
  const [value, setValue] = useState<Priority>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [focus, setFocus] = useState(() => initial && tasks.some(task => task.id === initial) ? initial : tasks[0]?.id ?? "");
  const audience = recipient ? members.filter(m => m.sid === recipient) : members;
  const whole = group && !recipient;
  const eligible = (task: Exercise) => priorityAllowed(task) && audience.every(m =>
    !m.snapshot.locked.includes(task.id) && (!task.homeworkOnly || m.assigned.has(task.id)));
  const selectedTasks = tasks.filter(task => checked.includes(task.id) && eligible(task));
  const affected = audience.map(m => {
    const changes = selectedTasks.filter(t => !whole || include || !m.snapshot.personal.includes(t.id));
    const values = { ...m.snapshot.values };
    const issued = changes.filter(t => m.assigned.has(t.id) && value && (values[t.id] ?? "essential") !== value);
    if (value) for (const t of changes) values[t.id] = value;
    return { m, changes, issued, values };
  });
  const changingIssued = affected.some(a => a.issued.length);
  const any = affected.some(a => a.changes.length);
  const personal = whole && audience.some(m => selectedTasks.some(t => m.snapshot.personal.includes(t.id)));
  const unavailable = selectedTasks.length !== checked.length;
  const savedPriority = (taskId: string): Priority | "mixed" => {
    const values = new Set(audience.map(m => m.snapshot.values[taskId] ?? "essential"));
    return values.size > 1 ? "mixed" : [...values][0] ?? "essential";
  };
  const pick = (taskId: string, priority: Priority) => {
    setFocus(taskId);
    setFailed(false);
    setInclude(false);
    if (value && value !== priority) {
      setChecked([taskId]);
      setValue(priority);
      return;
    }
    setValue(priority);
    setChecked(list => list.includes(taskId) ? list.filter(id => id !== taskId) : [...list, taskId]);
  };
  const tone = {
    essential: { background: "var(--ok-bg)", color: "var(--ok-text)" },
    recommended: { background: "var(--violet-bg)", color: "var(--violet)" },
    extra: { background: "var(--warn-bg)", color: "var(--warn-text)" },
  } as const;
  const shownAt = tasks.findIndex(task => task.id === focus);
  const shown = tasks[shownAt >= 0 ? shownAt : 0];
  return <Dialog open wide locked={busy} onClose={close} title={en ? "Homework priority" : "Приоритет домашнего задания"}>
    <div className="hw-priority">
    {group && <label className="block">{en ? "Apply to" : "Для кого"}
      <select className="input w-full mt-1" value={recipient} disabled={busy}
        onChange={e => { setRecipient(e.target.value); setInclude(false); }}>
        <option value="">{en ? "Group · keep individual choices" : "Группа · сохранить исключения"}</option>
        {members.map(m => <option key={m.sid} value={m.sid}>{m.name}</option>)}
      </select>
    </label>}
    <div className="hw-priority-split">
      <div className="hw-priority-list">
        {tasks.map((t,i) => {
          const title = t.title || (en ? "Exercise " : "Упражнение ") + (i + 1);
          const allowed = eligible(t);
          const saved = savedPriority(t.id);
          const open = shown?.id === t.id;
          return <div key={t.id} className={`hw-priority-item${open ? " on" : ""}`}>
            <button type="button" className="hw-priority-name" aria-pressed={open} aria-controls="hw-priority-preview"
              onClick={() => setFocus(t.id)}>{title}</button>
            {!allowed && <span className="small muted">{en ? "Priority unavailable" : "Приоритет недоступен"}</span>}
            {allowed && <div className="flex flex-wrap gap-1">
              {priorities.map(p => {
                const picked = checked.includes(t.id) && value === p;
                const current = !checked.includes(t.id) && saved === p;
                return <button key={p} type="button" className="btn sm" disabled={busy}
                  aria-label={`${title} · ${priorityName(p, en)}`} aria-pressed={picked || current}
                  style={{ ...tone[p], outline: picked ? "2px solid currentColor" : undefined, outlineOffset: 1 }}
                  onClick={() => pick(t.id, p)}>{priorityName(p, en)}</button>;
              })}
            </div>}
          </div>;
        })}
      </div>
      {shown && <ExercisePreview task={shown} index={Math.max(0, shownAt)} en={en} />}
    </div>
    {checked.length>100 && <p role="status">{en ? "Select up to 100 exercises." : "Выберите до 100 упражнений."}</p>}
    {unavailable && <p role="status">{en ? "Uncheck unavailable exercises or change the recipient." : "Снимите отметки с недоступных заданий или смените адресата."}</p>}
    {personal && <label className="flex gap-2">
      <input type="checkbox" disabled={busy} checked={include} onChange={e=>setInclude(e.target.checked)} />
      {en ? "Replace individual priorities for everyone" : "Заменить индивидуальные приоритеты у всех"}
    </label>}
    {changingIssued && <p className="alert">{value === "essential" ?
      en ? "These exercises will become required. Submitted answers stay submitted." :
        selectedTasks.length === 1 ? "У ученика появится ещё одно обязательное упражнение. Сданные ответы сохранятся." :
          "Эти упражнения станут обязательными. Сданные ответы сохранятся." :
      en ? "The exercise will stay available for practice." : "Задание останется доступно для практики."}</p>}
    {failed && <p role="alert" className="alert bad">{en ? "Assignment changed or could not be saved. Reopen to check recipients." :
      "Выдача изменилась или сохранить не удалось. Откройте настройки заново и проверьте адресатов."}</p>}
    <button type="button" className="btn primary" disabled={!value || !any || busy || failed || unavailable || checked.length > 100} onClick={async () => {
      if (!value) return;
      setBusy(true);
      try {
        if (await save(checked,value,recipient || undefined,whole && include)) close();
        else setFailed(true);
      } finally { setBusy(false); }
    }}>{en ? "Save priority" : "Сохранить приоритет"}</button>
    <p className="small muted mb-0">{en ? "Prepared tasks still need to be assigned." : "Подготовленные задания нужно выдать отдельно."}</p>
    </div>
  </Dialog>;
}
