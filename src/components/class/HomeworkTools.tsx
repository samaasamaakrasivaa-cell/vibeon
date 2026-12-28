"use client";
import { useState } from "react";
import { useT } from "@/lib/i18n/client";
import { aiDialogue, hasTurn } from "@/lib/tasks/homework-shape";
import { homeworkTaskDone, isHomeworkDraft, speechSubmissionValue, submissionRequired } from "@/lib/homework-review";
import type { currentWritingPublication } from "@/lib/homework-writing-server";
import type { Speaking4Report } from "@/lib/speaking4-review";
import { AnswerProvider, type Answers } from "../tasks/store";
import { TaskBody, TaskCard, type TaskData } from "../tasks/TaskView";
import { HomeworkDiscussionContext } from "./HomeworkThread";
import { writingPrompts, type WritingAttempt } from "@/lib/homework-writing";
import { History, PublishedWritingFeedback } from "./HomeworkWriting";
import { useHomeworkReward } from "./HomeworkReward";
import { Ege38Published } from "./Ege38Review";
import { Speaking4Published } from "./Speaking4Published";

export type PastHomework = {
  at: string; attempts?: WritingAttempt[]; payload: Record<string, unknown>; comment?: string;
  publication?: ReturnType<typeof currentWritingPublication>; speaking4?: Speaking4Report | Record<string, Speaking4Report>;
};

