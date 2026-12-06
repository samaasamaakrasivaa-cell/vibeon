"use client";

import { useId, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveCheckpointDraft } from "@/lib/checkpoints/actions";
import { checkpointDefinition, checkpointTaskIssue, CheckpointTaskError, importCheckpoint, isCheckpointInstruction, matchesCheckpointTemplate, maxImportBytes, studentCards, validateDefinition, type Answers, type Definition } from "@/lib/checkpoints/definition";
import { CheckpointStep } from "./CheckpointExercise";
import { Icon } from "@/components/Icon";
import { TaskEditor } from "@/components/builder/TaskEditor";
import { Dialog } from "@/components/Dialog";

const initialDefinition: Definition = { version: 1, title: "", level: "", stages: [{ title: "Тест", graded: true, hints: false, tasks: [] }] };
const newTask = { type: "test" as const, title: "", content: "" };
const example = {
  title: "Articles", level: "B1", subtopic: "Geographical names", tasks: [
    { type: "test", title: "Choose an article.", content: "She is ___ teacher.\na*\nan\nthe", topic: "a/an" },
    { type: "gap", title: "Complete the sentence.", content: "We waited [an] hour.", topic: "a/an", nonum: true },
    { type: "pairs", title: "Match the words.", content: "both — and\either — or\nneither — nor", topic: "Quantifiers" },
  ],
};

const importInstructions = [
  "Подготовь один контрольный срез VibeOn в JSON. Добавь title, level и tasks. При необходимости добавь subtopic, например «Артикли в географических названиях».",
  "Порядок заданий в tasks — порядок прохождения. Можно указать part для этапа. Warm-up при импорте становится тренировкой с подсказками. Один блок тоже подходит.",
  "Типы заданий: test — вопрос, затем по одному варианту на строку, правильный со звёздочкой. gap — пропуски [ответ/другой вариант](подсказка). dropdown — [вариант/правильный*/вариант]. errors — [ошибка|исправление]. pairs — одна пара на строку через тире с пробелами. tf — утверждение и T, F или NS через тире. translate и transform — задание → ответ. open, essay — свободный ответ. info, text — текст без поля ответа.",
  "Для каждого задания укажи type, title и content. Тему задания можно задать в topic. Правило для разминки укажи в help.grammar. Ключ к открытому ответу запиши в teacherKey.",
  "Если внутри задания нужно убрать нумерацию строк и вопросов, добавь к заданию \"nonum\": true. Выведи только JSON.",
].join("\n\n");

