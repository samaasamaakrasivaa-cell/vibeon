import { PracticePrompt } from "@/components/student/PracticePrompt";
import { planSummaries } from "@/lib/study/planning";
import { MyTests } from "@/components/student/MyTests";
import { studentTests } from "@/lib/student/tests";
import Link from "next/link";
import { DashboardGreeting } from "@/components/DashboardGreeting";
import { Icon } from "@/components/Icon";
import { NotificationList } from "@/components/NotificationList";
import { NoteChecklist } from "@/components/student/NoteChecklist";
import { StudentPackRenewal } from "@/components/student/PackRenewal";
import { StudentHomeWeek } from "@/components/student/StudentHomeWeek";
import { StudentLessonCard } from "@/components/student/StudentLessonCard";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { greetingKey, hourIn } from "@/lib/greeting";
import { MyHomework } from "@/components/student/MyHomework";
import { homeworkTimeline } from "@/lib/homework";
import { currentStudentLesson, nextStudentLesson, studentLessonCallLink } from "@/lib/student/next-lesson";
import { learningAnswers, studentForm } from "@/lib/student/form";
import { isoDay, partsIn } from "@/lib/time";
import { Medal, StudentAvatar } from "@/components/awards/Medal";
import { AvatarNotice, CelebrateAwards } from "@/components/awards/StudentAwards";
import { StartTips, type Tip } from "@/components/student/StartTips";

export const dynamic = "force-dynamic";

