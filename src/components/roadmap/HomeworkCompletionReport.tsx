import { homeworkRate, type HomeworkFilter, type HomeworkObservation, type HomeworkPeriod,
  type homeworkCompletion } from "@/lib/roadmap/homework-completion";
import type { homeworkOutcomesAfterSupport, homeworkPlanReturns, homeworkReminderOutcomes, homeworkShortSessions, homeworkSupportCounts } from "@/lib/roadmap/homework-interventions";
import type { compareHomeworkPeriods } from "@/lib/roadmap/homework-pilot";
import type { KnownSourceCounts } from "@/lib/roadmap/homework-report-source";
import type { homeworkRewardReport } from "@/lib/roadmap/homework-rewards";

type FilterOption = { value: string; label: string };
type ReportProps = {
  en: boolean;
  days: 7 | 14 | 28 | 90;
  details?: boolean;
  period: HomeworkPeriod;
  observation: Pick<HomeworkObservation, "from" | "to"> | null;
  filter: HomeworkFilter;
  students: readonly FilterOption[];
  formats: readonly FilterOption[];
  modes: readonly FilterOption[];
  completion: ReturnType<typeof homeworkCompletion> | null;
  plans?: ReturnType<typeof homeworkPlanReturns>;
  sessions?: ReturnType<typeof homeworkShortSessions>;
  support?: ReturnType<typeof homeworkSupportCounts>;
  afterSupport?: ReturnType<typeof homeworkOutcomesAfterSupport>;
  comparison?: ReturnType<typeof compareHomeworkPeriods>;
  known?: KnownSourceCounts;
  reminders?: ReturnType<typeof homeworkReminderOutcomes>;
  trend?: readonly (HomeworkPeriod & { started: number; timely: number; total: number })[];
  rewards?: ReturnType<typeof homeworkRewardReport>;
};

