import {required,priorityLabel,priorities} from "@/lib/homework-priority";
import Link from "next/link";
import type { homeworkHistoryForReview } from "@/lib/homework";
import { activity } from "@/lib/homework-milestones";
import { homeworkDeadlineSummary } from "@/lib/homework-report-summary";
import { homeworkUrl, remainingStep } from "@/lib/homework-progress";
import { homeworkPolicy } from "@/lib/tasks/homework-shape";
import { TYPES, type TaskType } from "@/lib/tasks/catalog";
import { db } from "@/lib/db";
import { paused, sameAttempt } from "@/lib/homework-notices";
import { HomeworkReportSection, type HomeworkReportQuery } from "@/components/roadmap/HomeworkReportSection";

type Row = Awaited<ReturnType<typeof homeworkHistoryForReview>>[number];

export async function HomeworkReport({rows, students, en, period, student, teacherId, query}: {
  rows: Row[]; students: {id:string; name:string; lastName:string|null;userId:string|null}[]; en:boolean; period?:string; student?:string;
  teacherId: string; query: HomeworkReportQuery;
}) {
  const days = [7,14,28,90].includes(Number(period)) ? Number(period) : homeworkPolicy.days;
  const now = Date.now(), since = now - days * homeworkPolicy.interval;
  const selected = new Set(students.filter(s => !student || s.id === student).map(s=>s.id));
  const history = rows.filter(r=>r.lesson.studentId && selected.has(r.lesson.studentId));
  const series = history.flatMap(row => {
    const batches = [...new Set(row.steps.map(s => s.batch))];
    if (!batches.length && row.words) batches.push(undefined);
    return batches.map(batch => {
      const steps = row.steps.filter(s=>s.batch === batch);
      return {row,steps,live:row.lesson.live,issued:steps[0]?.issued,due:row.lesson.homework?.dueAt?.getTime()};
    });
  });
  const dated = series.filter(s=>s.issued && s.issued >= since && s.issued < now);
  const allItems = dated.flatMap(s=>s.steps.map(step=>({row:s.row,step,mark:activity(s.live,step.id,step.generation)})));
  const items=allItems.filter(i=>required(i.step));
  const counted = items.filter(i=>!["material","blocked"].includes(i.step.phase));
  const d = homeworkDeadlineSummary(teacherId, history.map(row => row.lesson), { from: since, to: now });
  const exclusionLabels = {
    unknownHistory: en ? "Unconfirmed history" : "История не подтверждена",
    blocked: en ? "Blocked" : "Заблокированы",
    withdrawn: en ? "Withdrawn" : "Сняты",
    untracked: en ? "Materials or practice" : "Материалы или практика",
    optional: en ? "Optional only" : "Только дополнительные",
  };
  const reasons = Object.entries(d.exclusions).flatMap(([key, count]) =>
    count ? [exclusionLabels[key as keyof typeof exclusionLabels] + " · " + count] : []);
  if (d.noDeadline.issues) reasons.push((en ? "No deadline" : "Без срока") + " · " + d.noDeadline.issues);
  if (d.future) reasons.push((en ? "Deadline ahead" : "Срок ещё не наступил") + " · " + d.future);
  const ratio = (a:number,b:number) => b ? a+" / "+b+" ("+Number((100*a/b).toFixed(1))+"%)" : en ? "No data" : "Нет данных";
  const notices = await db.notification.findMany({where:{userId:{in:students.filter(s=>selected.has(s.id)).map(s=>s.userId).filter((s):s is string=>!!s)},
    kind:{in:["hw_due","homework_reminder"]},createdAt:{gte:new Date(since)}},
    orderBy:{createdAt:"desc"},select:{kind:true,createdAt:true,link:true,readAt:true,deliveries:{select:{sentAt:true}}}});
  const credited = new Set<string>();
  const observed = notices.filter(n=>+n.createdAt <= now-homeworkPolicy.observation);
  const followed = observed.filter(n=>{
    const i=allItems.find(i=>sameAttempt(n.link,i.row.lesson.id,i.step));
    if (!i) return false;
    const time=i.mark.resubmitted ?? i.mark.completed, key=i.row.lesson.id+":"+i.step.id;
    if (!time || time < +n.createdAt || time-+n.createdAt > homeworkPolicy.observation || credited.has(key)) return false;
    credited.add(key); return true;
  });
  function section(title:string, list:typeof items, denominator?:number) {
    if (!list.length && !denominator) return null;
    return <details key={title}><summary className="cursor-pointer py-1">{title} · <b>{list.length}{denominator ? " / "+denominator : ""}</b></summary>
      {list.map(({row,step})=><Link className="block alink small mb-2" key={row.lesson.id+step.id} href={homeworkUrl(row.lesson.id,step)} prefetch={false}>
        {row.lesson.student?.name} · {row.title} · № {row.steps.indexOf(step)+1} {step.count ? " · "+step.filled+"/"+step.count : ""}
      </Link>)}</details>;
  }
  const unknown=series.filter(s=>!s.issued);
  return <details className="card mb-4 hw-report" open={!!student || !!period}>
    <summary className="cursor-pointer font-semibold">{en?"Homework report":"Выполнение домашки"} · {days} {en?"days":"дней"}</summary>
    <form className="flex flex-wrap gap-2 my-3">
      <select aria-label={en?"Period":"Период"} className="input flex-1" name="days" defaultValue={days}>
        {[7,14,28,90].map(n=><option key={n} value={n}>{n} {en?"days":"дней"}</option>)}
      </select>
      <select name="student" aria-label={en?"Student":"Ученик"} className="input flex-1 min-w-0" defaultValue={student}>
        <option value="">{en?"All active students":"Все активные ученики"}</option>
        {students.map(s=><option value={s.id} key={s.id}>{s.name} {s.lastName}</option>)}
      </select>
      <button className="btn tinted sm">{en?"Show":"Показать"}</button>
    </form>
    <p>{en?"Students":"Учеников"} · {selected.size} 　{en?"Assignments":"Выдач"} · {dated.length} 　{en?"Exercises":"Упражнений"} · {counted.length}</p>
    <b>{en?"Started and finished on time":"Завершены в срок среди начатых"} · {ratio(d.timely,d.started)}</b>
    <p className="small">{en?"All due":"Среди всех со сроком"} · {ratio(d.timely,d.total)}　{en?"Not started":"Без старта"} · {ratio(d.total-d.started,d.total)}</p>
    <p className="small muted">{en?"Excluded from deadlines":"Вне расчёта по сроку"} · {reasons.join(", ") || "0"}　{en?"Unknown assignment date (all time)":"Дата выдачи неизвестна за всё время"} · {unknown.length}</p>
    <p className="small">{en?"First essential submissions recorded":"Зафиксировано первых сдач минимума"} · {d.firstMinimums.length}</p>
    <p className="small muted">{en?"Exercise counts may overlap":"Показатели по упражнениям могут пересекаться"}</p>
    {priorities.map(p=>{
      const list=allItems.filter(i=>i.step.priority===p && !["blocked","material"].includes(i.step.phase));
      return section(priorityLabel(p,en),list.filter(i=>remainingStep(i.step)),list.length);
    })}
    {section(en?"Checked with skips":"Проверены с пропусками",allItems.filter(i=>i.step.skipped))}
    {section(en?"Not started":"Не начаты",items.filter(i=>i.step.phase==="unstarted"))}
    {section(en?"In progress":"Начаты",items.filter(i=>i.step.phase==="incomplete"))}
    {section(en?"One blank":"Один пропуск",items.filter(i=>i.step.phase==="incomplete" && i.step.missing.length===1))}
    {section(en?"Check answers":"Осталось нажать «Проверить»",items.filter(i=>i.step.action==="check"))}
    {section(en?"Ready to send":"Осталась отправка",items.filter(i=>i.step.action==="submit"))}
    {section(en?"Finish conversation":"Завершить диалог",items.filter(i=>i.step.action==="finish"))}
    {section(en?"Revision":"Доработка",items.filter(i=>i.step.phase==="revision"))}
    {section(en?"Help":"Нужна помощь",items.filter(i=>i.step.help))}
    {section(en?"Discuss in class":"Обсудить на уроке",items.filter(i=>remainingStep(i.step)&&paused(i.row,i.step,notices)))}
    {section(en?"Check exercise":"Проблема задания",items.filter(i=>i.step.phase==="blocked"))}
    {section(en?"Materials":"Материалы",items.filter(i=>i.step.phase==="material"))}
    {section(en?"Save errors":"Ошибки сохранения",items.filter(i=>i.mark.saveError))}
    {section(en?"Opened without answering":"Открыты без ответа",items.filter(i=>i.mark.opened && i.step.phase==="unstarted"))}
    {section(en?"Opening unknown":"Нет данных об открытии",items.filter(i=>!i.mark.opened && !i.mark.issued))}
    {section(en?"Not opened":"Не открыты",items.filter(i=>i.mark.issued && !i.mark.opened && i.step.phase==="unstarted"))}
    <p>{en?"Word practice, including undated":"Практика слов, включая выдачи без даты"} · {history.filter(h=>h.words).length}</p>
    {!!counted.length && <b>{en?"Remaining by type":"Осталось по форматам"}</b>}
    {[...new Set(counted.map(i=>i.step.type))].map(type=>{
      const all=counted.filter(i=>i.step.type===type);
      return section(TYPES[type as TaskType]?.[en?"en":"ru"] ?? type,all.filter(i=>remainingStep(i.step)),all.length);
    })}
    <p className="small">{en?"Reminders":"Напоминаний"} · {notices.length}　{en?"External delivery":"Доставлено внешним каналом"} · {notices.filter(n=>n.deliveries.some(d=>d.sentAt)).length}　{en?"Read":"Прочитано"} · {notices.filter(n=>n.readAt).length}</p>
    <p className="small">{en?"Finished within 48 hours after reminder":"Завершено за 48 часов после напоминания"} · {ratio(followed.length,observed.length)}</p>
    <HomeworkReportSection teacherId={teacherId} rows={rows} students={students} en={en}
      days={days as 7 | 14 | 28 | 90} student={student} query={query} now={now} />
  </details>;
}