/** «Обновления» ученика: следующий урок, домашка, заметки, слова на сегодня, лента событий. */
export default async function StudentHome({ searchParams }: { searchParams: Promise<{ d?: string }> }) {
  const { d } = await searchParams;
  const { t, lang } = await getT();
  const me = await requireUser("STUDENT");
  const s = await db.student.findUnique({ where: { userId: me.id } });
  const tz = me.timezone;
  const now = new Date();
  const [current, next, last, hws, practice, dueWords, notifications, wordsTotal, tests] = await Promise.all([
    s ? currentStudentLesson(me.id, now) : null,
    s ? nextStudentLesson(me.id, now) : null,
    s ? db.lessonInstance.findFirst({ where: { studentId: s.id, status: "DONE" }, orderBy: { startsAt: "desc" }, include: { template: true } }) : null,
    s ? homeworkTimeline({ studentId: s.id }) : [],
    s ? db.wordPractice.findUnique({ where: { studentId_day: { studentId: s.id, day: isoDay(now, tz) } } }) : null,
    s ? db.word.count({ where: { studentId: s.id, level: { lt: 4 }, OR: [{ nextReviewAt: null }, { nextReviewAt: { lte: now } }] } }) : 0,
    db.notification.findMany({ where: { userId: me.id,kind:{not:"hw_retired"} }, orderBy: { createdAt: "desc" }, take: 15 }),
    s ? db.word.count({ where: { studentId: s.id } }) : 0,
    s ? studentTests(s.id, true) : { assigned: [], completed: [] },
  ]);
  const plans = await planSummaries(me.id, hws);
  const notices = notifications.filter(n => !n.dedupe?.startsWith("study:hwp_") ||
    plans.some(p => p.status === "open" && p.optIn && n.dedupe === `study:${p.slotId}:${p.version}`));
  const taking = tests.assigned.find(test => test.category === "placement");
  const taken = tests.completed.find(test => test.category === "placement");
  const testLink = taking?.start;
  const resultLink = taken?.result;
  const pendingTests = [...tests.assigned, ...tests.completed.filter(test => test.revision || test.state === "submitted")]
    .sort((a, b) => Number(b.revision === "open") - Number(a.revision === "open") || b.at.getTime() - a.at.getTime());
  const latest = tests.completed.find(test => test.result && !test.revision);
  const loc = lang === "ru" ? "ru-RU" : "en-GB";
  const nextLessonDate = next?.startsAt.toLocaleDateString(loc, { day: "numeric", month: "long", timeZone: tz });
  // «С чего начать» — новичку, пока не закрыл: что уже сделано, отмечаем галочкой
  const tips: Tip[] | null = s && !s.tipsDoneAt ? await (async () => {
    const [slot, route] = await Promise.all([
      db.studySlot.findFirst({ where: { studentId: s.id }, select: { id: true } }),
      db.roadmap.findFirst({ where: { studentId: s.id }, orderBy: { createdAt: "desc" }, select: { approvedAt: true } }),
    ]);
    const formDone = Object.values(learningAnswers(s.form)).some((answer) => answer.length > 0);
    const testDone = !testLink && (!!taken);
    const steps: Tip[] = [
      { key: "form", icon: "pencil", title: t("tips.formT"), text: t("tips.form"), href: "/student/profile#questionnaire", cta: t(formDone ? "tips.formEdit" : "tips.formGo"), done: formDone, keepLink: true },
      { key: "tg", icon: "telegram", title: t("tips.tgT"), text: t("tips.tg"), href: "/student/profile#notify", cta: t("tips.tgGo") },
      {
        key: "test", icon: "target", title: t("tips.testsT"),
        text: t(testDone ? "tips.testsDone" : "tips.testsAssigned"),
        href: testLink ?? resultLink ?? undefined,
        cta: t(testDone ? "pl.cardSee" : taking?.state === "active" ? "pl.continue" : "pl.start"),
        done: testDone, locked: testLink || testDone ? undefined : t("tips.testsLocked"), keepLink: true,
      },
      { key: "schedule", icon: "cal", title: t("tips.schedT"), text: t("tips.sched"), href: "/student/schedule", cta: t("tips.schedGo"), done: !!slot, keepLink: true },
      { key: "route", icon: "mountain", title: t("tips.routeT"), text: t("tips.route"), href: "/student/route", cta: t("tips.routeGo"), done: !!route?.approvedAt, locked: route?.approvedAt ? undefined : t("tips.routeLocked"), keepLink: true },
    ];
    return steps.filter(({ key }) => !me.telegramChatId || key !== "tg");
  })() : null;
  // статусы: титулы, выведенные учителем на главный экран (главный — под именем, корона на аватарке); новые — праздничным окном
  const [mains, fresh] = s ? await Promise.all([
    db.award.findMany({ where: { studentId: s.id, kind: "title", onMain: true, OR: [{ until: null }, { until: { gt: now } }] }, orderBy: [{ pinned: "desc" }, { createdAt: "desc" }] }),
    db.award.findMany({ where: { studentId: s.id, seenAt: null, createdAt: { gt: new Date(now.getTime() - 30 * 864e5) } }, orderBy: { createdAt: "asc" } }),
  ]) : [[], []];
  const pinned = mains.find((a) => a.pinned) ?? null;
  const others = mains.filter((a) => a !== pinned);
  const goal = s?.wordGoal ?? 15;
  const done = Math.min(goal, practice?.count ?? 0);
  const shownLesson = current ?? next;
  const callLink = shownLesson ? await studentLessonCallLink(me.id, shownLesson.id) : null;
  const homeworkForLesson = hws.find((item) => item.lesson.id === shownLesson?.id);
  const pendingHomework = hws.find((h) => h.essential.remaining>0);
  const homeworkPending = homeworkForLesson?.essential.remaining;
  const needsWordGoal = studentForm(s?.form).wordGoalConfigured === false;
  const wordTime = s?.wordDays.includes(partsIn(now, tz).dow) ? s.remindAt : null;
  const allDone = !pendingTests.length && !homeworkPending && !pendingHomework && !hws.some(h=>h.essential.blocked || h.optional.remaining || h.skipped) && done >= goal && wordsTotal > 0;
  const ago = (d: Date) => { const m = Math.round((now.getTime() - d.getTime()) / 60000); return m < 60 ? t("nt.minAgo", { n: Math.max(1, m) }) : m < 1440 ? t("nt.hAgo", { n: Math.round(m / 60) }) : d.toLocaleDateString(loc, { day: "numeric", month: "long", timeZone: tz }); };

  const wordTrainingToday = !needsWordGoal && wordsTotal > 0 && wordTime !== null;
  const wordGoalReached = done >= goal;
  const wordsCard = (
    <section className="student-home-task student-home-words" aria-labelledby="student-words-title">
      <header className="student-home-task-head">
        <span className="student-home-task-icon" aria-hidden="true"><Icon name="cards" /></span>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 id="student-words-title">{t(!needsWordGoal && wordsTotal > 0 ? "st.wordPractice" : "nav.words")}</h3>
          {wordTrainingToday && <span className="small muted">{t("st.wordPracticeAt", { time: wordTime })}</span>}
        </div>
      </header>
      {needsWordGoal ? <Link href="/student/words?goal=1" className="btn primary"><Icon name="target" size="sm" />{t("tips.wordsT")}</Link> :
          wordsTotal === 0 ? <Link href="/student/words?tab=list" className="btn secondary">{t("st.openDictionary")}</Link> :
          <Link href={dueWords ? "/student/words?train=today" : "/student/words?train=all"} className="btn primary"><Icon name="cards" size="sm" />{t(dueWords ? "st.startTraining" : "st.reviewWords")}</Link>}
      {needsWordGoal || wordsTotal === 0 ? <p className="student-home-task-body m-0 muted">{t(needsWordGoal ? "tips.words" : "st.noWordsYet")}</p> : (
        <div className="student-home-task-body student-home-word-goal" data-goal-reached={wordGoalReached || undefined}>
          <div className="student-home-word-line">
            <b id="student-words-goal">{t("wd.goalToday")} · {t("tk.words", { n: goal })}</b>
            <span className="small">{t("st.doneOf", { n: done, total: goal })}</span>
          </div>
          <span className="hwbar block" role="progressbar" aria-labelledby="student-words-goal" aria-valuemin={0} aria-valuemax={goal} aria-valuenow={done}><i style={{ width: `${(done / goal) * 100}%` }} /></span>
          <div className="student-home-word-line small">
            {wordGoalReached ? <strong className="student-home-word-success"><Icon name="check" size="sm" />{t("st.wordsDone")}</strong> : <strong>{t("wd.left", { n: goal - done })}</strong>}
            <span className="muted">{dueWords ? t("st.due", { n: dueWords }) : t("st.noWordsDue")}</span>
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div className="page student-home-page">
      {s?.status === "ACTIVE" && process.env.SESSION_PRACTICE !== "off" && <PracticePrompt lang={lang} />}
      {tips && <StartTips tips={tips} />}
      <section className="card student-home-main">
        {s?.avatarNotice && <AvatarNotice id={s.id} avatar={s.avatar} />}
        <DashboardGreeting greeting={t(greetingKey(hourIn(tz)))} name={me.name} lang={lang} tz={tz}
          avatar={mains.length > 0 && s ? (
            <Link href="/student/profile#avatar" className="stgreet-av" aria-label={t("av.title")}>
              <StudentAvatar id={s.id} avatar={s.avatar} size={104} crown={!!pinned} />
            </Link>
          ) : null}>
          {pinned && (
            <span className="awmainline" tabIndex={0}>
              <Medal icon={pinned.icon} color={pinned.color} size={34} />
              <b>{pinned.name}</b>
              <span className="awtip" role="tooltip">{pinned.why && <span>{pinned.why}</span>}<Link href="/student/progress?tab=awards">{t("aw.allMine")} →</Link></span>
            </span>
          )}
          {others.length > 0 && (
            <div className="awothers">
              {others.map((a) => (
                <span key={a.id} className="awchip" tabIndex={0}>
                  <Medal icon={a.icon} color={a.color} size={22} />{a.name}
                  <span className="awtip" role="tooltip">{a.why && <span>{a.why}</span>}<Link href="/student/progress?tab=awards">{t("aw.allMine")} →</Link></span>
                </span>
              ))}
            </div>
          )}
        </DashboardGreeting>

        <div className="mt-5">
          <StudentLessonCard lesson={shownLesson} current={!!current} callLink={callLink} otherPending={hws.some(h=>h.lesson.id !== shownLesson?.id && (h.essential.remaining > 0 || h.optional.remaining > 0))} homework={homeworkForLesson && {...homeworkForLesson,...homeworkForLesson.essential,needsRevision:homeworkForLesson.actions.some(s=>s.priority==="essential" && s.phase==="revision")}} tz={tz} now={now} />
          {s && <StudentHomeWeek studentId={s.id} day={d} tz={tz} now={now} hasWordGoal={!needsWordGoal} shownLessonId={shownLesson?.id} />}
        </div>
      </section>

      <div className="grid study-columns">
        <MyHomework plans={plans} items={hws} en={lang === "en"} tz={tz} />
        <MyTests pending={pendingTests} latest={latest} tz={tz} nextDate={nextLessonDate} />
      </div>
      {wordsCard}
      {s?.payType === "PACK" && <StudentPackRenewal userId={me.id} timezone={tz} language={lang} />}

      {last && (last.studentNote || last.note) && (
        <div className="grid gap-3 md:grid-cols-2">
          {last.studentNote && <NoteChecklist lessonId={last.id} title={t("st.myNotes")} text={last.studentNote} />}
          {last.note && <details className="small muted"><summary className="cursor-pointer">{t("st.teacherNotes")}</summary><p className="whitespace-pre-line [overflow-wrap:anywhere]">{last.note}</p></details>}
        </div>
      )}
      {allDone && <div className="alert ok">🎉 {t("st.allDone")}</div>}

      {fresh.length > 0 && <CelebrateAwards items={fresh.map((a) => ({ id: a.id, kind: a.kind, name: a.name, why: a.why, icon: a.icon, color: a.color, until: a.until ? a.until.toLocaleDateString(loc, { day: "numeric", month: "long", timeZone: tz }) : null }))} />}
      <section className="card">
        <NotificationList items={notices.map((n) => ({ id: n.id, homework: ["homework","hw_due","homework_reminder"].includes(n.kind), title: n.title, when: ago(n.createdAt), unread: !n.readAt, done: !!n.doneAt, link: n.link, action: n.action }))} />
      </section>
    </div>
  );
}
