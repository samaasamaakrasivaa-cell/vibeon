"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { CheckpointAssignmentSettings } from "@/lib/checkpoints/settings";
import { saveCheckpointDraft } from "@/lib/checkpoints/actions";
import { checkpointCards, checkpointDefinition, checkpointTaskIssue, CheckpointTaskError, importCheckpoint, isCheckpointInstruction, itemsForTask, matchesCheckpointTemplate, maxImportBytes, studentCards, validateDefinition, type Answers, type Definition } from "@/lib/checkpoints/definition";
import { isMultipleChoice, multipleChoiceInstruction } from "@/lib/checkpoints/multiple-choice";
import { isCheckpointMaterial } from "@/lib/checkpoints/extra";
import { CheckpointStep } from "./CheckpointExercise";
import { Icon } from "@/components/Icon";
import type { TaskData } from "@/components/tasks/TaskView";
import { TaskEditor } from "@/components/builder/TaskEditor";
import { Dialog } from "@/components/Dialog";
import { useT } from "@/lib/i18n/client";
import { CheckpointAssignmentDialog } from "./CheckpointAssignmentDialog";

const initialDefinition: Definition = { version: 1, title: "", level: "", stages: [{ title: "Тест", graded: true, hints: false, tasks: [] }] };
const newTask = { type: "test" as const, title: "", content: "" };
type CheckpointTask = Definition["stages"][number]["tasks"][number];
const checkpointTaskSchema = checkpointDefinition.shape.stages.element.shape.tasks.element;
const draftType = ({ type, content, options }: TaskData) =>
  type === "test" && (options.multi || isMultipleChoice(content)) ? "test-multi"
    : type === "gap" && options.mode === "drag" ? "drag" : type;

function explanationQuestions(task: CheckpointTask) {
  const counts = new Map<string, number>();
  return itemsForTask(task).map((item, index) => ({ ...item, index: item.sourceIndex ?? index }))
    .sort((a, b) => a.index - b.index).map(item => {
      const text = task.type === "crossword" ? item.question.replace(/^\d+\. /, "")
        : task.type === "test-multi" ? "" : item.question;
      const signature = JSON.stringify([task.type, text, task.type === "columns" ? undefined : item.options, item.accepted]);
      const occurrence = counts.get(signature) ?? 0;
      counts.set(signature, occurrence + 1);
      return { ...item, key: `${signature}:${occurrence}` };
    });
}

const example = {
  title: "Articles", level: "B1", subtopic: "Geographical names", tasks: [
    { type: "test", title: "Choose an article.", content: "She is ___ teacher.\na*\nan\nthe", topic: "a/an", explanation: "Перед teacher ставим a. Слово начинается с согласного звука." },
    { type: "test", multi: true, title: multipleChoiceInstruction, topic: "Articles",
      content: "He bought a ticket.*\nShe is a engineer.\nWe waited an hour.*\nThey went to an university.\n\nI need an umbrella.*\nI have a advice.\nGive me an information.\nWe saw a elephant.",
      explanations: ["Перед ticket ставим a, а перед hour — an, потому что h в hour не произносится.", "Umbrella начинается с гласного звука, поэтому нужен an."] },
    { type: "gap", title: "Complete the sentence.", content: "We waited [an] hour.", topic: "a/an", nonum: true },
    { type: "sentence", title: "Put the words in order.", content: "We waited for an hour.\nHe arrived on time." },
    { type: "pairs", title: "Match the words.", content: "both — and\either — or\nneither — nor", topic: "Quantifiers" },
  ],
};

