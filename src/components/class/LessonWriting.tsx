"use client";

import { useState } from "react";
import type { WritingValues, WritingField, WritingSpan } from "@/lib/homework-writing";
import type { AnswerScope } from "@/lib/class/lesson-answers";
import { Icon } from "../Icon";
import { FieldEditor, PublishedWritingFeedback } from "./HomeworkWriting";

type Props = {
  lessonId: string; studentId: string; taskId: string; answerScope?: AnswerScope;
  values: WritingValues; teacher: boolean; homework?: boolean;
};
type Fields = Record<string, WritingField>;
type Result = { version: string; fields?: Fields; suggestions?: Record<string, WritingSpan[]>; partial?: boolean };

export function LessonWriting(props: Props) {
  const identity = JSON.stringify([props.homework, props.lessonId, props.studentId, props.taskId, props.answerScope, props.values]);
  const [opened, setOpened] = useState("");
  return <Panel key={identity} {...props} changed={!!opened && opened !== identity}
    onOpen={() => setOpened(identity)} />;
}

function Panel({ homework, lessonId, studentId, taskId, answerScope, values, teacher, changed, onOpen }: Props & {
  changed: boolean; onOpen: () => void;
}) {
  const [fields, setFields] = useState<Fields>();
  const [version, setVersion] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const empty = !Object.values(values).some(text => text.trim());
  if (empty && !teacher) return null;
  const pending = fields && Object.values(fields).some(field => field.spans.some(span => span.ai));
  async function run(type: "read" | "ai" | "publish") {
    setBusy(type);
    onOpen();
    setMessage("");
    try {
      const response = await fetch(`/api/class/${encodeURIComponent(lessonId)}/writing`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(90000),
        body: JSON.stringify({ homework, type, taskId, studentId, answerScope, values, ...(type === "publish" ? { fields, version } : {}) }),
      });
      if (response.status === 409) {
        setFields(undefined);
        setMessage("Ответ или пометки изменились. Откройте проверку заново.");
        return;
      }
      if (!response.ok) throw new Error();
      const result: Result = await response.json();
      if (type === "publish") {
        setMessage("Пометки отправлены ученику.");
        setFields(undefined);
        return;
      }
      setVersion(result.version);
      if (!teacher) {
        setFields(result.fields);
        if (!result.fields) setMessage("Для этого ответа пока нет пометок.");
        return;
      }
      const next = Object.fromEntries(Object.entries(values).map(([key, text]) => {
        const saved = ((version === result.version ? fields : undefined)?.[key] ?? result.fields?.[key])?.spans.filter(span => !span.ai) ?? [];
        const suggestions = (result.suggestions?.[key] ?? []).filter(span => !saved.some(mark =>
          mark.kind === span.kind && mark.start === span.start && mark.end === span.end));
        return [key, { text, spans: [...saved, ...suggestions].slice(0, 400) }];
      }));
      setFields(next);
      if (result.partial) setMessage("ИИ вернул часть замечаний. Проверьте текст вручную.");
      else if (type === "ai" && !Object.values(next).some(f => f.spans.some(s => s.ai)))
        setMessage("Новых замечаний нет. Можно добавить свои пометки.");
    } catch {
      setMessage(type === "ai" ? "Проверка ИИ недоступна. Повторите или проверьте вручную."
        : type === "publish" ? "Отправка не подтверждена. Проверьте сохранённые пометки." : "Не удалось загрузить пометки. Повторите попытку.");
    } finally { setBusy(""); }
  }

  return <div className="mt-3 flex flex-col gap-2">
    {homework && teacher && <p className="m-0 small muted">Ответ ещё в работе. Пометки относятся к этому тексту. Ученик может продолжать писать.</p>}
    <div className="flex flex-wrap gap-2 items-center">
      {teacher && <button className="btn tinted sm" type="button" disabled={empty || !!busy} onClick={() => void run("ai")}>
        <Icon name="spark" size="sm" />{busy === "ai" ? "Проверяем…" : "Проверить с ИИ"}</button>}
      {empty ? <span className="small muted">Ждём ответ ученика</span> : !fields &&
        <button className="btn plain sm" type="button" disabled={!!busy} onClick={() => void run("read")}>
          {teacher ? "Проверить вручную" : "Пометки учителя"}</button>}
      {fields && <button className="btn plain sm" type="button" disabled={!!busy}
        onClick={() => { setFields(undefined); setMessage(""); }}>{teacher ? "Закрыть без отправки" : "Закрыть"}</button>}
    </div>
    {changed && teacher && !empty && <span className="small muted">Ответ изменился. Проверьте новую версию.</span>}
    {message && <span className="small muted" role="status">{message}</span>}
    {fields && <fieldset className="border-0 p-0 min-w-0" disabled={!!busy}>
      {teacher && <p className="small muted">Черновик виден только вам. При изменении ответа потребуется новая проверка.</p>}
      {Object.entries(fields).map(([key, field], i) => field.text.trim() && <div key={key}>
        {Object.keys(fields).length > 1 && <b>Ответ {i + 1}</b>}
        {teacher ? <FieldEditor field={field} label={`Ответ ${i + 1}`} readOnly color="orange"
          update={value => setFields({ ...fields, [key]: value })}
          accept={span => setFields({ ...fields, [key]: { ...field, spans: field.spans.map(s => s === span ? { ...s, ai: false } : s) } })} />
          : <PublishedWritingFeedback original={values[key]} field={field} />}
      </div>)}
      {teacher && <div className="flex flex-wrap gap-2 items-center mt-2">
        <button className="btn primary sm" type="button" disabled={pending || !!busy} onClick={() => void run("publish")}>Отправить ученику</button>
        {pending && <span className="small muted">Примите, измените или отклоните предложения ИИ.</span>}
      </div>}
    </fieldset>}
  </div>;
}
