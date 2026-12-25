import { canPlanStep, runningTimer } from "@/lib/study/homework-target";
import { fragmentRules } from "@/lib/study/fragments";
import { planFlags } from "@/lib/study/plan-flags";
import type { PlanSummary } from "@/lib/study/planning";
import { PlanControls, PlanHomework } from "./PlanHomework";
import { ShortHomework } from "./ShortHomework";
import { optionalLabel,required,skipLabel } from "@/lib/homework-priority";
import { feedbackLink } from "@/lib/student/accepted-homework";
import { Fragment } from "react";
import { HomeworkExposure } from "./HomeworkExposure";
import { describeAction, homeworkUrl } from "@/lib/homework-progress";
import { StudyPanel, StudyRow } from "./StudyPanel";
import { Icon } from "@/components/Icon";
import Link from "next/link";
import { readWritingWork } from "@/lib/homework-writing";
import type { homeworkTimeline } from "@/lib/homework";
import { hadWrongTry, isFinal, progressOf } from "@/lib/tasks/progress";
import type { TaskOptions, TaskType } from "@/lib/tasks/catalog";
import { arrowHomeworkStatus } from "@/lib/homework-arrow";

type Item = Awaited<ReturnType<typeof homeworkTimeline>>[number];

// Server only. Pass the guarded link, never a submission, draft or feedback snapshot.
function AcceptedFeedback({ item, en }: { item: Item; en: boolean }) {
  const { lesson, assignedTasks, steps } = item;
  const work = readWritingWork(lesson.live);
  const answers = new Map(lesson.answers.filter(a => a.studentId === lesson.studentId).map(a => [a.taskId, a]));
  const byId = new Map(steps.map(step => [step.id, step]));
  return assignedTasks.map(task => {
    const link = feedbackLink(lesson, task, answers.get(task.id), work, byId.get(task.id), en, item.projectedStatusIds);
    if (!link) return null;
    return <div key={task.id} className="small py-1 wrap-anywhere">
      <Link prefetch={false} className="alink" href={link.href}>{link.label}</Link>
      <span className="muted"> · {task.title || item.title}</span>
    </div>;
  });
}