const instructions = [
  "Подготовь один контрольный срез VibeOn в JSON. Добавь title, level и tasks. При необходимости добавь subtopic, например «Артикли в географических названиях».",
  `Для множественного выбора укажите type: test, multi: true и общую инструкцию в title. Например, ${multipleChoiceInstruction} В content разместите по четыре варианта на отдельных строках, разделяйте наборы пустой строкой и отмечайте каждый правильный вариант звёздочкой в конце строки.`,
  "Для задания с одним ответом добавьте explanation. Для нескольких вопросов или наборов заполните explanations — по одному конкретному пояснению на каждый ответ в исходном порядке. В 1–2 коротких предложениях объясните, почему ключ подходит в данном контексте и чем отличается ближайший неверный вариант. Например: «Это первая рекомендация, поэтому подходит To begin with. To sum up подводит итог, когда рекомендации уже прозвучали». Не копируйте общее правило и список всех выражений. Общую подсказку для разминки поместите в help.grammar. Для test и test с multi используйте порядок вопросов или наборов, для пропусков — порядок чтения, для колонок и кроссворда — порядок слов в content. Ставьте null, если отдельное пояснение не нужно.",
  "Порядок заданий в tasks — порядок прохождения. Можно указать part для этапа. Warm-up при импорте становится тренировкой с подсказками. Один блок тоже подходит.",
  "Типы заданий: test — вопрос, затем по одному варианту на строку, правильный со звёздочкой. gap — пропуски [ответ/другой вариант](подсказка). dropdown — [вариант/правильный*/вариант]. errors — [ошибка|исправление]. pairs — одна пара на строку через тире с пробелами. sentence — одно предложение в правильном порядке на строку. Соедини слова подчёркиванием, чтобы они отображались одной плиткой. tf — утверждение и T, F или NS через тире. translate и transform — задание → ответ. open, essay — письменный ответ. record — запись одного голосового ответа на задание из content. info, text — текст без поля ответа.",
  "Для каждого задания укажи type, title и content. Тему задания можно задать в topic. Правило для разминки укажи в help.grammar. Ключ к открытому ответу запиши в teacherKey.",
  "Дополнительные задания: drag — пропуски [слово], слова попадают в банк. columns — «Колонка: слово, слово» на каждой строке. textorder — строки в правильном порядке, fixed — номера закреплённых строк с единицы. mark — правильные слова или фразы в [скобках]. Без скобок выделение свободное. dictation — одно предложение на строку. Можно добавить массив audio со ссылкой на запись для каждой строки. crossword — «английское слово — подсказка», по одному на строку.",
  "Материалы без баллов: image, video, audio и link принимают HTTPS-ссылку в src, url или content. Для нескольких изображений укажи images. Для wordset напиши «слово — перевод — пример» на каждой строке, для vocab — слова или фразы.",
  "Если внутри задания нужно убрать нумерацию строк и вопросов, добавь к заданию \"nonum\": true. Выведи только JSON.",
  "Включи в видимое условие каждого развёрнутого ответа нижнюю и верхнюю границы. Для Writing укажи символы с пробелами и время в минутах. Для Speaking укажи длительность записи и отдельно время на подготовку, если оно предусмотрено. Подбирай границы по уровню, жанру и числу пунктов, учитывай заданные учителем рамки. Проверь выполнимость. Для практики максимум 20, баллы в JSON не указывай.",
  "Для test с multi укажи choiceMode. По умолчанию one — достаточно одного верного варианта. partial — выбрать все верные с частичным зачётом, exact — только точный набор. Согласуй инструкцию с режимом.",
].join("\n\n");

