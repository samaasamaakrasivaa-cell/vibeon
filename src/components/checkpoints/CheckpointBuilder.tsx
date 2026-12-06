"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveCheckpointDraft } from "@/lib/checkpoints/actions";
import { checkpointDefinition, importCheckpoint, maxImportBytes, studentCards, validateDefinition, type Definition } from "@/lib/checkpoints/definition";
import { CheckpointCardFields } from "./CheckpointRunner";
import { TaskEditor } from "@/components/builder/TaskEditor";
import { Dialog } from "@/components/Dialog";

const initialDefinition: Definition = { version: 1, title: "", level: "", stages: [{ title: "Тест", graded: true, hints: false, tasks: [] }] };
const newTask = { type: "test" as const, title: "", content: "" };
const example = {
  title: "Articles", level: "B1", tasks: [
    { type: "test", title: "Choose an article.", content: "She is ___ teacher.\na*\nan\nthe", topic: "a/an" },
    { type: "gap", title: "Complete the sentence.", content: "We waited [an] hour.", topic: "a/an" },
    { type: "pairs", title: "Match the words.", content: "both — and\neither — or\nneither — nor", topic: "Quantifiers" },
  ],
};

export type Template = { id: string; title: string; topic: string; definition: Definition };
export function CheckpointBuilder({ studentId, roadmapId, points = [], templates = [], template }: {
  studentId?: string; roadmapId?: string; points?: { index: number; title: string; label: string }[]; templates?: Template[]; template?: Template;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(!studentId);
  const [definition, setDefinition] = useState(template?.definition ?? initialDefinition);
  const [topic, setTopic] = useState(template?.topic ?? "");
  const [stage, setStage] = useState<number>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState<{ stage: number; task: number }>();
  const [preview, setPreview] = useState<number>();
  const [previewAnswers, setPreviewAnswers] = useState<import("@/lib/checkpoints/definition").Answers>({});
  const [tokens, setTokens] = useState<{ send?: string; template?: string }>({});
  const draftTask = editing === undefined ? undefined : definition.stages[editing.stage]?.tasks[editing.task] ?? newTask;
  const editStage = (index: number, update: Partial<Definition["stages"][number]>) => setDefinition(current => ({
    ...current, stages: current.stages.map((s, i) => i === index ? { ...s, ...update } : s),
  }));
  function moveStage(index: number, offset: number) {
    setDefinition(current => {
      const stages = [...current.stages];
      const next = index + offset;
      if (next < 0 || next >= stages.length) return current;
      [stages[index], stages[next]] = [stages[next], stages[index]];
      return { ...current, stages };
    });
  }
  function save(send: boolean) {
    setError(""); setSaved("");
    let clean: Definition;
    try { clean = validateDefinition(definition); }
    catch (error) { setError((error as Error).message); return; }
    const kind = send ? "send" : "template";
    const id = tokens[kind] ?? crypto.randomUUID();
    setTokens(current => ({ ...current, [kind]: id }));
    start(async () => {
      try {
        const result = await saveCheckpointDraft(clean, topic, id, send ? studentId : undefined, send ? stage : undefined, send ? roadmapId : undefined);
        if (result.error) return setError(result.error);
        setSaved(send ? "Срез назначен." : "Шаблон сохранён в «Тестах».");
        setTokens(current => ({ ...current, [kind]: undefined }));
        if (send) setOpen(false);
        router.refresh();
      } catch { setError("Не удалось сохранить. Попробуйте ещё раз."); }
    });
  }
  async function load(file?: File) {
    if (!file) return;
    try {
      if (file.size > maxImportBytes) throw new Error("Файл слишком большой.");
      const imported = importCheckpoint(await file.text());
      setDefinition(imported); setTopic(current => current || imported.title); setError(""); setPreview(undefined);
    } catch (error) { setError((error as Error).message); }
  }
  const cards = studentCards(definition);
  return <div className="flex flex-col gap-3">
    {studentId && <button className="btn primary self-start" onClick={() => { setOpen(value => !value); setSaved(""); }}>{open ? "Свернуть конструктор" : "Назначить контрольный срез"}</button>}
    {saved && <p className="alert ok m-0" role="status">{saved}</p>}
    {open && <div className="card flex flex-col gap-4">
      <div className="field"><label htmlFor="cp-topic">Тема среза</label><input id="cp-topic" className="input" value={topic} maxLength={200} onChange={event => setTopic(event.target.value)} /></div>
      {points.length > 0 && <div className="field"><label htmlFor="cp-point">Точка маршрута</label>
        <select id="cp-point" className="select" defaultValue="" onChange={event => {
          const point = points.find((point, index) => String(index) === event.target.value);
          setStage(point?.index);
          if (point) setTopic(point.title);
        }}>
          <option value="">Своя тема</option>{points.map((point, index) => <option key={index} value={index}>{point.label}</option>)}
        </select>
      </div>}
      {templates.length > 0 && <label className="field">Взять шаблон
        <select className="select" defaultValue="" onChange={event => {
          const template = templates.find(x => x.id === event.target.value);
          if (template) { setDefinition(template.definition); setTopic(template.topic); setPreview(undefined); }
        }}>
          <option value="">Выберите шаблон</option>{templates.map(x => <option key={x.id} value={x.id}>{x.title} · {x.topic}</option>)}
        </select>
      </label>}
      <label className="field">Загрузить JSON<input type="file" accept=".json,application/json" onChange={event => { void load(event.target.files?.[0]); event.target.value = ""; }} /></label>
      <details>
        <summary>Инструкция для ИИ</summary>
        <p>Сформируй один JSON с полями title, level и tasks. Порядок массива — порядок прохождения. Можно задать part у заданий одного этапа. Используй разные type по формату ответа. Для подсказки укажи help.grammar, для открытого ответа — teacherKey с несколькими допустимыми формулировками. Для пропуска перечисли корректные варианты через косую черту внутри квадратных скобок. В тесте со звёздочкой помечается правильный вариант. Проверь однозначность ключей. Печатай только JSON.</p>
        <pre className="small overflow-auto">{JSON.stringify(example, null, 2)}</pre>
      </details>
      <div className="flex flex-wrap gap-3">
        <label className="field grow">Название<input className="input" maxLength={160} value={definition.title} onChange={event => setDefinition(current => ({ ...current, title: event.target.value }))} /></label>
        <label className="field">Уровень<input className="input" maxLength={20} value={definition.level} onChange={event => setDefinition(current => ({ ...current, level: event.target.value }))} /></label>
      </div>
      {definition.stages.map((s, index) => <details key={index} className="tile">
        <summary>{s.title || "Этап"} · {s.tasks.length} карточек · {s.graded ? "зачёт" : "тренировка"}</summary>
        <div className="flex flex-col gap-3 mt-3">
          <label className="field">Название этапа<input className="input" maxLength={80} value={s.title} onChange={event => editStage(index, { title: event.target.value })} /></label>
          <div className="flex flex-wrap gap-3">
            <label><input type="checkbox" checked={s.graded} onChange={event => editStage(index, { graded: event.target.checked, hints: false })} /> В зачёт</label>
            <label><input type="checkbox" disabled={s.graded} checked={s.hints} onChange={event => editStage(index, { hints: event.target.checked })} /> Показать правила</label>
          </div>
          {s.tasks.map((t, task) => <div className="flex flex-wrap items-center gap-2" key={task}>
            <span className="grow">{task + 1}. {t.title || t.content.slice(0, 60)}</span>
            <button type="button" className="btn secondary sm" onClick={() => setEditing({ stage: index, task })}>Править</button>
            <button type="button" className="btn plain sm" onClick={() => editStage(index, { tasks: s.tasks.filter((_, i) => i !== task) })}>Удалить</button>
          </div>)}
          <div className="flex flex-wrap gap-2">
            <button className="btn secondary sm" onClick={() => setEditing({ stage: index, task: s.tasks.length })}>Добавить задание</button>
            {definition.stages.length > 1 && <>
              <button className="btn plain sm" disabled={index === 0} onClick={() => moveStage(index, -1)}>Поднять этап</button>
              <button className="btn plain sm" disabled={index === definition.stages.length - 1} onClick={() => moveStage(index, 1)}>Опустить этап</button>
            </>}
            {definition.stages.length > 1 && <button className="btn plain sm" onClick={() => setDefinition(current => ({ ...current, stages: current.stages.filter((_, i) => i !== index) }))}>Удалить этап</button>}
          </div>
        </div>
      </details>)}
      <div className="flex flex-wrap gap-2">
        <button className="btn secondary" onClick={() => setDefinition(current => ({ ...current, stages: [...current.stages, { title: `Этап ${current.stages.length + 1}`, tasks: [], graded: true, hints: false }] }))}>Добавить этап</button>
        <button className="btn secondary" disabled={!cards.length} onClick={() => { setPreviewAnswers({}); setPreview(0); }}>Предпросмотр</button>
        <button className="btn secondary" disabled={pending} onClick={() => save(false)}>Сохранить в тестах</button>
        {studentId && <button className="btn primary" disabled={pending} onClick={() => save(true)}>Отправить</button>}
      </div>
      {error && <p className="alert m-0" role="alert">{error}</p>}
    </div>}
    <Dialog open={preview !== undefined && !!cards[preview]} title="Предпросмотр" onClose={() => setPreview(undefined)}>
      {preview !== undefined && cards[preview] && <>
        <p>{cards[preview].stage} · {preview + 1} / {cards.length}</p>
        <CheckpointCardFields card={cards[preview]} answers={previewAnswers} onChange={(id, value) => setPreviewAnswers(current => ({ ...current, [id]: value }))} />
        <div className="actions">
          <button className="btn secondary" disabled={preview === 0} onClick={() => setPreview(preview - 1)}>Назад</button>
          <button className="btn secondary" disabled={preview === cards.length - 1} onClick={() => setPreview(preview + 1)}>Далее</button>
        </div>
      </>}
    </Dialog>
    {editing && draftTask && <TaskEditor lessonId="" initial={{ id: "checkpoint", type: draftTask.type, title: draftTask.title,
      content: draftTask.content, options: { help: { grammar: "grammar" in draftTask ? draftTask.grammar : undefined },
        teacherKey: "key" in draftTask ? draftTask.key : undefined, tags: "topic" in draftTask && draftTask.topic ? { topicName: draftTask.topic } : undefined } }}
      pending={false} error={null} onClose={() => setEditing(undefined)} onSave={task => {
        const parsed = checkpointDefinition.shape.stages.element.shape.tasks.element.safeParse({
          type: task.type, title: task.title, content: task.content, grammar: task.options.help?.grammar,
          key: task.options.teacherKey, topic: task.options.tags?.topicName,
        });
        if (!parsed.success) { setEditing(undefined); setError("Этот формат пока не поддерживается в срезах."); return; }
        const tasks = [...definition.stages[editing.stage].tasks];
        tasks[editing.task] = parsed.data;
        editStage(editing.stage, { tasks }); setEditing(undefined);
      }} />}
  </div>;
}