export function MyHomework({ items, plans, en, tz }: { items: Item[]; plans: PlanSummary[]; en: boolean; tz: string }) {
  const flags = planFlags();
  const date = new Intl.DateTimeFormat(en ? "en-GB" : "ru-RU", { day: "numeric", month: "short", timeZone: tz });
  // Timeline is newest first. Keep unfinished work ahead of already completed lessons.
  const sorted = [...items].sort((a, b) => Number(!!b.essential.remaining) - Number(!!a.essential.remaining) || Number(!!b.remaining) - Number(!!a.remaining) ||
    (a.lesson.homework?.dueAt?.getTime() ?? Infinity) - (b.lesson.homework?.dueAt?.getTime() ?? Infinity) ||
    Math.max(0,...b.actions.map(s => s.issued ?? 0)) - Math.max(0,...a.actions.map(s => s.issued ?? 0)));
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
      const skips = payload?.checked === true && progressOf({ ...task, type: task.type as TaskType, options }, payload)?.includes("todo");
      const wrong = skips || payload && (arrow ? arrow === "NEEDS_REVIEW" && row?.status !== "REVIEWED" && !item.outstanding.includes(task.id) :
        isFinal({ options }, payload) && progressOf({ ...task, type: task.type as TaskType, options }, payload)?.includes("bad"));
      if (!marked && !returned && !wrong && !exercise?.attempts?.length && !work.history?.[task.id]?.length &&
          !(payload && hadWrongTry(task, payload))) return [];
      return [{ item, task, marked, resolved: !returned && !wrong && !item.outstanding.includes(task.id) && row?.status !== "NEEDS_REVIEW" }];
    });
  }).sort((a, b) => Number(a.resolved && !a.marked) - Number(b.resolved && !b.marked));
  const render = (item: Item) => {
    const next = item.actions[0];
    const linked = plans.filter(p => p.target.lessonId === item.lesson.id);
    const hint = next && describeAction(next, en);
    const choice=next && !required(next);
    const label = !item.essential.remaining && item.essential.blocked ? en ? "Teacher action" : "Проверка задания" :
      !item.essential.total && item.optional.total ? en?"Optional practice":"Практика по желанию" :
      item.essentialReady && item.optional.remaining ? en?"Ready for class":"К уроку всё готово" :
      !item.total && item.words ? en ? "Word practice" : "Практика слов" : next?.phase==="revision" ? en ? "Revise" : "На доработке" : item.remaining ?
      item.state === "notdone" ? en ? "Assigned" : "Задано" : en ? "In progress" : "В работе" :
      item.needs ? en ? "In review" : "На проверке" : item.total ? en ? "Done" : "Выполнено" : en ? "Materials" : "Материалы";
    const action = item.needsRevision ? en ? "Revise" : "Исправить" : !item.remaining ? en ? "View" : "Посмотреть" :
      item.state === "notdone" ? en ? "Start" : "Начать" : en ? "Continue" : "Продолжить";
    return <Fragment key={item.lesson.id}><HomeworkExposure lesson={item.lesson.id}/><StudyRow title={item.title} en={en} action={hint?.[1] ?? action} status={label}
      href={homeworkUrl(item.lesson.id,next)}
      color={choice ? "violet" : item.needsRevision ? "orange" : item.remaining ? item.state === "notdone" ? "violet" : "blue" :
        item.needs || !item.total ? "muted" : "green"}
      date={date.format(item.lesson.startsAt)}
      detail={[item.skipped?skipLabel(item.skipped,en):"",item.optional.total?(en?"Optional":"По желанию")+" · "+item.optional.done+"/"+item.optional.total:"",
        choice?optionalLabel(next,en):"",next?.help ? en ? "Marked for discussion" : "Отмечено для разбора" :
        !choice && item.essential.remaining === 1 && (next?.phase === "ready" || next?.action === "check" || next?.phase === "incomplete" && next.missing.length === 1 && !next.type.match(/^(translate|transform|gap|dictation)$/)) ?
        en ? "One last step" : "Остался последний шаг" : "", choice?"":hint?.[0],
        item.needs && item.remaining ? (en ? "In review" : "На проверке") + " · " + item.needs : ""].filter(Boolean).join(" · ")}
      progress={{ done: item.essential.done, total: item.essential.total, unit: "exercises" }} />
      {(item.issuedBatches.length > 1 || item.title !== item.lesson.template?.title) && item.issuedBatches.length > 0 && <div className="flex flex-col gap-1 my-2" aria-label={en ? "Homework assignments by date" : "Домашние задания по датам"}>
        {item.issuedBatches.map(batch => <Link key={batch.id}
          className="small flex items-center justify-between gap-2 wrap-anywhere"
          href={batch.next ? homeworkUrl(item.lesson.id, batch.next) : `/class/${item.lesson.id}?tab=homework&err=0#task-${batch.taskIds[0]}`}
          prefetch={false}>
          <span><span className="muted">{batch.issuedAt ? date.format(new Date(batch.issuedAt)) : en ? "Earlier" : "Ранее"}</span> · {batch.title}</span>
          <span className={`pill ${batch.remainingAll || batch.essential.blocked ? "orange" : "green"}`}>{batch.essential.done + batch.optional.done}/{batch.essential.total + batch.optional.total}</span>
        </Link>)}
      </div>}
      {!runningTimer(item.lesson.live) && !runningTimer({ timer: item.groupTimer }) && <AcceptedFeedback item={item} en={en} />}
      {linked.map(plan => <PlanControls key={plan.slotId} plan={plan} en={en} />)}
      {next && !runningTimer(item.lesson.live) && !runningTimer({ timer: item.groupTimer }) && <div className="flex flex-wrap gap-x-2 items-center">
        {flags.planning && canPlanStep(next, item.assignedTasks.find(t => t.id === next.id)?.options) && !linked.some(p => p.status === "open" && p.target.taskId === next.id) &&
          <PlanHomework lessonId={item.lesson.id} steps={item.steps} step={next} en={en} />}
        {flags.fragments && <ShortHomework lesson={item.lesson.id} steps={item.steps} en={en}
          planning={flags.planning} rules={fragmentRules(item.steps, item.assignedTasks)} />}
      </div>}
    </Fragment>;
  };
  return <StudyPanel id="my-homework" title={en ? "My homework" : "Моя домашка"} en={en}
    history="/student/lessons" rows={sorted.map(render)}
    empty={<p className="study-empty">{en ? "No homework assigned" : "Пока нет домашних заданий"}</p>}
    footer={!!difficulties.length && <details className="study-difficulties"><summary className="study-foot">
      <Icon name="flagI" size="sm" />{en ? "My difficulties" : "Мои сложности"} <span className="pill blue">{difficulties.length}</span></summary>
      <div className="max-h-80 overflow-y-auto">{difficulties.map(({ item, task, marked, resolved }) =>
        <Link key={item.lesson.id + task.id} href={`/class/${item.lesson.id}?tab=homework&err=0#task-${task.id}`} prefetch={false} className="block py-2">
          <span className="small muted">{date.format(item.lesson.startsAt)} · {item.title}</span>
          <b className="block">{task.title || item.title}</b>
          <span className={`pill ${marked ? "violet" : resolved ? "green" : "orange"}`}>
            {marked ? en ? "Discuss together" : "Разобрать вместе" : resolved ? en ? "Resolved" : "Разобрано" : en ? "Revisit" : "Вернуться"}
          </span>
        </Link>)}</div>
    </details>} />;
}
