import Link from "next/link";
import { notFound } from "next/navigation";
import { LessonAnalysisActions } from "@/components/teacher/LessonAnalysisActions";
import { requireUser } from "@/lib/auth/session";
import { getLang } from "@/lib/i18n/server";
import { analysisPending, lessonAnalysisSummary, LESSON_OBSERVATION_MAX, teacherLessonAnalysis } from "@/lib/lessons/analysis";
import { approveAnalysisAction, generateAnalysisAction, saveObservationAction } from "@/lib/lessons/analysis-actions";

export default async function TeacherLessonAnalysis({ params }: { params: Promise<{ id: string }> }) {
  const teacher = await requireUser("TEACHER");
  const { id } = await params;
  const [view, lang] = await Promise.all([teacherLessonAnalysis(id, teacher.id), getLang()]);
  if (!view) notFound();
  const { lesson, tasks, report, observation, span, participants } = view;
  const ru = lang === "ru";
  const locale = ru ? "ru-RU" : "en-GB";
  const date = lesson.startsAt.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: teacher.timezone });
  const pending = !!report && analysisPending(report);
  const clock = (value: Date) => value.toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: teacher.timezone });
  const storedHasWork = !!report?.tasks.some((task) => task.period !== "homework" && (task.correct + task.incorrect + task.recorded > 0 || task.teacherMarked));
  const liveHasWork = tasks.some((task) => task.period !== "homework" && (task.correct + task.incorrect + task.recorded > 0 || task.teacherMarked));
  const summary = report?.summary && (report.state !== "draft" || storedHasWork || !liveHasWork)
    ? report.summary
    : lessonAnalysisSummary(tasks, observation?.note ?? "", span, teacher.timezone, ru ? "ru" : "en");

  return (
    <div className="page flex flex-col gap-4" style={{ maxWidth: 820 }}>
      <Link href="/teacher" className="small">{ru ? "← На главную" : "← Dashboard"}</Link>
      <div>
        <h1 className="m-0">{ru ? "Анализ урока" : "Lesson analysis"}</h1>
        <p className="muted m-0">{[lesson.student?.name, lesson.student?.lastName].filter(Boolean).join(" ")} · {date}</p>
      </div>
      {participants.length > 1 && <nav className="flex flex-wrap gap-2" aria-label={ru ? "Ученики группы" : "Group students"}>
        {participants.map((row) => <Link key={row.id} href={`/teacher/lesson-analysis/${row.id}`} aria-current={row.id === id ? "page" : undefined}
          className={`btn sm ${row.id === id ? "primary" : "secondary"}`}>
          {[row.student?.name, row.student?.lastName].filter(Boolean).join(" ")}
        </Link>)}
      </nav>}
      <section className="card flex flex-col gap-2">
        <h2 className="m-0">{ru ? "Как это работает" : "How this works"}</h2>
        <ol className="m-0 flex flex-col gap-2 pl-5">
          <li>{span.homeworkFrom
            ? (ru ? `Домашняя работа между уроками: что ученик сделал на платформе после прошлого занятия и до этого. Период: ${clock(span.homeworkFrom)} — ${clock(span.lessonStart)}.` : `Homework between lessons: platform work after the previous lesson and before this one. Period: ${clock(span.homeworkFrom)} — ${clock(span.lessonStart)}.`)
            : (ru ? "Домашняя работа между уроками не берётся: прошлого занятия нет." : "Homework between lessons is skipped: there is no earlier lesson.")}</li>
          <li>{ru
            ? `Работа на этом уроке, ${clock(span.lessonStart)} — ${clock(span.lessonEnd)}: сохранённые ответы этого занятия и то, что ученик делал на платформе в это время. По каждой теме видно, сколько верно, сколько ошибок и держится ли тема.`
            : `Work in this lesson, ${clock(span.lessonStart)} — ${clock(span.lessonEnd)}: answers saved on this lesson and platform work during that time. Each topic shows correct answers, mistakes and whether it is holding.`}</li>
          <li>{ru
            ? "Ваше наблюдение. «Сгенерировать анализ» собирает темы, динамику и ваши замечания отдельными пунктами. Черновик можно запустить ещё раз. Текст правится и утверждается. Позже по утверждённым разборам собираются контрольные задания."
            : "Your observation. Generate analysis turns topics, the trend and your remarks into separate points. A draft can be generated again. Edit the text, then approve it. Approved analyses can later build review tasks."}</li>
        </ol>
      </section>
      <LessonAnalysisActions key={`${id}:${summary}`} lessonId={id} state={report?.state ?? null} pending={pending}
        observation={observation} observationMax={LESSON_OBSERVATION_MAX} summary={summary} lang={lang}
        saveObservation={saveObservationAction.bind(null, id)} generate={generateAnalysisAction.bind(null, id, view.canCallAi)}
        approvePrivate={approveAnalysisAction.bind(null, id, false)} publish={approveAnalysisAction.bind(null, id, true)} />
      {pending && <Link href={`/teacher/lesson-analysis/${id}`} prefetch={false} className="small">{ru ? "Обновить отчёт" : "Refresh report"}</Link>}
    </div>
  );
}
