import {required,priorityLabel,priorities} from "@/lib/homework-priority";
import Link from "next/link";
import { homeworkReportDetails } from "@/lib/homework";
import { homeworkReportOverview, homeworkReportSelection, homeworkReportStudents } from "@/lib/homework-report-selection";
import { activity } from "@/lib/homework-milestones";
import { homeworkDeadlineSummary } from "@/lib/homework-report-summary";
import { homeworkUrl, remainingStep } from "@/lib/homework-progress";
import { homeworkPolicy } from "@/lib/tasks/homework-shape";
import { TYPES, type TaskType } from "@/lib/tasks/catalog";
import { db } from "@/lib/db";
import { paused, sameAttempt } from "@/lib/homework-notices";
import { HomeworkReportSection, type HomeworkReportQuery } from "@/components/roadmap/HomeworkReportSection";

export async function HomeworkReport({students, en, period, student, teacherId, query, details}: {
  students: {id:string; name:string; lastName:string|null;userId:string|null}[]; en:boolean; period?:string; student?:string;
  teacherId: string; query: HomeworkReportQuery; details: boolean;
}) {
  const days = [7,14,28,90].includes(Number(period)) ? Number(period) : homeworkPolicy.days;
  const now = Date.now(), since = now - days * homeworkPolicy.interval;
  const window = { from: since, to: now };
  const selected = homeworkReportStudents(students, student);
  const selectedIds = selected.map(recipient => recipient.id);
  const selection = await homeworkReportSelection(teacherId, selectedIds, window);
  const overview = homeworkReportOverview(selection, window);
  const detailIds = selection.filter(row => row.matchesPeriod).map(row => row.id);
  const history = details ? await homeworkReportDetails(teacherId, detailIds, selectedIds) : [];
  const dated = history.flatMap(row => {
    const steps = row.steps.filter(step => step.issued !== undefined && step.issued >= since && step.issued < now);
    return steps.length ? [{ row, steps, live: row.lesson.live }] : [];
  });
  const allItems = dated.flatMap(s=>s.steps.map(step=>({row:s.row,step,mark:activity(s.live,step.id,step.generation)})));
  const items=allItems.filter(i=>required(i.step));
  const counted = items.filter(i=>!["material","blocked"].includes(i.step.phase));
  const d = homeworkDeadlineSummary(teacherId, selection, window);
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
  const notices = details && selected.length ? await db.notification.findMany({where:{userId:{in:selected.map(s=>s.userId).filter((s):s is string=>!!s)},
    kind:{in:["hw_due","homework_reminder"]},createdAt:{gte:new Date(since),lt:new Date(now)}},
    orderBy:{createdAt:"desc"},select:{kind:true,createdAt:true,link:true,readAt:true,deliveries:{select:{sentAt:true}}}}) : [];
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
  const p3Filters = [
    ["p3Format", query.p3Format], ["p3Category", query.p3Category],
    ["p3Mode", query.p3Mode], ["p3Planned", query.p3Planned],
  ] as const;
  const detailQuery = new URLSearchParams({ view: "report", days: String(days), details: "1" });
  if (student) detailQuery.set("student", student);
  for (const [key, value] of p3Filters) if (value) detailQuery.set(key, value);
  return <section className="card mb-4 hw-report">
    <h1 className="font-semibold">{en ? "Homework report" : "Выполнение домашки"}</h1>
    <form className="flex flex-wrap gap-2 my-3">
      <input type="hidden" name="view" value="report" />
      {details && <input type="hidden" name="details" value="1" />}
      {p3Filters.flatMap(([key, value]) => value ? [<input key={key} type="hidden" name={key} value={value} />] : [])}
      <select aria-label={en?"Period":"Период"} className="input flex-1" name="days" defaultValue={days}>
        {[7,14,28,90].map(n=><option key={n} value={n}>{n} {en?"days":"дней"}</option>)}
      </select>
      <select name="student" aria-label={en?"Student":"Ученик"} className="input flex-1 min-w-0" defaultValue={student}>
        <option value="">{en?"All active students":"Все активные ученики"}</option>
        {!!student && !selected.length && <option value={student}>{en ? "Unavailable student" : "Ученик недоступен"}</option>}
        {students.map(s=><option value={s.id} key={s.id}>{s.name} {s.lastName}</option>)}
      </select>
      <button className="btn tinted sm">{en?"Show":"Показать"}</button>
    </form>
    <p>{en?"Students":"Учеников"} · {selected.length} 　{en?"Series with exercises in this period":"Серии с упражнениями за период"} · {overview.assignments}</p>
    <b>{en?"Started and finished on time":"Завершены в срок среди начатых"} · {ratio(d.timely,d.started)}</b>
    <p className="small">{en?"All due":"Среди всех со сроком"} · {ratio(d.timely,d.total)}　{en?"Not started":"Без старта"} · {ratio(d.total-d.started,d.total)}</p>
    <p className="small muted">{en?"Excluded from deadlines":"Вне расчёта по сроку"} · {reasons.join(", ") || "0"}　{en?"Recipient lessons without assignment dates (all time)":"Уроки получателей без даты выдачи за всё время"} · {overview.undated}</p>
    <p className="small">{en?"First essential submissions recorded":"Зафиксировано первых сдач минимума"} · {d.firstMinimums.length}</p>
    <p>{en ? "Assignments with word practice in this period" : "Выдачи с практикой слов за период"} · {overview.wordAssignments}</p>
    {!!overview.undatedWords && <p className="small muted">
      {en ? "Recipient lessons with undated word practice (all time)" : "Уроки получателей с практикой слов без даты выдачи за всё время"} · {overview.undatedWords}
    </p>}
    {!details ? <Link className="btn secondary sm my-3" href={`?${detailQuery}#exercise-details`} prefetch={false}>
      {en ? "Exercise details" : "Детали упражнений"}
    </Link> : <div id="exercise-details">
    <p>{en ? "Required exercises" : "Обязательные упражнения"} · {counted.length}</p>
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
    {!!counted.length && <b>{en?"Remaining by type":"Осталось по форматам"}</b>}
    {[...new Set(counted.map(i=>i.step.type))].map(type=>{
      const all=counted.filter(i=>i.step.type===type);
      return section(TYPES[type as TaskType]?.[en?"en":"ru"] ?? type,all.filter(i=>remainingStep(i.step)),all.length);
    })}
    <p className="small">{en?"Reminders":"Напоминаний"} · {notices.length}　{en?"External delivery":"Доставлено внешним каналом"} · {notices.filter(n=>n.deliveries.some(d=>d.sentAt)).length}　{en?"Read":"Прочитано"} · {notices.filter(n=>n.readAt).length}</p>
    <p className="small">{en?"Finished within 48 hours after reminder":"Завершено за 48 часов после напоминания"} · {ratio(followed.length,observed.length)}</p>
    </div>}
    <HomeworkReportSection teacherId={teacherId} rows={history} students={students} en={en} details={details}
      days={days as 7 | 14 | 28 | 90} student={student} query={query} now={now} />
  </section>;
}
