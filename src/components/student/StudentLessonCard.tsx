import { homeworkUrl, type StepInfo } from "@/lib/homework-progress";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import { LessonCountdown } from "@/components/LessonCountdown";
import { getT } from "@/lib/i18n/server";
import { hhmm, isoDay } from "@/lib/time";
import type { nextStudentLesson } from "@/lib/student/next-lesson";

type Lesson = NonNullable<Awaited<ReturnType<typeof nextStudentLesson>>>;
type Homework = { optional?:{total:number;done:number}; actions?: StepInfo[]; remaining: number; total: number; needs: number; needsRevision: boolean };

export async function StudentLessonCard({ lesson, current, callLink, homework, otherPending, tz, now }: {
  lesson: Lesson | null;
  current: boolean;
  callLink: string | null;
  homework?: Homework;
  otherPending?: boolean;
  tz: string;
  now: Date;
}) {
  const { t, lang } = await getT();
  if (!lesson) {
    return (
      <section className="student-lesson-card" aria-labelledby="student-lesson-title">
        <h3 id="student-lesson-title" className="student-lesson-heading">{t("st.yourNextLesson")}</h3>
        <div className="student-lesson-empty">
          <p className="muted m-0">{t("st.noNext")}</p>
        </div>
      </section>
    );
  }

  const start = lesson.startsAt;
  const end = new Date(start.getTime() + lesson.durationMin * 60_000);
  const date = isoDay(start, tz);
  const en = lang === "en";
  const calendar = new Intl.DateTimeFormat(en ? "en-GB" : "ru-RU", {
    weekday: "long", day: "numeric", month: "long", timeZone: tz,
  }).format(start);
  const weekday = new Intl.DateTimeFormat(en ? "en-GB" : "ru-RU", { weekday: "long", timeZone: tz }).format(start);
  const compact = new Intl.DateTimeFormat(en ? "en-GB" : "ru-RU", {
    weekday: "short", day: "numeric", month: "long", timeZone: tz,
  }).formatToParts(start);
  const part = (type: Intl.DateTimeFormatPartTypes) => compact.find(item => item.type === type)?.value;
  const shortMonth = new Intl.DateTimeFormat(en ? "en-GB" : "ru-RU", { month: "short", timeZone: tz }).format(start);
  const [hours, minutes] = hhmm(start, tz).split(":");
  const description = [lesson.template?.unit.course.title, lesson.group?.title].filter(Boolean).join(" · ");
  const needsWork = homework && (homework.remaining > 0 || homework.needsRevision);

  const progress = homework && homework.total > 0
    ? en ? `${homework.total - homework.remaining} of ${homework.total} done` : `Выполнено ${homework.total - homework.remaining} из ${homework.total}`
    : "";
  const detail = homework && homework.total > 0 && (homework.remaining
    ? en ? `${homework.remaining} left` : `Осталось ${homework.remaining}`
    : homework.needs ? en ? "In review" : "На проверке" : "");

  return (
    <section aria-labelledby="student-lesson-title">
      <h3 id="student-lesson-title" className="student-lesson-heading">{t(current ? "st.yourCurrentLesson" : "st.yourNextLesson")}</h3>
      <div className="tl student-lesson-grid" data-student-lesson-status={current ? "ACTIVE" : "PLANNED"}>
        <div className="student-lesson-time">
          <time className="lesson-calendar" dateTime={date} aria-label={calendar}>
            <span>{weekday}<b>{part("day")} {part("month")}</b></span>
            <span className="lesson-short-date">{part("weekday")}<b>{part("day")} {shortMonth}</b></span>
          </time>
          <time className="lesson-start" dateTime={start.toISOString()}>{hours}<span>:</span>{minutes}</time>
          <time className="lesson-end" dateTime={end.toISOString()}>{en ? "until" : "до"} {hhmm(end, tz)}</time>
        </div>
        <div className="lesson-topic">
          <h4>{lesson.template?.title || t("st.weekTeacherLesson")}</h4>
          {description && <span className="small muted">{description}</span>}
          {!current && <LessonCountdown startsAt={start.getTime()} initialNow={now.getTime()} variant="student" compact />}
        </div>
        <div className="tl-act">
          <Link href={`/class/${lesson.id}`} prefetch={false} className="btn primary"><Icon name="class" size="sm" />{t("dash.openClass")}</Link>
          {callLink ? <a data-join-call href={callLink} className="btn" target="_blank" rel="noreferrer"><Icon name="video" size="sm" />{en ? "Join call" : "Войти в звонок"}</a> :
            <span className="small muted">{t("st.noCallLink")}</span>}
          <div className="tl-quick">
            <Link href="/student/messages" className="btn plain sm" title={t("st.requestInChat")}>{t("sch.move")}</Link>
            <Link href="/student/messages" className="btn plain sm" title={t("st.requestInChat")}>{en ? "Cancel" : "Отменить"}</Link>
          </div>
        </div>
        <div className="lesson-prep">
          {homework ? <Link className="btn lesson-homework" href={homeworkUrl(lesson.id,homework.actions?.[0])} prefetch={false}>
            <Icon name="home" />
            <span>
              {!needsWork ? t("st.openHomework") : en ? "Do your homework" : "Выполнить домашку"}
              {!!homework.optional?.total && <small>{en?"Optional practice":"Практика по желанию"} · {homework.optional.done}/{homework.optional.total}</small>}
              {progress && <small>{progress}{detail && ` · ${detail}`}</small>}
            </span>
            <Icon name="right" size="sm" />
          </Link> : !otherPending && <span className="small muted">{t("st.homeworkNotAssigned")} <Link href="/student/messages" className="alink">{t("st.askHomework")}</Link></span>}
          {otherPending && <Link className="alink" href="#my-homework">{en ? "Unfinished homework from other lessons" : "Незавершённая домашка по другим урокам"}</Link>}
        </div>
        {lesson.note && <details className="lesson-message">
          <summary><Icon name="msg" size="sm" />{en ? "From your teacher" : "Комментарий преподавателя"}<Icon name="right" size="sm" /></summary>
          <p>{lesson.note}</p>
        </details>}
      </div>
    </section>
  );
}