export function HomeworkCompletionReport({
  en, details, days, period, observation, filter, students, formats, modes, completion, plans, sessions, support, afterSupport, comparison, known, reminders, trend, rewards,
}: ReportProps) {
  const language = (ru: string, english: string) => en ? english : ru;
  const noData = language("Нет данных", "No data");
  const number = new Intl.NumberFormat(en ? "en" : "ru", { maximumFractionDigits: 1 });
  const percent = new Intl.NumberFormat(en ? "en" : "ru", { style: "percent", maximumFractionDigits: 1 });
  const date = new Intl.DateTimeFormat(en ? "en-GB" : "ru-RU", { dateStyle: "medium", timeZone: "UTC" });
  const ratio = (count: number, total: number) => total ? `${count}/${total} · ${percent.format(homeworkRate(count, total)!)}` : noData;
  const shown = (count: number | null | undefined) => count != null ? number.format(count) : noData;
  const formatLabel = (format: string) => formats.find(option => option.value === format)?.label ?? format;
  const categories = [
    { value: "required", label: language("Обязательные", "Required") },
    { value: "recommended", label: language("Рекомендуемые", "Recommended") },
    { value: "optional", label: language("Добровольные", "Optional") },
  ];
  const options = (label: string, name: string, choices: readonly FilterOption[], selected?: string) =>
    <label className="min-w-0 text-sm">
      {label}<select name={name} defaultValue={selected ?? ""} className="input mt-1 w-full">
        <option value="">{language("Все", "All")}</option>
        {choices.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>;
  const metrics = (rows: readonly [string, string | number][]) =>
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">{rows.map(([label, value]) => <div key={label} className="min-w-0">
      <dt className="muted text-sm">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd>
    </div>)}</dl>;
  const section = (title: string, rows?: [string, string | number][]) =>
    <details className="border-t border-current/10 pt-3">
      <summary className="cursor-pointer font-semibold">{title}</summary>
      <div className="pt-3">{rows ? metrics(rows) : <p className="muted">{noData}</p>}</div>
    </details>;
  const interval = (from: number, to: number) => `${date.format(from)} – ${date.format(to)}`;
  const coverageStart = Math.max(period.from, observation?.from ?? Infinity);
  const coverageEnd = Math.min(period.to, observation?.to ?? -Infinity);

  return <section id="homework-completion" className="space-y-5">
    <h2 className="text-xl font-semibold">{language("Завершение домашних заданий", "Homework completion")}</h2>
    <form method="get" action="#homework-completion" className="grid grid-cols-2 gap-3 lg:grid-cols-3">
      <input type="hidden" name="view" value="report" />
      {details && <input type="hidden" name="details" value="1" />}
      <label className="min-w-0 text-sm">{language("Период", "Period")}
        <select name="days" defaultValue={days} className="input mt-1 w-full">
          {[7, 14, 28, 90].map(days => <option key={days} value={days}>
            {language(`Последние ${days} дней`, `Last ${days} days`)}
          </option>)}
        </select>
      </label>
      {options(language("Ученик", "Student"), "student", students, filter.studentId)}
      {options(language("Формат", "Format"), "p3Format", formats, filter.format)}
      {options(language("Категория", "Category"), "p3Category", categories, filter.category)}
      {options(language("Режим", "Mode"), "p3Mode", modes, filter.mode)}
      {options(language("Планирование", "Planning"), "p3Planned",
        [{ value: "yes", label: language("С планом", "Planned") }, { value: "no", label: language("Без плана", "Unplanned") }],
        filter.planned === undefined ? undefined : filter.planned ? "yes" : "no")}
      <div><button className="btn tinted sm" type="submit">{language("Показать", "Show")}</button></div>
    </form>
    <div className="space-y-1">
      <p className="font-semibold">{language("Выдачи с подтверждённой историей", "Assignments with verified history")} · {
        coverageStart < coverageEnd ? interval(coverageStart, coverageEnd) : noData}</p>
      {coverageStart < coverageEnd && <p className="muted text-sm">
        {language("Показатели охватывают выдачи с подтверждённой историей в этом интервале.",
          "Metrics cover assignments with verified history in this range.")}
      </p>}
    </div>
    {completion ? <>
      {metrics([
        [language("Начаты, ещё не завершены", "Started and still unfinished"), ratio(completion.progress.inProgress, completion.progress.total)],
        [language("К работе не приступили", "Work never started"), ratio(completion.progress.notStarted, completion.progress.total)],
        [language("Обязательная часть завершена", "Required work completed"), ratio(completion.progress.completed, completion.progress.total)],
        [language("Полностью заполнены среди выдач с известной полнотой", "Fully filled among assignments with known completeness"),
          ratio(completion.progress.full, completion.progress.total - completion.progress.unknownFullness)],
        [language("Завершены с пропусками", "Completed with blanks"), completion.progress.withSkips],
        [language("Завершены, полнота неизвестна", "Completed, completeness unknown"), completion.progress.unknownFullness],
        [language("Вернулись к работе, остававшейся незавершённой через сутки", "Returned to work still unfinished after one day"),
          ratio(completion.progress.returned, completion.progress.returnOpportunities)],
        [language("В срок среди начатых", "On time among started assignments"), ratio(completion.timely, completion.started)],
        [language("В срок среди всех со сроком", "On time among all due assignments"), ratio(completion.timely, completion.total)],
        [language("Без старта среди всех со сроком", "Not started among all due assignments"), ratio(completion.unstarted, completion.total)],
        [language("Учеников в расчёте по сроку", "Students in deadline calculation"), completion.students],
        [language("В срок и без пропусков", "On time with no blanks"), ratio(completion.timelyWithoutSkips, completion.timelyKnown)],
        [language("В срок с пропусками", "On time with blanks"), completion.timelyWithSkips],
        [language("В срок, полнота неизвестна", "On time, completeness unknown"), completion.timelyUnknown],
      ])}
      {section(language("Выдачи вне расчёта по сроку", "Assignments outside the deadline metric"), [
        [language("Только необязательные", "No required exercises"), completion.exclusions.optional],
        [language("Завершение не отслеживается", "Completion not tracked"), completion.exclusions.untracked],
        [language("Техническая блокировка", "Technical block"), completion.exclusions.blocked],
        [language("Отозваны", "Withdrawn"), completion.exclusions.withdrawn],
        [language("Недостаточная история", "Insufficient history"), completion.exclusions.unknownHistory],
        [language("Срок ещё не наступил", "Deadline not reached"), completion.future],
        [language("Срок не задан", "No deadline set"), completion.noDeadline.issues],
        [language("Без срока, завершены к следующему уроку", "No deadline, finished before the next lesson"),
          ratio(completion.noDeadline.finishedByNextLesson, completion.noDeadline.observedNextLesson)],
        [language("Без срока, завершены за 48 часов", "No deadline, finished within 48 hours"),
          ratio(completion.noDeadline.finished48h, completion.noDeadline.observed48h)],
      ])}
      {!!completion.accuracy.length && section(language("Правильность по формату и способу оценки", "Accuracy by format and scoring method"),
        completion.accuracy.map(({ format, rubric, correct, total }) => {
          return [`${formatLabel(format)} · ${rubric}`, ratio(correct, total)];
        }))}
    </> : <p className="muted">{noData}</p>}
    {section(language("Подтверждённые события", "Confirmed events"), known && [
      [language("Внешние напоминания по подтверждённой цели", "External reminders with a verified target"), shown(known.deliveredReminders)],
      [language("Ученики, получившие такие напоминания", "Students who received those reminders"), shown(known.remindedStudents)],
      [language("Действия в запланированное время", "Actions during planned time"), shown(known.actionsInPlan)],
      [language("Завершённые разборы запрошенной помощи", "Completed reviews of help requests"), shown(known.discussionsResolved)],
    ])}
    {section(language("Возвращение по плану", "Returning to a plan"), plans && [
      [language("Завершили раньше", "Finished early"), plans.early],
      [language("Действие в слот", "Action during the slot"), plans.inSlot],
      [language("Вернулись позже в течение 24 часов", "Returned later within 24 hours"), plans.later24h],
      [language("Без действия", "No action"), plans.noReturn],
      [language("Отменены", "Cancelled"), plans.cancelled],
      [language("Цель снята", "Target withdrawn"), plans.removed],
      [language("Неполное окно", "Incomplete window"), plans.incompleteWindow],
    ])}
    {section(language("Короткие подходы", "Short sessions"), sessions && [
      [language("С сохранением или проверкой", "Saved work or checked answers"), ratio(sessions.productive, sessions.eligible)],
      [language("Без подходящего действия", "No suitable action"), ratio(sessions.empty, sessions.shown)],
      [language("Обязательная часть завершена за 48 часов", "Required work finished within 48 hours"), ratio(sessions.completed48h, sessions.observed48h)],
      [language("Недостаточно данных о сессии", "Insufficient session data"), sessions.incomplete],
    ])}
    {section(language("Возвращение после напоминания", "Returning after a reminder"), reminders && [
      [language("Действие в течение 48 часов", "Action within 48 hours"), ratio(reminders.acted, reminders.eligible)],
      [language("Завершение в течение 48 часов", "Completion within 48 hours"), ratio(reminders.completed, reminders.eligible)],
      [language("Неполное наблюдение", "Incomplete observation"), reminders.unavailable],
    ])}
    {section(language("В срок среди начатых по неделям", "On time among started assignments by week"), trend?.length
      ? trend.map(week => [interval(week.from, week.to), ratio(week.timely, week.started)])
      : undefined)}
    {section(language("Поощрения за принятую доработку", "Rewards for accepted revisions"), rewards && [
      [language("Предложено", "Proposed"), rewards.proposed],
      [language("Подтверждено", "Confirmed"), rewards.confirmed],
      [language("Скрыто", "Hidden"), rewards.hidden],
      [language("Следующие сопоставимые выдачи", "Comparable assignments following a reward"), rewards.observedFollowing || noData],
      [language("В срок среди начатых после поощрения", "On time among started assignments after a reward"),
        ratio(rewards.timelyFollowing, rewards.startedFollowing)],
    ])}
    {section(language("Помощь, поддержка и нагрузка", "Help, support and workload"), support && [
      [language("Просьбы о помощи", "Help requests"), support.helpRequested],
      [language("Разобранные примеры", "Examples reviewed"), support.exampleReviewed],
      [language("Поощрение предложено", "Rewards proposed"), support.rewardProposed],
      [language("Поощрение подтверждено", "Rewards confirmed"), support.rewardConfirmed],
      [language("Предложение скрыто", "Reward suggestions hidden"), support.rewardHidden],
      [language("Следующие сопоставимые выдачи после поддержки", "Comparable assignments following support"), shown(afterSupport?.observed)],
      [language("После поддержки, в срок среди начатых", "On time among started assignments following support"),
        afterSupport ? ratio(afterSupport.timely, afterSupport.started) : noData],
      [language("Ошибки сохранения", "Save errors"), support.saveError],
      [language("Повторные события", "Duplicate events"), support.duplicates],
      [language("Напоминания запланированы", "Reminders scheduled"), support.reminderPlanned],
      [language("Напоминания отправлены", "Reminders sent"), support.reminderSent],
      [language("Напоминания отменены", "Reminders cancelled"), support.reminderCancelled],
      [language("Учеников получили напоминания", "Students receiving reminders"), support.remindedStudents],
      [language("Отправок на получателя в среднем", "Reminders per recipient on average"),
        shown(support.remindedStudents ? support.reminderSent / support.remindedStudents : null)],
      [language("Ручные действия преподавателя", "Manual teacher actions"), support.teacherAction],
      [language("Измеренное время преподавателя, мин", "Measured teacher time, min"),
        shown(support.teacherWorkMs === null ? null : support.teacherWorkMs / 60_000)],
    ])}
    <details className="border-t border-current/10 pt-3">
      <summary className="cursor-pointer font-semibold">{language("Сравнение полных периодов", "Comparison of complete periods")}</summary>
      <div className="space-y-3 pt-3">
        {comparison ? <>
          <p className="muted text-sm">{language("Выдачи сопоставлены по уровню, объёму, частоте уроков и календарному признаку. Динамика описательная.",
            "Assignments are matched by level, workload, lesson frequency and calendar category. Changes are descriptive.")}</p>
          {metrics([
            [language("Исходный период", "Baseline"), interval(comparison.beforePeriod.from, comparison.beforePeriod.to)],
            [language("Пилотный период", "Pilot period"), interval(comparison.afterPeriod.from, comparison.afterPeriod.to)],
            [language("Включено в пилоте", "Enabled in the pilot"), comparison.afterPeriod.variant],
            [language("В срок среди начатых до пилота", "On time among started assignments before the pilot"), ratio(comparison.before.timely, comparison.before.started)],
            [language("В срок среди начатых в пилоте", "On time among started assignments during the pilot"), ratio(comparison.after.timely, comparison.after.started)],
            [language("Изменение при той же структуре выдач, п. п.", "Change at baseline assignment mix, pp"), shown(comparison.percentagePoints)],
            [language("Улучшили результат", "Improved"), comparison.improved],
            [language("Без изменений", "Unchanged"), comparison.unchanged],
            [language("Снизили результат", "Worsened"), comparison.worsened],
            [language("Ученики с подтверждённой доступностью", "Students with verified access"), shown(comparison.uptake.eligible)],
            [language("Ученики с подтверждённым использованием", "Students with verified use"), shown(comparison.uptake.used)],
            [language("Выдачи без данных о доступности", "Assignments with unknown availability"), comparison.uptake.opportunityMissing],
            [language("Выдачи без сопоставимой пары до пилота", "Unmatched baseline assignments"), comparison.unavailableBefore],
            [language("Выдачи без сопоставимой пары в пилоте", "Unmatched pilot assignments"), comparison.unavailableAfter],
          ])}
          {!!comparison.strata.length && <ul className="space-y-3">
            {comparison.strata.map(stratum => {
              const { level, frequency, calendar, changed, formats } = stratum;
              return <li className="rounded-2xl bg-current/5 p-3" key={JSON.stringify([level, frequency, calendar, changed, formats])}>
                <p className="font-semibold">{level} · {frequency} · {calendar} · {
                  changed ? language("Состав менялся", "Workload changed") : language("Исходный состав", "Original workload")}</p>
                <p className="muted text-sm">{formats.map(formatLabel).join(", ")}</p>
                <p>{ratio(stratum.before.timely, stratum.before.started)} → {ratio(stratum.after.timely, stratum.after.started)}</p>
              </li>;
            })}
          </ul>}
        </> : <p className="muted">{noData}</p>}
      </div>
    </details>
  </section>;
}
