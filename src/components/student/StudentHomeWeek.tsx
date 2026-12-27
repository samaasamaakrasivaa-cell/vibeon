import Link from "next/link";
import { DashboardWeek } from "@/components/DashboardWeek";
import { dashboardWeekWindow } from "@/lib/dashboard-week";
import { Icon } from "@/components/Icon";
import type { IconName } from "@/components/icon-paths";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { studyWeek } from "@/lib/study/data";
import { KIND } from "@/lib/study/kinds";
import { addDaysIso, dayStart, hhmm, isoDay, minutesOfDay, mondayOf, weekRange } from "@/lib/time";

type WeekEvent = {
  key: string;
  title: string;
  icon: IconName;
  startMin: number;
  time: string;
  dateTime: string;
  href: string;
  action: string;
};

export async function StudentHomeWeek({ studentId, tz, now, day, hasWordGoal, shownLessonId }: {
  studentId: string;
  tz: string;
  now: Date;
  day?: string;
  hasWordGoal: boolean;
  shownLessonId?: string;
}) {
  const { t, lang } = await getT();
  const today = isoDay(now, tz);
  const { start, selected: requested } = dashboardWeekWindow(today, day, true);
  const otherWeek = start !== today;
  const dayHref = (date: string) => `?d=${date}#student-week`;
  const days = Array.from({ length: 7 }, (_, index) => addDaysIso(start, index));
  const events = new Map(days.map((date) => [date, [] as WeekEvent[]]));
  const mondays = new Set(days.map(mondayOf));
  const [lessons, weeks] = await Promise.all([
    db.lessonInstance.findMany({
      where: {
        studentId,
        startsAt: { gte: dayStart(start, tz), lt: dayStart(addDaysIso(start, 7), tz) },
        status: { in: ["PLANNED", "DONE"] },
      },
      select: { id: true, startsAt: true, isTrial: true, template: { select: { title: true, recipients: { where: { studentId }, select: { studentId: true } } } } },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    }),
    Promise.all([...mondays].map((monday) => studyWeek(studentId, tz, monday, lang))),
  ]);

  for (const lesson of lessons) {
    events.get(isoDay(lesson.startsAt, tz))?.push({
      key: `lesson:${lesson.id}`,
      title: lesson.template?.recipients.length ? lesson.template.title : t(lesson.isTrial ? "sch.trial" : "st.weekTeacherLesson"),
      icon: "class",
      startMin: minutesOfDay(lesson.startsAt, tz),
      time: hhmm(lesson.startsAt, tz),
      dateTime: lesson.startsAt.toISOString(),
      href: `/class/${lesson.id}`,
      action: t("dash.openClass"),
    });
  }
  for (const { occ } of weeks) {
    for (const slot of occ) {
      const words = slot.kind === "words";
      if (words && slot.slotId === null) {
        if (slot.iso < today ? slot.status !== "done" : !hasWordGoal || slot.iso === today) continue;
      }
      const time = `${String(Math.floor(slot.startMin / 60)).padStart(2, "0")}:${String(slot.startMin % 60).padStart(2, "0")}`;
      events.get(slot.iso)?.push({
        key: slot.key,
        title: slot.title ?? t(`st.k.${slot.kind}`),
        icon: KIND[slot.kind].icon,
        startMin: slot.startMin,
        time,
        dateTime: `${slot.iso}T${time}`,
        href: words ? "/student/words" : `/student/schedule?w=${mondayOf(slot.iso)}`,
        action: t(words ? "nav.words" : "nav.schedule"),
      });
    }
  }

  const hasExtras = days.some(date => (events.get(date)?.length ?? 0) > 1);
  const selected = !day ? days.find(date => events.get(date)?.some(event => event.key === `lesson:${shownLessonId}`)) ?? today : requested;
  const selectedEvents = events.get(selected) ?? [];
  const otherEvents = selectedEvents.filter((event) => event.key !== `lesson:${shownLessonId}`).sort((a, b) => a.startMin - b.startMin);
  const locale = lang === "ru" ? "ru-RU" : "en-GB";
  const plural = new Intl.PluralRules(locale);
  const eventCount = (n: number) => {
    const form = plural.select(n);
    return t(form === "one" ? "st.weekEventsOne" : form === "few" ? "st.weekEventsFew" : "st.weekEvents", { n });
  };
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
  const longDate = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const calendarDate = (date: string) => new Date(`${date}T12:00:00Z`);

  return (
    <section id="student-week" className="mt-6 min-w-0" aria-labelledby="student-week-title">
      <DashboardWeek
        titleId="student-week-title"
        title={otherWeek ? weekRange(start, tz, locale) : lang === "ru" ? "Ближайшие 7 дней" : "Next 7 days"}
        scheduleHref={`/student/schedule?w=${mondayOf(selected)}`}
        previousHref={dayHref(addDaysIso(start, -7))}
        nextHref={dayHref(addDaysIso(start, 7))}
        todayHref={otherWeek ? dayHref(today) : undefined}
      >
        {days.map((date) => {
          const list = events.get(date) ?? [];
          const first = list.find(event => event.key.startsWith("lesson:")) ?? list[0];
          return (
            <Link key={date} href={dayHref(date)} scroll={false} aria-current={date === selected ? "date" : undefined}
              aria-label={longDate.format(calendarDate(date)) + " · " + eventCount(list.length) + (first ? " · " + first.time : "")}
              className={`daytile ${date === selected ? "on" : first ? "busy" : ""}`}>
              <time dateTime={date} className="small" title={longDate.format(calendarDate(date))}>
                {weekday.format(calendarDate(date))} <b>{Number(date.slice(-2))}</b>
              </time>
              <span className="small font-semibold">{first?.time ?? "—"}</span>
              {hasExtras && <span className="week-extra" aria-hidden="true">{list.length > 1 ? `+${list.length - 1}` : ""}</span>}
            </Link>
          );
        })}
      </DashboardWeek>
      {(otherEvents.length > 0 || (!!day && selectedEvents.length === 0)) && (
        <div className="mt-4">
          <h4 className="mb-2 mt-0 capitalize">{selected === today ? t("dash.today") : longDate.format(calendarDate(selected))}</h4>
          {otherEvents.length > 0 ? (
            <ul className="m-0 grid list-none gap-2 p-0">
              {otherEvents.map((event) => (
                <li key={event.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-surface2 px-3 py-2">
                  <time dateTime={event.dateTime} className="font-semibold tabular-nums">{event.time}</time>
                  <Icon name={event.icon} size="sm" />
                  <span className="min-w-0 flex-1 break-words">{event.title}</span>
                  <Link href={event.href} prefetch={false} className="btn secondary sm">{event.action}</Link>
                </li>
              ))}
            </ul>
          ) : <p className="small muted m-0">{t("st.weekNoEvents")}</p>}
        </div>
      )}
    </section>
  );
}
