import Link from "next/link";
import { readWritingWork } from "@/lib/homework-writing";
import type { homeworkTimeline } from "@/lib/homework";
import { hadWrongTry, isFinal, progressOf } from "@/lib/tasks/progress";
import type { TaskOptions, TaskType } from "@/lib/tasks/catalog";
import { arrowHomeworkStatus } from "@/lib/homework-arrow";

type Item = Awaited<ReturnType<typeof homeworkTimeline>>[number];

function priority(item: Item) {
  return item.needsRevision ? 0 : item.remaining ? item.state === "notdone" ? 2 : 1 : item.needs ? 3 : 4;
}

export function MyHomework({ items, en, tz }: { items: Item[]; en: boolean; tz: string }) {
  if (!items.length) return null;
  const date = new Intl.DateTimeFormat(en ? "en-GB" : "ru-RU", { day: "numeric", month: "short", year: "numeric", timeZone: tz });
  const sorted = [...items].sort((a, b) => priority(a) - priority(b));
  const difficulties = sorted.flatMap((item) => {
    const work = readWritingWork(item.lesson.live);
    const answers = new Map(item.lesson.answers.filter((answer) => answer.studentId === item.lesson.studentId).map((answer) => [answer.taskId, answer]));
    return item.assignedTasks.flatMap((task) => {
      const row = answers.get(task.id);
      const payload = row?.payload as Record<string, unknown> | undefined;
      const exercise = work.exercises[task.id];
      const marked = work.bookmarks?.includes(task.id);
      const returned = item.returnedIds.includes(task.id);
      const options = (task.options ?? {}) as TaskOptions;
      const arrow = arrowHomeworkStatus(task, payload, work.acceptedRows?.[task.id]);
      const wrong = payload && (arrow ? arrow === "NEEDS_REVIEW" && row?.status !== "REVIEWED" && !item.outstanding.includes(task.id) :
        isFinal({ options }, payload) && progressOf({ ...task, type: task.type as TaskType, options }, payload)?.includes("bad"));
      if (!marked && !returned && !wrong && !exercise?.attempts?.length && !work.history?.[task.id]?.length &&
          !(payload && hadWrongTry(task, payload))) return [];
      return [{ item, task, marked, resolved: !returned && !wrong && !item.outstanding.includes(task.id) && row?.status !== "NEEDS_REVIEW" }];
    });
  }).sort((a, b) => Number(a.resolved && !a.marked) - Number(b.resolved && !b.marked));
  const render = (item: Item) => {
    const id = item.returnedIds[0] ?? item.outstanding[0];
    const label = item.needsRevision ? en ? "Revise" : "На доработке" : item.remaining ?
      item.state === "notdone" ? en ? "Assigned" : "Задано" : en ? "In progress" : "В работе" :
      item.needs ? en ? "In review" : "На проверке" : item.total ? en ? "Done" : "Выполнено" : en ? "Materials" : "Материалы";
    return <Link key={item.lesson.id} href={`/class/${item.lesson.id}?tab=homework&err=0${id ? "#task-" + id : ""}`} prefetch={false}
      className="flex flex-wrap gap-2 items-center justify-between py-3 border-b border-black/10">
      <span className="min-w-0 flex-1"><b className="block break-words">{item.title}</b>
        <span className="small muted">{date.format(item.lesson.startsAt)}
          {!!item.total && <> · {item.total - item.remaining}/{item.total}</>}
          {!!item.remaining && <> · {en ? "Left" : "Осталось"} {item.remaining}</>}
          {!!item.needs && !!item.remaining && <> · {en ? "In review" : "На проверке"} {item.needs}</>}
        </span>
      </span>
      <span className={`pill ${item.needsRevision || item.needs ? "orange" : item.remaining || !item.total ? "blue" : "green"}`}>{label}</span>
    </Link>;
  };
  return <section className="student-lesson-card" id="my-homework">
    <h3 className="student-lesson-heading">{en ? "My homework" : "Моя домашка"}</h3>
    {sorted.slice(0, 3).map(render)}
    {sorted.length > 3 && <details className="mt-3"><summary className="alink cursor-pointer">
      {en ? "More assignments" : "Ещё работ"} · {sorted.length - 3}</summary>
      <div className="max-h-80 overflow-y-auto">{sorted.slice(3).map(render)}</div>
    </details>}
    {!!difficulties.length && <details className="mt-3"><summary className="alink cursor-pointer">
      {en ? "My difficulties" : "Мои сложности"} · {difficulties.length}</summary>
      <div className="max-h-80 overflow-y-auto">{difficulties.map(({ item, task, marked, resolved }) =>
        <Link key={item.lesson.id + task.id} href={`/class/${item.lesson.id}?tab=homework&err=0#task-${task.id}`} prefetch={false} className="block py-2">
          <span className="small muted">{date.format(item.lesson.startsAt)} · {item.title}</span>
          <b className="block">{task.title || item.title}</b>
          <span className={`pill ${marked ? "violet" : resolved ? "green" : "orange"}`}>
            {marked ? en ? "Discuss together" : "Разобрать вместе" : resolved ? en ? "Resolved" : "Разобрано" : en ? "Revisit" : "Вернуться"}
          </span>
        </Link>)}</div>
    </details>}
  </section>;
}
