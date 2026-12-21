import { HomeworkReport } from "@/components/teacher/HomeworkReport";
import type { HomeworkReportQuery } from "@/components/roadmap/HomeworkReportSection";
import { describeAction, homeworkUrl } from "@/lib/homework-progress";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import { StudentsSearch } from "@/components/teacher/StudentsSearch";
import { AnswerBox } from "@/components/teacher/AnswerBox";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { homeworkHistoryForReview, homeworkPendingReview } from "@/lib/homework";
import { checkpointStatus } from "@/lib/checkpoints/definition";
import { reviewCounts, reviewQuestionWhere, reviewTestCount, reviewTestPage, type ReviewQuestionTab, type ReviewTestTab } from "@/lib/review-counts";
import { initials } from "@/lib/invite";

export const metadata = { title: "На проверку" };
export const dynamic = "force-dynamic";

type Kind = "hw" | "tests" | "questions";
const PAGE_SIZE = 24;
const testTabs: ReviewTestTab[] = ["review", "revision", "assigned", "checked"];
const questionTabs: ReviewQuestionTab[] = ["new", "answered", "ai"];

/** «На проверку»: всё, что ждёт взгляда учителя, — три раздела (домашка, тесты, вопросы учеников).
 *  У каждого раздела свои статусы; поиск — по ученикам внутри открытого раздела. */