export function HomeworkTools({ teacher, task, plan, answer, history = [], bookmark, help, ask, act, status, managed, recordings = [] }: {
  teacher: boolean; task: TaskData; plan?: React.ReactNode; answer?: Record<string, unknown>; history?: PastHomework[];
  recordings?: Array<{ at: string; recording: string; comment?: string }>;
  help?: boolean; ask?: () => void; bookmark: boolean; status?: string; managed: boolean;
  act: (type: "hwSubmit" | "hwBookmark", data: Record<string, unknown>) => Promise<boolean>;
}) {
  const en = useT().lang === "en";
  const reward = useHomeworkReward();
  const [marked, setMarked] = useState(bookmark);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [practice, setPractice] = useState<Answers>();
  const speech = task.type === "record" || task.type === "speak";
  const draft = isHomeworkDraft(answer);
  const complete = homeworkTaskDone(task, { ...answer, hwDraft: false });
  const dialogue = aiDialogue(task);
  const value = dialogue ? answer?.talk : speech ? speechSubmissionValue(answer) : task.type === "essay" ? answer?.text : answer?.val;
  const submit = !managed && submissionRequired(task.type, task.options) && !task.options.aiTalk && draft;
  const run = async (type: "hwSubmit" | "hwBookmark", from?: DOMRect) => {
    setBusy(true);
    try {
      const ok = await act(type, { taskId: task.id, generation: history.length, ...(type === "hwSubmit" ? { value } : { on: !marked }) });
      setFailed(!ok);
      if (ok && type === "hwBookmark") setMarked(!marked);
      if (ok && type === "hwSubmit" && from) reward?.celebrate({ key: `${task.id}:sent:${history.length}`, from, kind: "sent", once: false });
    } finally { setBusy(false); }
  };
  if (complete === null && !history.length) return null;
  if (teacher && !bookmark && !help && !history.length && !recordings.length) return null;
  return <HomeworkDiscussionContext.Provider value={null}>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {!teacher && dialogue && !answer?.talkFinished && <>
        <button type="button" data-hw-submit className="btn primary sm" disabled={busy || !hasTurn(value)} onClick={() => void run("hwSubmit")}>
          {en ? "Finish conversation" : "Завершить разговор"}
        </button>
        {!hasTurn(value) && <span className="small muted">{en ? "Say or type a reply first" : "Сначала произнеси или напиши реплику"}</span>}
      </>}
      {!teacher && submit && <>
        <span className="pill grey">{en ? "Draft" : "Черновик"}</span>
        <button className="btn primary sm" type="button" data-hw-submit disabled={busy || !complete || !value} onClick={(event) => void run("hwSubmit", event.currentTarget.getBoundingClientRect())}>
          {en ? "Send to teacher" : "Отправить учителю"}
        </button>
        <p className="small muted basis-full m-0">{en
          ? "When the text is ready, press “Send to teacher”. Until then the teacher sees that you are still writing."
          : "Когда текст готов, нажми «Отправить учителю». Пока кнопка не нажата, учитель видит, что ты ещё пишешь."}</p>
      </>}
      {!teacher && !managed && !draft && complete && status &&
        <span className={`pill ${status === "NEEDS_REVIEW" ? "orange" : "green"}`}>
          {status === "NEEDS_REVIEW" ? en ? "In review" : "На проверке" :
            status === "REVIEWED" ? en ? "Reviewed" : "Проверено" : en ? "Completed" : "Выполнено"}
        </span>}
      {plan}
      {!teacher && ask && (help ? <span className="pill violet">{en ? "Flagged for discussion" : "Отмечено для разбора"}</span> :
        <button type="button" className="btn sm plain" onClick={ask}>{en ? "Discuss with teacher" : "Разобрать с преподавателем"}</button>)}
      {teacher ? (bookmark || help) && <span className="pill violet">{en ? "Discuss together" : "Ученик просит разобрать"}</span> :
        <button type="button" className={`btn sm ${marked ? "tinted" : "plain"}`} disabled={busy} aria-pressed={marked} onClick={() => void run("hwBookmark")}>
          {marked ? en ? "Remove bookmark" : "Убрать закладку" : en ? "Bookmark" : "В закладки"}
        </button>}
      {!teacher && !speech && (managed || complete) && <button className="btn plain sm" type="button" onClick={() => setPractice(practice ? undefined : {})}>
        {practice ? en ? "Close practice" : "Закрыть тренировку" : en ? "Practise on my own" : "Потренироваться"}
      </button>}
      {failed && <span role="alert" className="small text-bad">{en ? "Could not save. Check the connection and the current attempt." : "Не удалось сохранить. Проверьте соединение и актуальность попытки."}</span>}
    </div>
    {recordings.map((item) => <details className="mt-2" key={item.at}>
      <summary className="small cursor-pointer">{en ? "Previous recording" : "Предыдущая запись"}</summary>
      <audio controls preload="none" src={item.recording} />
      {item.comment && <p>{item.comment}</p>}
    </details>)}
    {!!history.length && <details className="mt-2">
      <summary className="small cursor-pointer">{en ? "Previous assignments" : "Прошлые выдачи"} · {history.length}</summary>
      {history.map(({ at, payload, comment, publication, speaking4, attempts }) => <div key={at} className="mt-3">
        <time className="small muted">{new Date(at).toLocaleDateString(en ? "en-GB" : "ru-RU")}</time>
        <AnswerProvider answers={{ [task.id]: payload }} role="guest" onSet={() => {}}>
          {speech && typeof payload.recording === "string" ? <audio controls preload="none" src={payload.recording} /> :
            <fieldset disabled className="min-w-0 border-0 p-0"><TaskBody task={task} /></fieldset>}
        </AnswerProvider>
        {!!attempts?.length && <History task={{ prompts: writingPrompts(task), attempts }} />}
        {comment && <p className="whitespace-pre-wrap">{comment}</p>}
        {publication && Object.entries(publication.values).map(([key, original]) => publication.feedback.fields[key] &&
          <PublishedWritingFeedback key={key} original={original} field={publication.feedback.fields[key]} />)}
        {publication?.feedback.note && <p>{publication.feedback.note}</p>}
        {publication?.report && <Ege38Published report={publication.report} />}
        {publication?.reports && Object.entries(publication.reports).filter(([slot]) => slot !== "text").map(([slot, report]) =>
          <Ege38Published key={slot} report={report} />)}
        {speaking4 && ("marks" in speaking4
          ? <Speaking4Published report={speaking4 as Speaking4Report} hideText={!!publication} />
          : Object.entries(speaking4 as Record<string, Speaking4Report>).map(([slot, report]) =>
            <Speaking4Published key={slot} report={report} hideText={!!publication} />))}
      </div>)}
    </details>}
    {practice && <div className="mt-3">
      <p className="small muted">{en ? "Practice only. Your submitted work stays unchanged." : "Тренировка без отправки. Проверенный ответ сохранится."}</p>
      <AnswerProvider answers={practice} role="guest" onSet={(id, key, value) =>
        setPractice((old) => ({ ...old, [id]: { ...old?.[id], [key]: value } }))}>
        <TaskCard task={task} index={0} />
      </AnswerProvider>
    </div>}
  </HomeworkDiscussionContext.Provider>;
}