export type Template = { id: string; title: string; topic: string; definition: Definition };
export function CheckpointBuilder({ studentId, roadmapId, points = [], templates = [], template, recipients }: {
  studentId?: string; roadmapId?: string; points?: { index: number; title: string; label: string }[]; templates?: Template[]; template?: Template;
  recipients?: { id: string; label: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(!studentId);
  const [definition, setDefinition] = useState(template?.definition ?? initialDefinition);
  const [topic, setTopic] = useState(template?.topic ?? "");
  const [stage, setStage] = useState<number>();
  const [error, setError] = useState("");
  const [taskError, setTaskError] = useState<{ definition: Definition; cause: CheckpointTaskError }>();
  const [saved, setSaved] = useState("");
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState<{ stage: number; task: number }>();
  const [editError, setEditError] = useState("");
  const [preview, setPreview] = useState<number>();
  const [previewAnswers, setPreviewAnswers] = useState<Answers>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const automaticTopic = useRef(template?.topic ?? "");
  const [fileName, setFileName] = useState("");
  const [loading, setLoading] = useState(false);
  const [importError, setImportError] = useState("");
  const [showInstructions, setShowInstructions] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [templateQuery, setTemplateQuery] = useState("");
  const [templateId, setTemplateId] = useState("");
  const filtered = templates.filter(item => matchesCheckpointTemplate(item, templateQuery));
  const [assigning, setAssigning] = useState<"student" | "template">();
  const [assignQuery, setAssignQuery] = useState("");
  const [assignChoice, setAssignChoice] = useState("");
  const assignSelectId = useId();
  const matchingRecipients = recipients?.filter(person => person.label.toLocaleLowerCase().includes(assignQuery.trim().toLocaleLowerCase())) ?? [];
  const matchingTemplates = templates.filter(item => matchesCheckpointTemplate(item, assignQuery));
  const chosenTemplate = assigning === "template" ? matchingTemplates.find(item => item.id === assignChoice) : undefined;
  const chosenStudent = assigning === "student" ? matchingRecipients.find(person => person.id === assignChoice) : undefined;
  const operationIds = useRef(new Map<string, string>());
  const draftTask = editing === undefined ? undefined : definition.stages[editing.stage]?.tasks[editing.task] ?? newTask;
  const editStage = (index: number, update: Partial<Definition["stages"][number]>) => setDefinition(current => ({
    ...current, stages: current.stages.map((s, i) => i === index ? { ...s, ...update } : s),
  }));
  function openEditor(stage: number, task: number) {
    setEditError("");
    setEditing({ stage, task });
  }
  function moveStage(index: number, offset: number) {
    setDefinition(current => {
      const stages = [...current.stages];
      const next = index + offset;
      if (next < 0 || next >= stages.length) return current;
      [stages[index], stages[next]] = [stages[next], stages[index]];
      return { ...current, stages };
    });
  }
  function openAssignment(mode: "student" | "template") {
    setAssigning(mode);
    setAssignQuery("");
    setAssignChoice("");
    setError("");
    setTaskError(undefined);
    setSaved("");
  }
  function save(recipientId?: string, fromTemplate?: Template) {
    if (pending || loading) return;
    setError(""); setTaskError(undefined); setSaved("");
    let clean: Definition;
    try { clean = validateDefinition(fromTemplate?.definition ?? definition); }
    catch (error) {
      if (error instanceof CheckpointTaskError && !fromTemplate) {
        setAssigning(undefined);
        setTaskError({ definition, cause: error });
      }
      else setError((error as Error).message);
      return;
    }
    const operation = recipientId ? `student:${recipientId}:${fromTemplate?.id ?? "draft"}` : "template";
    const id = operationIds.current.get(operation) ?? crypto.randomUUID();
    operationIds.current.set(operation, id);
    const withRoute = !fromTemplate && recipientId === studentId;
    start(async () => {
      try {
        const result = await saveCheckpointDraft(clean, fromTemplate?.topic ?? topic, id, recipientId, withRoute ? stage : undefined, withRoute ? roadmapId : undefined);
        if (result.error) return setError(result.error);
        const recipient = recipients?.find(person => person.id === recipientId);
        setSaved(recipient ? `Срез назначен → ${recipient.label}.` : recipientId ? "Срез назначен." : "Шаблон сохранён в «Тестах».");
        operationIds.current.delete(operation);
        if (recipientId) {
          setAssigning(undefined);
          if (studentId && !fromTemplate) setOpen(false);
        }
        router.refresh();
      } catch { setError("Не удалось сохранить. Попробуйте ещё раз."); }
    });
  }
  async function load(file?: File) {
    if (!file) return;
    setLoading(true);
    setImportError("");
    try {
      if (file.size > maxImportBytes) throw new Error("Файл слишком большой.");
      const imported = importCheckpoint(await file.text());
      setDefinition({ ...imported, subtopic: imported.subtopic ?? definition.subtopic });
      const previousTopic = automaticTopic.current;
      automaticTopic.current = imported.title;
      setTopic(current => !current || current === previousTopic ? imported.title : current);
      setError(""); setPreview(undefined); setFileName(file.name); setTemplateId("");
    } catch (error) { setImportError((error as Error).message); }
    finally { setLoading(false); }
  }
  const cards = useMemo(() => studentCards(definition), [definition]);
  return <div className="flex flex-col gap-3">
    {studentId && <div className="flex flex-wrap gap-2">
      <button className="btn primary" disabled={pending} onClick={() => { setOpen(value => !value); setSaved(""); }}>{open ? "Свернуть конструктор" : "Назначить контрольный срез"}</button>
      {templates.length > 0 && <button type="button" className="btn secondary" disabled={pending || loading}
        onClick={() => openAssignment("template")}>Назначить из готовых</button>}
    </div>}
    {saved && <p className="alert ok m-0" role="status">{saved}</p>}
    {open && <div className="card flex flex-col gap-4">
      {recipients && <button type="button" className="btn primary self-start" disabled={pending || loading || !cards.length}
        onClick={() => openAssignment("student")}>Назначить тест</button>}
      <div className="field"><label htmlFor="cp-topic">Тема среза</label><input id="cp-topic" className="input" value={topic} maxLength={200} onChange={event => { automaticTopic.current = ""; setTopic(event.target.value); }} /></div>
      {points.length > 0 && <div className="field"><label htmlFor="cp-point">Точка маршрута</label>
        <select id="cp-point" className="select" defaultValue="" onChange={event => {
          const point = points.find((point, index) => String(index) === event.target.value);
          setStage(point?.index);
          if (point) { automaticTopic.current = ""; setTopic(point.title); }
        }}>
          <option value="">Своя тема</option>{points.map((point, index) => <option key={index} value={index}>{point.label}</option>)}
        </select>
      </div>}
      <section className="flex flex-col gap-3" aria-labelledby="cp-upload-title">
        <h3 id="cp-upload-title" className="m-0">Загрузить задание</h3>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="aiattach jsonattach grow" disabled={loading || pending} onClick={() => fileInput.current?.click()}>
            <Icon name="clip" />
            <span><b>{loading ? "Загрузка…" : fileName ? "Заменить JSON" : "Загрузить JSON"}</b>
              <small>{fileName || "Выберите подготовленный файл .json с заданиями среза"}</small></span>
          </button>
          <button type="button" className="btn secondary sm" onClick={() => { setCopyStatus(""); setShowInstructions(true); }}>
            <Icon name="info" size="sm" />Инструкция
          </button>
        </div>
        <input ref={fileInput} hidden type="file" accept=".json,application/json" onChange={event => {
          void load(event.target.files?.[0]); event.target.value = "";
        }} />
        {fileName && <span className="small text-ok" role="status">Задания загружены</span>}
        {importError && <p className="alert m-0" role="alert">{importError}</p>}
      </section>
      {templates.length > 0 && <div className="grid gap-3 sm:grid-cols-2">
        <label className="field">Найти шаблон
          <span className="searchbox"><Icon name="search" size="sm" />
            <input type="search" value={templateQuery} placeholder="Название, уровень, тема или подтема"
              onChange={event => setTemplateQuery(event.target.value)} />
          </span>
        </label>
        <label className="field">Взять шаблон
          <select className="select" value={filtered.some(item => item.id === templateId) ? templateId : ""} disabled={loading || !filtered.length}
            onChange={event => {
              const selected = templates.find(item => item.id === event.target.value);
              setTemplateId(event.target.value);
              if (selected) {
                automaticTopic.current = selected.topic;
                setDefinition(selected.definition); setTopic(selected.topic); setPreview(undefined); setFileName(""); setImportError("");
              }
            }}>
            <option value="">{filtered.length ? "Выберите шаблон" : "Шаблоны не найдены"}</option>
            {filtered.map(item => <option key={item.id} value={item.id}>{[item.title, item.definition.level, item.definition.subtopic].filter(Boolean).join(" · ")}</option>)}
          </select>
        </label>
      </div>}
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
        <label className="field">Название<input className="input" maxLength={160} value={definition.title} onChange={event => setDefinition(current => ({ ...current, title: event.target.value }))} /></label>
        <label className="field">Уровень<input className="input" placeholder="B1" maxLength={20} value={definition.level} onChange={event => setDefinition(current => ({ ...current, level: event.target.value }))} /></label>
        <label className="field sm:col-span-2">Подтема <span className="small muted">Необязательно</span>
          <input className="input" maxLength={160} placeholder="Например, артикли с географическими названиями" value={definition.subtopic ?? ""}
            onChange={event => setDefinition(current => ({ ...current, subtopic: event.target.value }))} />
        </label>
      </div>
      {definition.stages.map((s, index) => {
        const exercises = s.tasks.filter(task => !isCheckpointInstruction(task.type)).length;
        let number = 0;
        return <details key={index} className="tile">
          <summary>{s.title || "Этап"} · Упражнений — {exercises}{exercises > 0 ? s.graded ? " · зачёт" : " · тренировка" : ""}</summary>
          <div className="flex flex-col gap-3 mt-3">
            <label className="field">Название этапа<input className="input" maxLength={80} value={s.title} onChange={event => editStage(index, { title: event.target.value })} /></label>
            <div className="flex flex-wrap gap-3">
              <label><input type="checkbox" checked={s.graded} onChange={event => editStage(index, { graded: event.target.checked, hints: false })} /> В зачёт</label>
              <label><input type="checkbox" disabled={s.graded} checked={s.hints} onChange={event => editStage(index, { hints: event.target.checked })} /> Показать правила</label>
            </div>
            {s.tasks.map((t, task) => <div className="flex flex-wrap items-center gap-2" key={task}>
              <span className="grow">{isCheckpointInstruction(t.type) ? "Инструкция · " : `${++number}. `}{t.title || t.content.slice(0, 60)}</span>
              <button type="button" className="btn secondary sm" onClick={() => openEditor(index, task)}>Править</button>
              <button type="button" className="btn plain sm" onClick={() => editStage(index, { tasks: s.tasks.filter((_, i) => i !== task) })}>Удалить</button>
            </div>)}
            <div className="flex flex-wrap gap-2">
              <button className="btn secondary sm" onClick={() => openEditor(index, s.tasks.length)}>Добавить задание</button>
              {definition.stages.length > 1 && <>
                <button className="btn plain sm" disabled={index === 0} onClick={() => moveStage(index, -1)}>Поднять этап</button>
                <button className="btn plain sm" disabled={index === definition.stages.length - 1} onClick={() => moveStage(index, 1)}>Опустить этап</button>
              </>}
              {definition.stages.length > 1 && <button className="btn plain sm" onClick={() => setDefinition(current => ({ ...current, stages: current.stages.filter((_, i) => i !== index) }))}>Удалить этап</button>}
            </div>
          </div>
        </details>;
      })}
      <div className="flex flex-wrap gap-2">
        <button className="btn secondary" onClick={() => setDefinition(current => ({ ...current, stages: [...current.stages, { title: `Этап ${current.stages.length + 1}`, tasks: [], graded: true, hints: false }] }))}>Добавить этап</button>
        <button className="btn secondary" disabled={!cards.length || loading} onClick={() => { setPreviewAnswers({}); setPreview(0); }}>Предпросмотр</button>
        <button className="btn secondary" disabled={pending || loading} onClick={() => save()}>Сохранить в тестах</button>
        {studentId && <button className="btn primary" disabled={pending || loading} onClick={() => save(studentId)}>Отправить</button>}
      </div>
      {error && !assigning && <p className="alert m-0" role="alert">{error}</p>}
      {taskError?.definition === definition && <div className="alert m-0 flex flex-wrap items-center gap-2" role="alert">
        <p className="grow m-0">{taskError.cause.message}</p>
        <button type="button" className="btn secondary sm"
          onClick={() => openEditor(taskError.cause.stageIndex, taskError.cause.taskIndex)}>Открыть задание</button>
      </div>}
    </div>}
    <Dialog open={!!assigning} title={assigning === "student" ? "Назначить тест" : "Назначить из готовых"} locked={pending}
      onClose={() => { setAssigning(undefined); setError(""); }}>
      <form className="flex flex-col gap-3" onSubmit={event => {
        event.preventDefault();
        if (chosenStudent) save(chosenStudent.id);
        else if (studentId && chosenTemplate) save(studentId, chosenTemplate);
      }}>
        {assigning === "student" && <p className="m-0 [overflow-wrap:anywhere]">{definition.title}</p>}
        {assigning === "student" && !recipients?.length ? <p className="muted m-0">Нет активных учеников.</p> : <>
          <label className="field">{assigning === "student" ? "Поиск ученика" : "Поиск среза"}
            <input className="input" type="search" value={assignQuery} disabled={pending}
              onChange={event => { setAssignQuery(event.target.value); setAssignChoice(""); setError(""); }} />
          </label>
          <div className="field">
            <label htmlFor={assignSelectId}>{assigning === "student" ? "Ученик" : "Сохранённый срез"}</label>
            <select id={assignSelectId} className="select" value={assignChoice} disabled={pending} required
              onChange={event => { setAssignChoice(event.target.value); setError(""); }}>
              <option value="">{assigning === "student" ? "Выберите ученика" : "Выберите срез"}</option>
              {assigning === "student"
                ? matchingRecipients.map(person => <option value={person.id} key={person.id}>{person.label}</option>)
                : matchingTemplates.map(item => <option value={item.id} key={item.id}>{[item.title, item.definition.level].filter(Boolean).join(" · ")}</option>)}
            </select>
          </div>
          {assigning === "student" && !matchingRecipients.length && <p className="muted small m-0">Ученики не найдены.</p>}
          {assigning === "template" && !matchingTemplates.length && <p className="muted small m-0">Срезы не найдены.</p>}
          {chosenTemplate?.definition.subtopic && <p className="muted small m-0 [overflow-wrap:anywhere]">{chosenTemplate.definition.subtopic}</p>}
        </>}
        {error && <p className="alert m-0" role="alert">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn secondary" disabled={pending} onClick={() => { setAssigning(undefined); setError(""); }}>Отмена</button>
          <button type="submit" className="btn primary" disabled={pending || !(chosenStudent || chosenTemplate)}>
            {pending ? "Назначаем…" : "Назначить"}
          </button>
        </div>
      </form>
    </Dialog>
    <Dialog open={showInstructions} title="Инструкция для JSON" onClose={() => setShowInstructions(false)} wide>
      <div className="flex flex-col gap-3">
        {importInstructions.split("\n\n").map(line => <p key={line} className="m-0">{line}</p>)}
        <pre className="small tile m-0 overflow-auto">{JSON.stringify(example, null, 2)}</pre>
        <button type="button" className="btn secondary self-start" onClick={async () => {
          try {
            await navigator.clipboard.writeText(`${importInstructions}\n\nПример:\n${JSON.stringify(example, null, 2)}`);
            setCopyStatus("Инструкция скопирована.");
          } catch { setCopyStatus("Буфер обмена недоступен. Выделите текст инструкции, чтобы скопировать его."); }
        }}><Icon name="copy" size="sm" />Скопировать инструкцию</button>
        {copyStatus && <span className="small muted" role="status">{copyStatus}</span>}
      </div>
    </Dialog>
    {preview !== undefined && cards[preview] && !editing && <Dialog open title="Предпросмотр для ученика" onClose={() => setPreview(undefined)} wide>
      <div className="checkpoint-preview mx-auto max-w-3xl flex flex-col gap-3">
        <CheckpointStep card={cards[preview]} last={preview === cards.length - 1} answers={previewAnswers}
          onChange={(id, value) => setPreviewAnswers(current => ({ ...current, [id]: value }))} />
        <div className="flex flex-wrap gap-2">
          {preview > 0 && <button className="btn secondary" onClick={() => setPreview(preview - 1)}>Назад</button>}
          <button type="button" className="btn secondary" onClick={() => openEditor(cards[preview].stageIndex, cards[preview].taskIndex)}>
            <Icon name="pencil" size="sm" />Редактировать
          </button>
          {preview < cards.length - 1 && <button className="btn primary" onClick={() => setPreview(preview + 1)}>Далее</button>}
        </div>
      </div>
    </Dialog>}
    {editing && draftTask && <TaskEditor lessonId="" previewHelpBelow initial={{ id: "checkpoint", type: draftTask.type, title: draftTask.title,
      content: draftTask.content, options: { help: { grammar: "grammar" in draftTask ? draftTask.grammar : undefined },
        nonum: "nonum" in draftTask ? draftTask.nonum : undefined,
        teacherKey: "key" in draftTask ? draftTask.key : undefined, tags: "topic" in draftTask && draftTask.topic ? { topicName: draftTask.topic } : undefined } }}
      pending={false} error={editError || null} onClose={() => setEditing(undefined)} onSave={task => {
        const parsed = checkpointDefinition.shape.stages.element.shape.tasks.element.safeParse({
          type: task.type, title: task.title, content: task.content, grammar: task.options.help?.grammar,
          key: task.options.teacherKey, topic: task.options.tags?.topicName, nonum: task.options.nonum,
        });
        if (!parsed.success) { setEditError("Проверьте тип задания, формулировку и длину полей."); return; }
        const issue = checkpointTaskIssue(parsed.data);
        if (issue) { setEditError(issue); return; }
        const tasks = [...definition.stages[editing.stage].tasks];
        const previous = tasks[editing.task];
        if (previous && (previous.type !== parsed.data.type || previous.content !== parsed.data.content)) {
          const prefix = `${editing.stage}:${editing.task}:`;
          setPreviewAnswers(current => Object.fromEntries(Object.entries(current).filter(([id]) => !id.startsWith(prefix))));
        }
        tasks[editing.task] = parsed.data;
        editStage(editing.stage, { tasks }); setEditing(undefined);
      }} />}
  </div>;
}