export default async function ToReview({ searchParams }: { searchParams: Promise<HomeworkReportQuery & { days?: string; student?: string; tab?: string; q?: string; kind?: string; page?: string; view?: string; details?: string }> }) {
  const { t, lang } = await getT();
  const me = await requireUser("TEACHER");
  const sp = await searchParams;
  const kind: Kind = sp.kind === "tests" ? "tests" : sp.kind === "questions" ? "questions" : "hw";
  const q = (sp.q ?? "").trim().toLowerCase();
  const loc = lang === "ru" ? "ru-RU" : "en-GB";
  const when = (d: Date | null) => (d ? d.toLocaleString(loc, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: me.timezone }) : "—");
  const ago = (d: Date) => { const m = Math.round((Date.now() - d.getTime()) / 60000); return m < 60 ? t("nt.minAgo", { n: Math.max(1, m) }) : m < 1440 ? t("nt.hAgo", { n: Math.round(m / 60) }) : d.toLocaleDateString(loc, { day: "numeric", month: "short" }); };
  const nameOf = (s?: { name: string; lastName: string | null } | null) => [s?.name, s?.lastName].filter(Boolean).join(" ");
  const match = (s?: { name: string; lastName: string | null } | null) => !q || nameOf(s).toLowerCase().includes(q);

  if (kind === "hw" && (sp.view === "report" || sp.days || sp.student !== undefined)) {
    const students = await db.student.findMany({
      where: { teacherId: me.id, status: "ACTIVE" }, orderBy: { name: "asc" },
      select: { id: true, name: true, lastName: true, userId: true },
    });
    return <div className="page">
      <Link href="/teacher/homework" className="alink mb-3 inline-block">{lang === "en" ? "Back to review" : "Обратно к проверке"}</Link>
      <HomeworkReport students={students} period={sp.days} student={sp.student}
        teacherId={me.id} query={sp} en={lang === "en"} details={sp.details === "1"} />
    </div>;
  }

  const counts = await reviewCounts(me.id);
  const tab = kind === "tests" ? testTabs.find((key) => key === sp.tab) ?? "review"
    : kind === "questions" ? questionTabs.find((key) => key === sp.tab) ?? "new"
      : ["blocked", "notdone", "revision", "checked", "all", "none"].includes(sp.tab ?? "") ? sp.tab! : "review";
  const matchedIds = q && kind !== "hw"
    ? (await db.student.findMany({
      where: { teacherId: me.id }, select: { id: true, name: true, lastName: true },
    })).filter(match).map((student) => student.id)
    : undefined;
  const search = matchedIds ? { studentId: { in: matchedIds } } : {};
  const [history, pending, students, assigned, checked, revising, answered, ai] = await Promise.all([
    kind === "hw" ? homeworkHistoryForReview(me.id) : [],
    kind === "hw" ? homeworkPendingReview(me.id) : [],
    kind === "hw" ? db.student.findMany({ where: { teacherId: me.id, status: "ACTIVE" }, orderBy: { name: "asc" } }) : [],
    kind === "tests" ? reviewTestCount(me.id, "assigned") : 0,
    kind === "tests" ? reviewTestCount(me.id, "checked") : 0,
    kind === "tests" ? reviewTestCount(me.id, "revision") : 0,
    kind === "questions" ? db.question.count({ where: reviewQuestionWhere(me.id, "answered") }) : 0,
    kind === "questions" ? db.question.count({ where: reviewQuestionWhere(me.id, "ai") }) : 0,
  ]);
  const hasHomework = new Set(history.map((h) => h.lesson.studentId));
  const noHw = students.filter((s) => !hasHomework.has(s.id));
  const incomplete = history.filter((h) => h.actions.some(a => a.priority==="essential" && a.phase !== "revision"));
  const checkedHomework = history.filter((h) => h.state === "checked" || h.essentialReady && !h.needs);
  const revision = history.filter((h) => h.needsRevision);
  const blocked = history.filter(h => h.blocked.length);
  const hw = { blocked, all: history, revision, review: pending, notdone: incomplete, checked: checkedHomework };
  const filters: Record<Kind, [string, string, number][]> = {
    hw: [["review", lang === "ru" ? "Ждут моей проверки" : "Awaiting my review", counts.hw], ["revision", t("cls.hwHistoryRevision"), revision.length], ["notdone", lang === "ru" ? "Не завершено" : "Unfinished", incomplete.length], ["blocked", lang === "ru" ? "Проверить задание" : "Check exercise", blocked.length], ["checked", t("hwT.checked"), checkedHomework.length], ["all", lang === "ru" ? "Все" : "All", history.length], ["none", t("hwT.none"), noHw.length]],
    tests: [["review", t("rv.f.passed"), counts.tests], ["revision", lang === "ru" ? "На доработке" : "In revision", revising], ["assigned", t("rv.f.assigned"), assigned], ["checked", t("hwT.checked"), checked]],
    questions: [["new", t("qs.new"), counts.questions], ["answered", t("qs.answered"), answered], ["ai", t("qs.askedAi"), ai]],
  };
  const questionWhere = kind === "questions" ? { ...reviewQuestionWhere(me.id, tab as ReviewQuestionTab), ...search } : undefined;
  const hwList = (hw[tab as keyof typeof hw] ?? pending).filter((h) => match(h.lesson.student));
  const noHwMatches = noHw.filter(match);
  const unfiltered = filters[kind].find(([key]) => key === tab)?.[2] ?? 0;
  const totalRows = kind === "hw" ? (tab === "none" ? noHwMatches.length : hwList.length)
    : !q ? unfiltered
      : kind === "tests" ? await reviewTestCount(me.id, tab as ReviewTestTab, matchedIds) : await db.question.count({ where: questionWhere });
  const pages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
  const requested = Number(sp.page);
  const page = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, pages) : 1;
  const offset = (page - 1) * PAGE_SIZE;
  const noHwPage = noHwMatches.slice(offset, offset + PAGE_SIZE);
  const [tests, questions, lastLessons] = await Promise.all([
    kind === "tests" ? reviewTestPage(me.id, tab as ReviewTestTab, offset, PAGE_SIZE, matchedIds) : [],
    questionWhere ? db.question.findMany({
      where: questionWhere, skip: offset, take: PAGE_SIZE, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { student: { select: { name: true, lastName: true } }, task: { select: { title: true } } },
    }) : [],
    kind === "hw" && tab === "none" && noHwPage.length ? db.student.findMany({
      where: { id: { in: noHwPage.map((s) => s.id) }, teacherId: me.id },
      select: { id: true, lessons: {
        where: { teacherId: me.id, status: "DONE" }, take: 1, orderBy: [{ startsAt: "desc" }, { id: "desc" }],
        select: { id: true, startsAt: true, template: { select: { title: true } } },
      } },
    }) : [],
  ]);
  const lastDone = new Map(lastLessons.map((s) => [s.id, s.lessons[0]]));
  const waiting: Record<Kind, number> = { hw: counts.hw, tests: counts.tests, questions: counts.questions };
  const href = (k: Kind, tb?: string, n?: number) => `?${new URLSearchParams({
    kind: k, ...(tb ? { tab: tb } : {}), ...(q ? { q } : {}), ...(n && n > 1 ? { page: String(n) } : {}),
  }).toString()}`;
  const sections: [Kind, Parameters<typeof Icon>[0]["name"], string, string][] = [
    ["hw", "inbox", t("nav.homework"), t("rv.hwSub")],
    ["tests", "target", t("hwT.tests"), t("rv.testsSub")],
    ["questions", "qmark", t("nav.questions"), t("rv.qSub")],
  ];

  const empty = (msg: string) => <div className="rv-empty"><span><Icon name={q ? "search" : "check"} /></span><b>{q ? t("rv.noMatches") : msg}</b></div>;

  return (
    <div className="page">
      <div className="mb-5">
        <h1>{t("nav.toReview")}</h1>
        <p className="muted mt-1 mb-0">{counts.total ? t("rv.lead", { n: counts.total }) : t("rv.leadDone")}</p>
      </div>

      {/* три раздела — крупные карточки, как в «Финансах»: что внутри и сколько ждёт */}
      <div className="rv-sections" role="tablist">
        {sections.map(([k, ic, title, sub]) => (
          <Link key={k} href={href(k)} role="tab" aria-selected={kind === k} className={`rv-sec ${kind === k ? "on" : ""}`} title={`${title} — ${sub}`}>
            <span className={`rv-ico ${k}`}><Icon name={ic} /></span>
            <span className="grow min-w-0"><b className="block">{title}</b><small className="block truncate" title={sub}>{sub}</small></span>
            {waiting[k] > 0 ? <span className="rv-badge">{waiting[k]}</span> : <span className="rv-zero"><Icon name="check" size="sm" /></span>}
          </Link>
        ))}
      </div>

      {kind === "hw" && <Link className="btn secondary mb-4" href="/teacher/homework?view=report" prefetch={false}>
        {lang === "en" ? "Homework report" : "Выполнение домашки"}
      </Link>}
      {/* статусы — только у открытого раздела; поиск — по ученикам этого раздела */}
      <div className="rv-bar">
        <nav className="seg" aria-label={sections.find((s) => s[0] === kind)![2]}>
          {filters[kind].map(([k, label, n]) => (
            <Link key={k} href={href(kind, k)} aria-current={tab === k ? "page" : undefined} title={`${label} · ${n}`}>{label}<span className="rv-n">{n}</span></Link>
          ))}
        </nav>
        <StudentsSearch placeholder={t("rv.search")} resetPage />
      </div>

      {kind === "hw" && (tab === "none" ? (
        noHwPage.length === 0 ? empty(t("rv.allHaveHw")) : (
          <div className="grid-3">
            {noHwPage.map((s) => {
              const last = lastDone.get(s.id);
              return (
                <div key={s.id} className="scard">
                  <span className="avatar lg">{initials(s.name, s.lastName)}</span>
                  <Link href={`/teacher/students/${s.id}`} className="grow min-w-0"><b className="block truncate">{nameOf(s)}</b><span className="block truncate">{last ? t("hwT.lastLesson", { t: last.template?.title ?? last.startsAt.toLocaleDateString(loc, { day: "numeric", month: "long", timeZone: me.timezone }) }) : t("hwT.noHwSub")}</span></Link>
                  {last && <Link href={`/class/${last.id}?addhw=1`} className="hwplus" title={t("hwT.add")} aria-label={t("hwT.add")}><Icon name="plus" size="sm" /></Link>}
                </div>
              );
            })}
          </div>
        )
      ) : (() => {
        const list = hwList.slice(offset, offset + PAGE_SIZE);
        return list.length === 0 ? empty(tab === "review" ? t("rv.hwNone") : t("hwT.empty")) : (
          <div className="grid-3">
            {list.map((h) => {
              const classHref = homeworkUrl(h.lesson.id,tab === "blocked" ? h.blocked[0] : tab === "revision" ? h.actions.find(s=>s.phase==="revision") : tab==="notdone" ? h.actions[0] : undefined);
              const pendingWritingHref = h.pendingWritingTaskId ? `/homework/${h.lesson.id}?edit=${h.pendingWritingTaskId}` : null;
              return <div key={h.lesson.id} className="hwcard">
                <div className="flex gap-3">
                  <span className="avatar lg">{initials(h.lesson.student?.name, h.lesson.student?.lastName)}</span>
                  <div className="min-w-0">
                    <b className="block">{nameOf(h.lesson.student)}</b>
                    <span className="small muted block">{h.title} · {when(h.lesson.startsAt)}</span>
                    {h.lastAt && <span className="small text-text3 block">
                      {lang === "ru" ? "Обновлено" : "Updated"} · {when(h.lastAt)}
                    </span>}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  {!!h.essential.total && <><span className="hwbar"><i style={{ width: `${h.essential.total ? (h.essential.done / h.essential.total) * 100 : 0}%` }} /></span>
                  <span className="small font-semibold">{h.essential.done}/{h.essential.total}</span></>}
                  {!h.total && !h.blocked.length && <span className="small">{h.words ? t("stl.hwPractice") : t("stl.hwMaterials")}</span>}
                  <Link href={classHref} className={`btn sm ${h.state === "review" ? "primary" : "secondary"}`}>{t("prof.open")}</Link>
                </div>
                {!!h.blocked.length && <Link className="alink small" href={homeworkUrl(h.lesson.id,h.blocked[0])}>
                  {lang === "ru" ? "Проверить задание · строка " : "Check exercise · line "}{h.blocked[0].line}</Link>}
                {!!h.optional.total && <span className="small">{lang==="ru"?"Практика по желанию":"Optional practice"} · {h.optional.done}/{h.optional.total}</span>}
                {!!h.essential.remaining && <span className="small">{lang==="ru"?"Ученику осталось":"Student has left"} · {h.essential.remaining} · {describeAction(h.actions[0],lang==="en")[0]}</span>}
                {h.steps.some(s=>s.help) && <span className="pill violet self-start">{lang==="ru"?"Ученик просит разобрать":"Help requested"}</span>}
                {h.needsRevision && <span className="pill orange self-start">{t("cls.hwHistoryRevision")} · {h.returnedIds.length}</span>}
                {h.essential.remaining > h.returnedIds.length && <span className="pill blue self-start">{t("hwT.partialN", { n: h.essential.done, total: h.essential.total })}</span>}
                {h.timeMs >= 60_000 && <span className="small muted self-start">⏱ {t("cls.hwTime", { t: h.timeMs < 3600e3 ? `${Math.round(h.timeMs / 60000)} мин` : `${Math.floor(h.timeMs / 3600e3)} ч ${String(Math.round((h.timeMs % 3600e3) / 60000)).padStart(2, "0")} мин` })}</span>}
                {h.needs > 0 && (pendingWritingHref
                  ? <Link href={pendingWritingHref} className="pill orange self-start hover:underline">{t("hwT.needs", { n: h.needs })}</Link>
                  : <span className="pill orange self-start">{t("hwT.needs", { n: h.needs })}</span>)}
              </div>;
            })}
          </div>
        );
      })())}

      {kind === "tests" && (() => {
        return tests.length === 0 ? empty(tab === "review" ? t("rv.testsNone") : t("hwT.empty")) : (
          <div className="grid-3">
            {tests.map((x) => {
              const checkpoint = x.kind === "checkpoint";
              const title = checkpoint ? t("st.checkpointTitle") : x.track === "teen" ? "Placement test Teens" : "Placement test";
              const href = tab === "assigned" ? `/teacher/students/${x.studentId}?tab=${checkpoint ? "tests" : "roadmap"}` :
                `/teacher/placement/${checkpoint ? "checkpoints/" : ""}${x.id}`;
              return <div key={`${x.kind}:${x.id}`} className="hwcard">
                <div className="flex gap-3">
                  <span className="avatar lg">{initials(x.name, x.lastName)}</span>
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <b className="block">{nameOf(x)}</b>
                    <span className="small muted">{title} · {x.submittedAt ? t("hwT.sent", { d: when(x.submittedAt) }) : t("hwT.testGiven", { d: when(x.assignedAt) })}</span>
                    {x.topic && <span className="small block">{x.topic}</span>}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="grow small muted">{tab === "review" ? checkpoint
                    ? x.status === checkpointStatus.done
                      ? lang === "ru" ? "Новый ответ после доработки" : "Revised answer to review"
                      : lang === "ru" ? "Завершите проверку кнопкой «Утвердить и опубликовать»" : "Finish with “Approve and publish”"
                    : lang === "ru" ? `Для завершения проверки нажмите «${t("pl.approveFinal")}»` : `To finish reviewing, select “${t("pl.approveFinal")}”`
                    : tab === "revision" ? lang === "ru" ? "Ждём исправления от ученика" : "Waiting for the student’s revision"
                    : checkpoint ? t(tab === "checked" ? "stl.reviewed" : "stl.assigned") :
                    x.status === "reviewed" ? <b className="lvlsm">{x.level ?? "—"}</b> : x.status === "submitted" ? t("hwT.testDone") : x.status === "active" ? t("hwT.testActive") : t("hwT.testNew")}</span>
                  <Link href={href} className={`btn sm ${tab === "review" ? "primary" : "secondary"}`}>{tab === "review" ? t("hwT.check") : t("prof.open")}</Link>
                </div>
              </div>;
            })}
          </div>
        );
      })()}

      {kind === "questions" && (() => {
        const list = questions;
        return list.length === 0 ? empty(tab === "new" ? t("rv.qNone") : t("qs.none")) : (
          <section className="list">
            {list.map((x) => (
              <div key={x.id} className="qrow">
                <span className="avatar lg">{initials(x.student.name, x.student.lastName)}</span>
                <div className="grow">
                  <div className="flex flex-wrap items-baseline justify-between gap-2"><b>{nameOf(x.student)}</b><span className="small text-text3">{ago(x.createdAt)}</span></div>
                  {(x.context || x.task) && <div className="small muted">{x.context ?? x.task?.title}</div>}
                  <p className="mt-1 mb-0">{x.text}</p>
                  {x.aiAnswer && <div className="aianswer mt-2"><b className="small">{t("ai.says")}</b><p className="m-0 mt-1">{x.aiAnswer}</p></div>}
                  {x.teacherAnswer && <div className="alert ok mt-2">{x.teacherAnswer}</div>}
                  {!x.answeredAt && <div className="mt-2"><AnswerBox id={x.id} /></div>}
                </div>
              </div>
            ))}
          </section>
        );
      })()}
      {pages > 1 && (
        <nav className="flex flex-wrap items-center justify-center gap-3 mt-5" aria-label={t("rv.pages")}>
          {page > 1 && <Link className="btn secondary sm" href={href(kind, tab, page - 1)}>{t("common.back")}</Link>}
          <span className="small muted">{t("rv.page", { page, pages })}</span>
          {page < pages && <Link className="btn secondary sm" href={href(kind, tab, page + 1)}>{t("rv.nextPage")}</Link>}
        </nav>
      )}
    </div>
  );
}