export type Template = { id: string; title: string; topic: string; definition: Definition };
export function CheckpointBuilder({ master, studentId, roadmapId, points = [], templates = [], template, recipients }: {
  master?: boolean;
  studentId?: string; roadmapId?: string; points?: { index: number; title: string; label: string }[]; templates?: Template[]; template?: Template;
  recipients?: { id: string; label: string }[];
}) {
  const router = useRouter();
  const { t } = useT();
  const [open, setOpen] = useState(!studentId);
  const [chooseSource, setChooseSource] = useState(false);
  const [definition, setDefinition] = useState(template?.definition ?? initialDefinition);
  const [topic, setTopic] = useState(template?.topic ?? "");
  const [stage, setStage] = useState<number>();
  const [error, setError] = useState("");
  const [taskError, setTaskError] = useState<{ definition: Definition; cause: CheckpointTaskError }>();
  const [saved, setSaved] = useState("");
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState<{ stage: number; task: number; insert: boolean }>();
  const [editError, setEditError] = useState("");
  const [preview, setPreview] = useState<number>();
  const [previewAnswers, setPreviewAnswers] = useState<Answers>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const automaticTopic = useRef(template?.topic ?? "");
  const [fileName, setFileName] = useState("");
  const [loading, setLoading] = useState(false);
  const [explanation, setExplanation] = useState("");
  const [questionExplanations, setQuestionExplanations] = useState<Record<string, string>>({});
  const [importError, setImportError] = useState("");
  const importInstructions = master ? instructions : instructions.split("\n\n").filter(line=>!line.includes("choiceMode")).join("\n\n");
  const [showInstructions, setShowInstructions] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const [templateQuery, setTemplateQuery] = useState("");
  const [templateId, setTemplateId] = useState("");
  const templatesById = useMemo(() => new Map(templates.map(item => [item.id, item])), [templates]);
  const filtered = templates.filter(item => matchesCheckpointTemplate(item, templateQuery));
  const [assigning, setAssigning] = useState<"student" | "template">();
  const operationIds = useRef(new Map<string, string>());
  const draftTask = editing && (editing.insert ? newTask : definition.stages[editing.stage]?.tasks[editing.task]);
  const editStage = (index: number, update: Partial<Definition["stages"][number]>) => setDefinition(current => ({
    ...current, stages: current.stages.map((s, i) => i === index ? { ...s, ...update } : s),
  }));
  function openEditor(stage: number, task: number, insert = false) {
    setEditError("");
    const current = insert ? undefined : definition.stages[stage]?.tasks[task];
    setExplanation(current?.explanation ?? "");
    setQuestionExplanations(current?.explanations ? Object.fromEntries(explanationQuestions(current)
      .map(({ key, index }) => [key, current.explanations?.[index] ?? ""])) : {});
    setEditing({ stage, task, insert });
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
    setError("");
    setTaskError(undefined);
    setSaved("");
  }
  function save(recipientId?: string, fromTemplate?: Template, settings?: CheckpointAssignmentSettings) {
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
        const result = await saveCheckpointDraft(clean, fromTemplate?.topic ?? topic, id, recipientId, withRoute ? stage : undefined, withRoute ? roadmapId : undefined, settings);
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
      setShowInstructions(false);
      setDefinition({ ...imported, subtopic: imported.subtopic ?? definition.subtopic });
      const previousTopic = automaticTopic.current;
      automaticTopic.current = imported.title;
      setTopic(current => !current || current === previousTopic ? imported.title : current);
      setError(""); setPreview(undefined); setFileName(file.name); setTemplateId("");
    } catch (error) { setImportError((error as Error).message); }
    finally { setLoading(false); }
  }
  const cards = useMemo(() => studentCards({...definition,assessmentVersion:"v1.3"}), [definition]);
  const previewCard = preview === undefined ? undefined : cards[preview];
  function removePreviewTask() {
    if (!previewCard || pending) return;
    const { stageIndex, taskIndex } = previewCard;
    const removeStage = definition.stages.length > 1 && definition.stages[stageIndex].tasks.length === 1;
    if (!window.confirm(t(removeStage ? "st.checkpointDeleteEmptyStage" : "bld.delTaskQ"))) return;

    setDefinition(current => ({
      ...current,
      stages: removeStage ? current.stages.filter((_, index) => index !== stageIndex) :
        current.stages.map((stage, index) => index === stageIndex
          ? { ...stage, tasks: stage.tasks.filter((_, index) => index !== taskIndex) }
          : stage),
    }));
    setPreviewAnswers(current => Object.fromEntries(Object.entries(current).flatMap(([id, answer]) => {
      const [stage, task, item] = id.split(":").map(Number);
      if (stage === stageIndex && task === taskIndex) return [];
      const nextStage = removeStage && stage > stageIndex ? stage - 1 : stage;
      const nextTask = stage === stageIndex && task > taskIndex ? task - 1 : task;
      return [[`${nextStage}:${nextTask}:${item}`, answer]];
    })));
    setEditing(undefined);
    setPreview(index => index !== undefined && cards.length > 1 ? Math.min(index, cards.length - 2) : undefined);
    setError("");
    setTaskError(undefined);
    setSaved("");
  }
  return <div className="flex flex-col gap-3">
    {studentId && <button type="button" className="btn primary self-start" disabled={pending || loading}
      aria-haspopup={!open && templates.length > 0 ? "dialog" : undefined}
      onClick={() => {
        setSaved("");
        if (open || !templates.length) setOpen(!open);
        else setChooseSource(true);
      }}>{t(open ? "stl.testCloseBuilder" : "stl.testAssignCheckpoint")}</button>}
    {chooseSource && <Dialog open title={t("stl.testAssignCheckpoint")} onClose={() => setChooseSource(false)}>
      <div className="flex flex-col gap-2">
        <button type="button" className="btn primary" onClick={() => { setChooseSource(false); setOpen(true); }}>{t("stl.testCreateCheckpoint")}</button>
        <button type="button" className="btn secondary" onClick={() => {
          setChooseSource(false); openAssignment("template");
        }}>{t("stl.testChooseCheckpoint")}</button>
      </div>
    </Dialog>}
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
        {importError && <p className="alert whitespace-pre-line m-0" role="alert">{importError}</p>}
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
              {master && t.type === "test-multi" && <label className="field">Как засчитывать ответ
                <select className="input" value={t.choiceMode ?? "one"} onChange={event => {
                  const choiceMode = event.target.value as typeof t.choiceMode;
                  editStage(index, {tasks:s.tasks.map((item,i)=>i===task ? {...item,choiceMode} : item)});
                }}>
                  <option value="one">Любой один верный вариант</option>
                  <option value="partial">Несколько · частичный балл</option>
                  <option value="exact">Несколько · полное совпадение</option>
                </select>
              </label>}
              <button type="button" className="btn secondary sm" onClick={() => openEditor(index, task)}>Править</button>
              <button type="button" className="btn plain sm" onClick={() => editStage(index, { tasks: s.tasks.filter((_, i) => i !== task) })}>Удалить</button>
            </div>)}
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn secondary sm" onClick={() => openEditor(index, s.tasks.length, true)}>{t("bld.addTask")}</button>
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
        {studentId && <button className="btn primary" disabled={pending || loading} onClick={() => openAssignment("student")}>Отправить</button>}
      </div>
      {error && !assigning && <p className="alert m-0" role="alert">{error}</p>}
      {taskError?.definition === definition && <div className="alert m-0 flex flex-wrap items-center gap-2" role="alert">
        <p className="grow m-0">{taskError.cause.message}</p>
        <button type="button" className="btn secondary sm"
          onClick={() => openEditor(taskError.cause.stageIndex, taskError.cause.taskIndex)}>Открыть задание</button>
      </div>}
    </div>}
    {assigning && <CheckpointAssignmentDialog mode={assigning} fixedStudentId={studentId} title={assigning === "student" ? definition.title : undefined}
      choices={assigning === "student" ? recipients ?? [] : templates.map(item => ({
        id: item.id, label: [item.title, item.definition.level].filter(Boolean).join(" · "), detail: item.definition.subtopic,
      }))}
      match={assigning === "template" ? (id, query) => {
        const item = templatesById.get(id);
        return !!item && matchesCheckpointTemplate(item, query);
      } : undefined}
      pending={pending} error={error} onChange={() => setError("")}
      onClose={() => { setAssigning(undefined); setError(""); }}
      onAssign={(id, settings) => {
        if (assigning === "student") save(id, undefined, settings);
        else {
          const chosen = templatesById.get(id);
          if (studentId && chosen) save(studentId, chosen, settings);
        }
      }} />}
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
        <button type="button" className="btn primary self-start" disabled={loading || pending} onClick={() => fileInput.current?.click()}>
          <Icon name="clip" size="sm" />Импортировать JSON
        </button>
        {copyStatus && <span className="small muted" role="status">{copyStatus}</span>}
        {importError && <p className="alert whitespace-pre-line m-0" role="alert">{importError}</p>}
      </div>
    </Dialog>
    {preview !== undefined && previewCard && !editing && <Dialog open title="Предпросмотр для ученика" onClose={() => setPreview(undefined)} wide>
      <div className="checkpoint-preview mx-auto max-w-3xl flex flex-col gap-3">
        <CheckpointStep card={previewCard} previewSpeech={previewCard.type === "dictation" ? checkpointCards(definition)[preview].items.map(item => item.accepted?.[0] ?? "") : undefined} last={preview === cards.length - 1} answers={previewAnswers}
          onChange={(id, value) => setPreviewAnswers(current => ({ ...current, [id]: value }))} />
        <div className="flex flex-wrap gap-2">
          {preview > 0 && <button className="btn secondary" onClick={() => setPreview(preview - 1)}>Назад</button>}
          <button type="button" className="btn secondary" onClick={() => openEditor(previewCard.stageIndex, previewCard.taskIndex)}>
            <Icon name="pencil" size="sm" />Редактировать
          </button>
          <button type="button" className="btn secondary" onClick={() => openEditor(previewCard.stageIndex, previewCard.taskIndex + 1, true)} disabled={pending}>
            <Icon name="plus" size="sm" />{t("bld.addTask")}
          </button>
          <button type="button" className="btn danger" onClick={removePreviewTask} disabled={pending}>{t("bld.delTask")}</button>
          {preview < cards.length - 1 && <button className="btn primary" onClick={() => setPreview(preview + 1)}>Далее</button>}
        </div>
      </div>
    </Dialog>}
    {editing && draftTask && <TaskEditor lessonId="" checkpoint previewHelpBelow focusContent={editing.insert} initial={{ id: "checkpoint", type: draftTask.type === "test-multi" ? "test" : draftTask.type, title: draftTask.title,
      content: draftTask.content, options: {
        multi: draftTask.type === "test-multi",
        mode: draftTask.type === "drag" ? "drag" : undefined,
        fixed: "fixed" in draftTask ? draftTask.fixed : undefined,
        src: "media" in draftTask ? draftTask.media?.urls[0] : undefined,
        url: "media" in draftTask ? draftTask.media?.urls[0] : undefined,
        label: "media" in draftTask ? draftTask.media?.label : undefined,
        images: "media" in draftTask && draftTask.type === "image" ? draftTask.media?.urls.map((src, index) => ({ src, ...draftTask.media?.images?.[index] })) : undefined,
        layout: "media" in draftTask ? draftTask.media?.layout : undefined,
        clipStart: "media" in draftTask ? draftTask.media?.clipStart : undefined,
        clipEnd: "media" in draftTask ? draftTask.media?.clipEnd : undefined,
        script: "media" in draftTask ? draftTask.media?.script : undefined,
        showScript: "media" in draftTask ? draftTask.media?.showScript : undefined,
        checkpointAudio: "media" in draftTask && draftTask.type === "dictation" ? draftTask.media?.urls : undefined,
        help: { grammar: "grammar" in draftTask ? draftTask.grammar : undefined },
        nonum: "nonum" in draftTask ? draftTask.nonum : undefined,
        teacherKey: "key" in draftTask ? draftTask.key : undefined, tags: "topic" in draftTask && draftTask.topic ? { topicName: draftTask.topic } : undefined } }}
      pending={pending} error={editError || null}
      extraFields={task => {
        const parsed = checkpointTaskSchema.safeParse({ type: draftType(task), title: task.title, content: task.content });
        const questions = parsed.success ? explanationQuestions(parsed.data) : [];
        if (!questions.length) return null;
        return <details className="tile mt-4">
          <summary>Пояснения к ошибкам</summary>
          <div className="mt-3 flex flex-col gap-3">
            <label className="field">Общее пояснение
              <textarea className="textarea" rows={2} maxLength={1500} value={explanation} onChange={event => setExplanation(event.target.value)} />
            </label>
            {(questions.length > 1 || questions.some(({ key }) => questionExplanations[key])) && questions.map(({ key, index, question }) => <label className="field" key={key}>
              {index + 1}. {question.slice(0, 180)}
              <textarea className="textarea" rows={2} maxLength={1500} value={questionExplanations[key] ?? ""}
                onChange={event => setQuestionExplanations(values => ({ ...values, [key]: event.target.value }))} />
            </label>)}
          </div>
        </details>;
      }}
      onDelete={previewCard && !editing.insert ? removePreviewTask : undefined} onClose={() => setEditing(undefined)} onSave={task => {
        if (task.options.teacherOnly) { setEditError("Карточки только для преподавателя в срез не входят."); return; }
        const audio = (task.options.checkpointAudio ?? []).map(url => url.trim()).filter(Boolean);
        const parsed = checkpointTaskSchema.safeParse({
          type: draftType(task),
          choiceMode: draftType(task)==="test-multi" && "choiceMode" in draftTask ? draftTask.choiceMode : undefined,
          title: task.title, content: task.content, fixed: task.options.fixed,
          media: isCheckpointMaterial(task.type) && !["wordset", "vocab"].includes(task.type) ? {
            urls: task.type === "image" ? (task.options.images ?? []).map(image => image.src)
              : [task.type === "link" ? task.options.url : task.options.src].filter(Boolean),
            label: task.options.label,
            images: task.type === "image" ? task.options.images?.map(({ caption, size }) => ({ caption, size })) : undefined,
            layout: task.options.layout, clipStart: task.options.clipStart, clipEnd: task.options.clipEnd,
            script: task.options.script, showScript: task.options.showScript,
          } : task.type === "dictation" && audio.length ? { urls: audio } : undefined,
          grammar: task.options.help?.grammar,
          key: task.options.teacherKey, topic: task.options.tags?.topicName, nonum: task.options.nonum,
        });
        if (!parsed.success) {
          setEditError(parsed.error.issues[0]?.path[0] === "media"
            ? "Проверьте ссылки HTTPS и настройки материала." : "Проверьте тип задания, формулировку и длину полей.");
          return;
        }
        const questions = explanationQuestions(parsed.data);
        const explanations = questions.map(({ key }) => questionExplanations[key]?.trim() || null);
        const savedTask = { ...parsed.data,
          explanation: questions.length ? explanation.trim() || undefined : undefined,
          explanations: explanations.some(Boolean) ? explanations : undefined,
        };
        const issue = checkpointTaskIssue(savedTask);
        if (issue) { setEditError(issue); return; }
        const tasks = [...definition.stages[editing.stage].tasks];
        const previous = tasks[editing.task];
        if (editing.insert) {
          tasks.splice(editing.task, 0, savedTask);
          setPreviewAnswers(current => Object.fromEntries(Object.entries(current).map(([id, answer]) => {
            const [stage, task, item] = id.split(":").map(Number);
            return [stage === editing.stage && task >= editing.task ? `${stage}:${task + 1}:${item}` : id, answer];
          })));
          setPreview(index => index === undefined ? undefined : index + 1);
          setError("");
          setTaskError(undefined);
          setSaved("");
        } else {
          if (previous && (previous.type !== parsed.data.type || previous.content !== parsed.data.content)) {
            const prefix = `${editing.stage}:${editing.task}:`;
            setPreviewAnswers(current => Object.fromEntries(Object.entries(current).filter(([id]) => !id.startsWith(prefix))));
          }
          tasks[editing.task] = savedTask;
        }
        editStage(editing.stage, { tasks }); setEditing(undefined);
      }} />}
  </div>;
}
