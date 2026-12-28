import { PracticeFrequency } from "@/components/teacher/PracticeFrequency";
import { practiceMode, type PracticeMode } from "@/lib/study/practice-frequency";
import { savePracticeFrequency } from "@/lib/teacher/practice-frequency";
import { CheckpointProgress, StudentTesting } from "@/components/checkpoints/StudentTesting";
import { teacherVocabularyStats } from "@/lib/teacher/vocabulary-stats";
import { VocabularyStatsCard } from "@/components/teacher/VocabularyStatsCard";
import { ProgressStats } from "@/components/student/ProgressStats";
import { AccountDynamics } from "@/components/roadmap/TestPack";
import { accountStats } from "@/lib/roadmap/pack";
import { StudyTab } from "@/components/student/StudyTab";
import { levelsOf } from "@/lib/teacher/levels";
import { packHistory, renewalCandidates } from "@/lib/billing/pack-history";
import { isRenewal, renewalTerms } from "@/lib/billing/renewal-details";
import { packEndsAt } from "@/lib/teacher/pack";
import { PaidPackEdit } from "@/components/finance/PaidPackEdit";
import { confirmedPack } from "@/lib/billing/paid-pack";
import { InvoiceEdit } from "@/components/finance/FinanceParts";
import Link from "next/link";
import { AwardsCard } from "@/components/awards/AwardsCard";
import { momentsFor } from "@/lib/teacher/moments";
import { getCatalog } from "@/lib/awards/catalog-db";
import { TeacherAvatar } from "@/components/awards/TeacherAvatar";
import { studentChose } from "@/lib/awards/actions";
import { translateTemplates } from "@/lib/awards/translate";
import { isOwner } from "@/lib/placement/bank";
import { StudentMoments } from "@/components/teacher/StudentMoments";
import { guessGender } from "@/lib/student/gender";
import { Medal, StudentAvatar } from "@/components/awards/Medal";
import { notFound } from "next/navigation";
import { Icon } from "@/components/Icon";
import { payable, payStateOf } from "@/lib/billing/lesson-pay";
import { DeleteStudent, FeedbackForm, PaymentCard, PrivateNote, ProfileActions, TgAsk } from "@/components/teacher/ProfileParts";
import { InlineAbout, InlineContacts, type InlineData } from "@/components/teacher/InlineProfile";
import { LinkMaker, ShareLink } from "@/components/teacher/InviteForm";
import { accessLinkAction, renewInviteAction } from "@/lib/auth/actions";
import { teacherApprovals, teacherTestResult } from "@/lib/placement/teacher-approvals";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { buildMessage, initials, inviteUrl } from "@/lib/invite";
import { GOALS, SINCE, SKILLS } from "@/lib/onboarding";
import { rub, syncSchedule } from "@/lib/teacher/data";
import { earnings, packageRates } from "@/lib/billing/earnings";
import { addDaysIso, dayStart, hhmm, isoDay, TIMEZONES } from "@/lib/time";
import { RoadmapEditor } from "@/components/roadmap/RoadmapEditor";
import { editorData } from "@/lib/roadmap/progress";
import { lessonCheckpointFocus } from "@/lib/lessons/analysis";
import { focusDetails } from "@/lib/lessons/observation-focus";

export const metadata = { title: "Анкета ученика" };

const TABS = ["profile", "tests", "progress", "roadmap", "study", "feedback", "history"] as const;

type Form = { phone?: string; birthday?: string | null; goals?: string[]; otherGoal?: string; about?: string; since?: string; easy?: string[]; hard?: string[]; problem?: string; filledAt?: string };

export default async function StudentProfile({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; give?: string; gn?: string; w?: string }> }) {
  const sp = await searchParams; // give / gn — подсказанная награда (из «Событий учеников» или блока «Вместе»)
  const { t, lang } = await getT();
  const me = await requireUser("TEACHER");
  const { id } = await params;
  const tab = (TABS as readonly string[]).includes((await searchParams).tab ?? "") ? (await searchParams).tab! : "profile";
  await syncSchedule(me.id);

  const s = await db.student.findUnique({
    where: { id },
    include: {
      packs: { orderBy: [{ startsAt: "desc" }, { id: "desc" }] },
      invoices: { orderBy: { createdAt: "desc" } },
      awards: { orderBy: { createdAt: "desc" } },
      invites: { orderBy: { createdAt: "desc" }, take: 1 },
      lessons: { orderBy: { startsAt: "desc" } },
    },
  });
  if (!s || s.teacherId !== me.id) notFound();
  async function updatePracticeMode(studentId:string, mode:PracticeMode) {
    "use server";
    return savePracticeFrequency(await requireUser("TEACHER"), studentId, mode);
  }
  const practiceAccount = tab === "progress" && s.status === "ACTIVE" && s.userId && process.env.SESSION_PRACTICE !== "off"
    ? await db.user.findUnique({ where:{ id:s.userId }, select:{ notify:true } }) : null;
  const vocabulary = tab === "progress" ? await teacherVocabularyStats(me.id, s.id) : null;
  // подключён ли Telegram-бот: у ученика — после входа на платформу и нажатия «Подключить Telegram», у плательщика — по ссылке из оплаты
  const lvMap = await levelsOf([s]);
  const tgUser = s.userId ? await db.user.findUnique({ where: { id: s.userId }, select: { telegramChatId: true, lastSeenAt: true, timezone: true } }) : null;
  // «был(а) в сети»: последнее действие ученика — учёт активности, а до него (и для давних визитов) — вход, ответы в заданиях,
  // сообщения, тест, прочитанные уведомления
  const lastSeen = s.userId ? await (async () => {
    const uid = s.userId!;
    const [ses, ans, msg, pl, nt] = await Promise.all([
      db.session.findFirst({ where: { userId: uid }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
      db.answer.findFirst({ where: { studentId: s.id }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
      db.message.findFirst({ where: { senderId: uid }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
      db.placementAttempt.findFirst({ where: { studentId: s.id, status: { not: "new" } }, orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
      db.notification.findFirst({ where: { userId: uid, readAt: { not: null } }, orderBy: { readAt: "desc" }, select: { readAt: true } }),
    ]);
    const all = [tgUser?.lastSeenAt, ses?.createdAt, ans?.updatedAt, msg?.createdAt, pl?.updatedAt, nt?.readAt].filter(Boolean) as Date[];
    return all.length ? new Date(Math.max(...all.map((d) => d.getTime()))) : null;
  })() : null;
  // активность ученика: «был(а) в сети…» и активные минуты за последние 7 дней (только действия, не фоновая вкладка)
  const days7 = Array.from({ length: 7 }, (_, i) => addDaysIso(isoDay(new Date(), me.timezone), i - 6));
  const act = s.userId ? await db.activityDay.findMany({ where: { userId: s.userId, day: { in: days7 } } }) : [];
  const actBy = new Map(act.map((a) => [a.day, a]));
  const seenAgo = (d: Date) => {
    const m = Math.round((Date.now() - d.getTime()) / 60000);
    if (m < 3) return t("prof.seenNow");
    if (m < 60) return t("prof.seenMin", { n: m });
    if (m < 24 * 60 && isoDay(d, me.timezone) === isoDay(new Date(), me.timezone)) return t("prof.seenH", { n: Math.round(m / 60) });
    if (isoDay(d, me.timezone) === addDaysIso(isoDay(new Date(), me.timezone), -1)) return t("prof.seenYesterday", { t: hhmm(d, me.timezone) });
    return t("prof.seenDate", { d: d.toLocaleDateString(lang === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "short", timeZone: me.timezone }) });
  };
  const fmtMin = (n: number) => (n >= 60 ? t("prof.hMin", { h: Math.floor(n / 60), m: n % 60 }) : t("prof.min", { n }));
  // последний пройденный тест — кнопкой в шапке анкеты, чтобы не искать в «Курсах»
  const lastAttempt = await db.placementAttempt.findFirst({ where: { studentId: s.id, status: { in: ["submitted", "reviewed"] } }, orderBy: { submittedAt: "desc" }, select: { id: true, status: true, level: true } });
  const lastTest = lastAttempt && { id: lastAttempt.id, ...teacherTestResult(lastAttempt, await teacherApprovals(me.id)) };

  const tz = me.timezone;
  const loc = lang === "ru" ? "ru-RU" : "en-GB";
  const form = (s.form ?? {}) as Form;
  const fullName = [s.name, s.lastName].filter(Boolean).join(" ");
  const now = new Date();
  // главный титул (действующий) — плашкой у имени и короной на аватарке
  // пол не указан — подставляем по имени (учитель может поменять в «Об ученике» → «Изменить»)
  if (!s.gender) { const g = guessGender(s.name); if (g) { await db.student.update({ where: { id: s.id }, data: { gender: g } }); s.gender = g; } }
  const myMoments = await momentsFor(me.id, me.timezone, s.id);
  // свои статусы: у кого нет второго языка — ИИ переведёт в фоне (появится при следующем открытии)
  const tpls = await db.awardTemplate.findMany({ where: { teacherId: me.id }, orderBy: { updatedAt: "desc" } });
  if (tpls.some((x) => !x.nameRu || !x.nameEn)) void translateTemplates(me.id);
  const pinnedTitle = s.awards.find((a) => a.kind === "title" && a.pinned && a.onMain && (!a.until || a.until > new Date())) ?? null;
  const dateFmt = (d: Date, o: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" }) => d.toLocaleDateString(loc, { ...o, timeZone: tz });
  const [currentPack, ...olderPacks] = packHistory(s.packs, s.lessons, s.invoices);
  const corrected = new Set(s.invoices.flatMap(i => {
    const source = i.status === "PAID" && i.paidAt && renewalTerms(i)?.correctedFrom;
    return source ? [source] : [];
  }));
  const openPack = s.invoices.find(i => i.kind === "pack" && (i.status === "SENT" || i.status === "PROOF_SENT"));
  const paidPackInvoice = s.packs[0]?.invoiceId ? s.invoices.find(i => i.id === s.packs[0].invoiceId) : undefined;
  const finished = currentPack && s.packs.every(p => p.lessonsLeft <= 0);
  const outstanding = finished && tab === "profile" && s.payType === "PACK" && !openPack
    ? await renewalCandidates(db, s.id, me.id, currentPack.pack) : [];
  const lessonLabel = (l: { startsAt: Date; status: string }) =>
    `${dateFmt(l.startsAt, { day: "numeric", month: "short" })}, ${hhmm(l.startsAt, tz)}${l.status === "MISSED" ? " · " + t("sch.st.missed") : ""}`;

  const tr = (list: [string, string][], v: string) => (lang === "en" ? (list.find((x) => x[0] === v)?.[1] ?? v) : v);

  const held = s.lessons.filter((l) => l.status === "DONE");
  const next = [...s.lessons].reverse().find((l) => l.status === "PLANNED" && l.startsAt > now);
  const monthStart = dayStart(isoDay(now, me.timezone).slice(0, 7) + "-01", me.timezone);
  const priceOf = earnings(await packageRates(db, me.id, s.lessons));
  const earned = (l: typeof s.lessons[number]) => l.startsAt <= now ? priceOf({ ...l, student: s }) : 0;
  const earnedMonth = s.lessons.filter((l) => l.startsAt >= monthStart).reduce((a, l) => a + earned(l), 0);
  const earnedTotal = s.lessons.reduce((a, l) => a + earned(l), 0);
  const pastLessons = s.lessons.filter((l) => l.startsAt <= now);
  const cancelled = pastLessons.filter((l) => l.status === "CANCELLED").length;
  const since = s.startedAt ?? s.createdAt;
  const months = Math.max(0, Math.floor((now.getTime() - since.getTime()) / (30.44 * 864e5)));
  const inv = s.invites[0];
  const meName = [me.name, me.lastName].filter(Boolean).join(" ");
  const inviteValid = s.status === "INVITED" && inv && !inv.usedAt && inv.expiresAt > now;

  const tabLabel: Record<string, string> = {
    profile: t("prof.tab.profile"), tests: lang === "ru" ? "Тестирование и срезы" : "Tests and checkpoints", progress: t("nav.progress"), roadmap: t("prof.tab.roadmap"), study: t("prof.tab.study"), feedback: t("prof.tab.feedback"), history: t("prof.tab.history"),
  };
  const st: Record<string, [string, string]> = {
    PLANNED: ["blue", t("sch.st.planned")], DONE: ["green", t("sch.st.done")], MISSED: ["red", t("sch.st.missed")], CANCELLED: ["orange", t("sch.st.cancelled")],
  };
  const val = (v?: string | null) => v || "—";
  const courses = await db.course.findMany({ where: { teacherId: me.id }, orderBy: { order: "asc" }, select: { id: true, title: true } });
  const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "");
  const inline: InlineData = {
    id: s.id, email: s.email ?? "", phone: form.phone ?? "", telegram: s.telegram ?? "", vk: (form as { vk?: string }).vk ?? "", socials: (form as { socials?: string[] }).socials ?? ((form as { vk?: string }).vk ? [(form as { vk?: string }).vk!] : []), timezone: s.timezone, callLink: s.callLink ?? "",
    courseId: s.courseId ?? courses.find((c) => c.title.trim().toLowerCase() === (s.course ?? "").trim().toLowerCase())?.id ?? "", courseText: s.course ?? "", level: s.level ?? "", interests: s.interests ?? "",
    birthday: ymd(s.birthday) || (form.birthday ?? ""), examGoal: s.examGoal ?? "", startedAt: ymd(s.startedAt ?? s.createdAt), source: s.source ?? "", gender: s.gender ?? "",
  };

  return (
    <div className={tab === "tests" ? "page test-overview-page" : "page"}>
      <Link href="/teacher/students" className="mb-4 inline-flex items-center gap-1 text-[14px] font-semibold text-accent"><Icon name="chevl" size="sm" />{t("nav.students")}</Link>
      {/* шапка анкеты: аватар на одной линии с именем; под именем — уровни и статус, ниже — связь (Telegram ученика и плательщика) */}
      <div className="prof-hd mb-5">
        <div className="prof-av"><TeacherAvatar id={s.id} avatar={s.avatar} crown={!!pinnedTitle} locked={await studentChose(s)} /></div>
        <h1 className="prof-name">{fullName}</h1>
          <div className="prof-pills text-text2">
            {/* уровни: по анкете, сейчас (тест / срез), цель; курс */}
            {pinnedTitle && <span className="pill awpill" title={pinnedTitle.why ?? undefined}><Medal icon={pinnedTitle.icon} color={pinnedTitle.color} size={18} />{pinnedTitle.name}</span>}
            {(() => { const L = lvMap.get(s.id); return L ? (<>
              {L.course && <span className="pill grey"><Icon name="book" size="sm" />{L.course}</span>}
              {L.quest && <span className="pill grey">{t("prof.lvQuest", { l: L.quest })}</span>}
              {L.now && <span className="pill blue">{t("prof.lvNow", { l: L.now })}</span>}
              {L.goal && <span className="pill violet">{t("prof.lvGoal", { l: L.goal })}</span>}
            </>) : null; })()}
            {s.status === "INVITED" && <span className="pill orange">{t("prof.invited")}</span>}
            {s.status === "ARCHIVED" && <span className="pill grey">{t("stu.archived")}</span>}
            {/* статус: приглашён и ещё не заходил / был в сети — как в мессенджерах */}
            {!s.userId ? <span className="pill orange" title={t("prof.invitedHint")}>{s.invites[0] ? t("prof.invitedOn", { d: dateFmt(s.invites[0].createdAt, { day: "numeric", month: "short" }) }) : t("prof.notOnPlatform")}</span>
              : <span className={`pill ${lastSeen && Date.now() - lastSeen.getTime() < 3 * 60000 ? "green" : "grey"}`}>{lastSeen ? seenAgo(lastSeen) : t("prof.registered")}</span>}
            {lastTest && <Link href={`/teacher/placement/${lastTest.id}`} className={`pill ${lastTest.status === "submitted" ? "orange" : "violet"}`}><Icon name="target" size="sm" />{lastTest.status === "submitted" ? t("prof.testToReview") : `${t("prof.testResult")}${lastTest.level ? ` · ${lastTest.level}` : ""}`}</Link>}
          </div>
          <div className="prof-tg">
            {tgUser?.telegramChatId || !s.userId ? <span className={`tgchip ${tgUser?.telegramChatId ? "on" : ""}`} title={t("prof.tgHint")}><span className="tgchip-ic"><Icon name="telegram" size="sm" /></span>{t(tgUser?.telegramChatId ? "prof.tgOn" : "prof.tgOff")}</span> : <TgAsk id={s.id} />}
            {(s.payerName || s.payerChatId) && <span className={`tgchip ${s.payerChatId ? "on" : ""}`}><span className="tgchip-ic"><Icon name="telegram" size="sm" /></span>{t(s.payerChatId ? "prof.payerTgOn" : "prof.payerTgOff")}</span>}
          </div>
        <div className="prof-acts">
        <ProfileActions
          p={{
            id: s.id, name: s.name, lastName: s.lastName ?? "", email: s.email ?? "", phone: form.phone ?? "", telegram: s.telegram ?? "",
            timezone: s.timezone, callLink: s.callLink ?? "", course: s.course ?? "", level: s.level ?? "", interests: s.interests ?? "",
            examGoal: s.examGoal ?? "", source: s.source ?? "", birthday: s.birthday ? s.birthday.toISOString().slice(0, 10) : (form.birthday ?? ""),
            startedAt: s.startedAt ? s.startedAt.toISOString().slice(0, 10) : "", archived: s.status === "ARCHIVED",
          }}
        />
        </div>
      </div>

      {s.status === "INVITED" && !s.userId && (
        <div className="alert ok mb-5">
          <p className="mt-0 mb-3">{inviteValid ? t("prof.inviteWaiting") : t("inviteT.expired")}</p>
          {inviteValid
            ? <ShareLink link={inviteUrl(inv.token)} msg={await buildMessage(me.id, "invite", lang, { name: s.name, teacher: meName, link: inviteUrl(inv.token) })} kind="invite" vars={{ name: s.name, teacher: meName }} />
            : <LinkMaker label={t("inviteT.renew")} make={renewInviteAction.bind(null, s.id)} kind="invite" vars={{ name: s.name, teacher: meName }} />}
        </div>
      )}
      {s.userId && (
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <LinkMaker label={t("inviteT.access")} hint={t("inviteT.accessHint")} icon="lock" make={accessLinkAction.bind(null, s.id)} kind="access" vars={{ name: s.name, teacher: meName }} />
        </div>
      )}

      <nav className="tabsbar lg mb-6">
        {TABS.map((k) => (
          <Link key={k} href={`/teacher/students/${s.id}?tab=${k}`} aria-current={tab === k ? "page" : undefined}>{tabLabel[k]}</Link>
        ))}
      </nav>

      {tab === "profile" && (
        <div className="profgrid">
          <div>
            <InlineContacts d={inline} />
            <InlineAbout d={inline} courses={courses} />
            {form.filledAt && (
              <section className="card sm">
                <p className="cardtitle">{t("prof.startForm")} · {dateFmt(new Date(form.filledAt), { day: "numeric", month: "long" })}</p>
                <div className="goalq">
                  <span className="small muted">{t("prof.goalBy")}</span>
                  <b>{[...(form.goals ?? []).map((g) => tr(GOALS, g)), form.otherGoal].filter(Boolean).join("; ") || "—"}</b>
                </div>
                <dl className="kv">
                  <dt>{t("prof.since")}</dt><dd>{form.since ? tr(SINCE, form.since) : "—"}</dd>
                  <dt>{t("prof.easy")}</dt><dd>{(form.easy ?? []).map((x) => tr(SKILLS, x)).join(", ") || "—"}</dd>
                  <dt>{t("prof.hard")}</dt><dd>{(form.hard ?? []).map((x) => tr(SKILLS, x)).join(", ") || "—"}</dd>
                  <dt>{t("prof.problem")}</dt><dd>{val(form.problem)}</dd>
                  <dt>{t("prof.aboutSelf")}</dt><dd>{val(form.about)}</dd>
                </dl>
              </section>
            )}
            <PrivateNote key={`${me.id}:${s.id}`} ownerId={me.id} id={s.id} initial={s.privateNote ?? ""} notes={(s.privateNotes as Record<string, string>) ?? {}} />
          </div>
          <div>
            <PaymentCard
              earnedMonth={rub(earnedMonth, lang)}
              p={{
                id: s.id, payType: s.payType, billRule: s.billRule ?? "", remindEveryDays: s.remindEveryDays, price: s.price,
                packPrices: (s.packPrices as { n: number; price: number }[]) ?? [], payerName: s.payerName ?? "", payerContact: s.payerContact ?? "",
                pack: s.packs[0] ? {
                  id: s.packs[0].id, left: s.packs[0].lessonsLeft, total: s.packs[0].lessonsTotal, price: s.packs[0].price, purchased: !!currentPack.paidAt, since: dateFmt(currentPack.paidAt ?? s.packs[0].startsAt, { day: "numeric", month: "short" }),
                  frozen: s.packs[0].frozenUntil && s.packs[0].frozenUntil > now ? dateFmt(s.packs[0].frozenUntil, { day: "numeric", month: "short" }) : null,
                  invoiceId: paidPackInvoice && confirmedPack(paidPackInvoice) ? paidPackInvoice.id : null,
                  ends: await packEndsAt(s.id, s.packs[0].lessonsLeft, s.packs[0].frozenUntil).then((d) => (d ? dateFmt(d, { day: "numeric", month: "short" }) : null)),
                  used: currentPack.used.map(l => ({ id: l.id, date: lessonLabel(l), missed: l.status === "MISSED" })),
                  completedAt: currentPack.finished ? dateFmt(currentPack.finished, { day: "numeric", month: "short", year: "numeric" }) : undefined,
                  incomplete: !currentPack.complete,
                  finished,
                  outstanding: outstanding.map(lessonLabel),
                  open: openPack ? { id: openPack.id, reported: openPack.status === "PROOF_SENT", editable: isRenewal(openPack) && openPack.status === "SENT" } : undefined,
                  history: olderPacks.map(row => ({ id: row.pack.id, date: dateFmt(row.pack.startsAt), dates: row.used.map(lessonLabel), complete: row.complete })),
                } : null,
                today: isoDay(now, tz),
                // последние проведённые уроки и их оплата — «Оплачено» можно отметить у любого, даже без счёта
                lessonsPay: s.lessons.filter((l) => l.startsAt < now && payable(l) && (s.payType === "POSTPAID" || !!l.deductedAt)).slice(0, 8).map((l) => ({
                  id: l.id, date: `${dateFmt(l.startsAt, { day: "numeric", month: "short" }).replace(".", "")}, ${hhmm(l.startsAt, tz)}`, price: l.deductedAt || l.payLaterAt ? earned(l) : l.price ?? s.price ?? 0,
                  pay: payStateOf(l, s.invoices)!,
                })),
                payerLinked: !!s.payerChatId, studentName: s.name, teacherName: meName,
              }}
            />
            <AwardsCard catalog={await getCatalog()} owner={isOwner(me.email)} preset={sp.give ? { key: String(sp.give), name: sp.gn ? String(sp.gn) : undefined } : null} studentId={s.id} studentName={s.name} gender={s.gender}
              templates={tpls.map((x) => ({ id: x.id, kind: x.kind, name: x.name, why: x.why, icon: x.icon, color: x.color, term: x.term, nameRu: x.nameRu, nameEn: x.nameEn, whyRu: x.whyRu, whyEn: x.whyEn }))}
              rows={s.awards.map((a) => ({ id: a.id, kind: a.kind, name: a.name, why: a.why, icon: a.icon, color: a.color, onMain: a.onMain, pinned: a.pinned,
                until: a.until ? dateFmt(a.until, { day: "numeric", month: "short" }) : null, untilIso: a.until ? isoDay(a.until, me.timezone) : null, expired: !!a.until && a.until < now, date: dateFmt(a.createdAt, { day: "numeric", month: "short" }) }))} />
            {s.userId && (
              <section className="card sm">
                <div className="acthead">
                  <p className="cardtitle m-0">{t("prof.activity")}</p>
                  {/* как считаем — в подсказке по наведению, а не текстом под графиком */}
                  <span className="infotip" tabIndex={0} aria-label={t("prof.actHint")}><Icon name="info" size="sm" /><span className="infotip-pop" role="tooltip">{t("prof.actHint")}</span></span>
                  {lastSeen && <span className="actseen">{seenAgo(lastSeen)}</span>}
                </div>
                <div className="flex items-baseline gap-2"><b className="text-[22px]">{fmtMin(act.reduce((a, x) => a + x.minutes, 0))}</b><span className="small muted">{t("prof.act7")}</span></div>
                <div className="actbars" aria-label={t("prof.activity")}>
                  {days7.map((d) => {
                    const a = actBy.get(d), max = Math.max(30, ...act.map((x) => x.minutes));
                    const dow = new Date(`${d}T12:00:00Z`).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-GB", { weekday: "short", timeZone: "UTC" });
                    return (
                      <div key={d} className="actday" title={a ? `${fmtMin(a.minutes)}${a.classMinutes ? ` · ${t("prof.actClass", { m: fmtMin(a.classMinutes) })}` : ""}` : t("prof.actNone")}>
                        <span className="actbar"><i style={{ height: `${a ? Math.max(6, (a.minutes / max) * 100) : 0}%` }} /><i className="cls" style={{ height: `${a ? (a.classMinutes / max) * 100 : 0}%` }} /></span>
                        <small>{dow.replace(".", "")}</small>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
            <section className="card sm">
              <p className="cardtitle">{t("prof.nextLesson")}</p>
              {next ? (
                <>
                  <b className="block text-[17px]">{dateFmt(next.startsAt, { weekday: "long", day: "numeric", month: "long" })}, {hhmm(next.startsAt, tz)}</b>
                  <span className="small muted">{next.durationMin} {t("dash.min")}{next.seriesId ? ` · ${t("sch.everyWeek")}` : ""}</span>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Link className="btn primary sm" href={`/class/${next.id}`}><Icon name="class" size="sm" />{t("dash.openClass")}</Link>
                    <Link className="btn secondary sm" href={`/teacher/schedule?w=${isoDay(next.startsAt, tz)}`}><Icon name="cal" size="sm" />{t("nav.schedule")}</Link>
                  </div>
                </>
              ) : (
                <>
                  <p className="hint mt-0">{t("prof.noNext")}</p>
                  <Link className="btn primary sm" href={`/teacher/schedule?new=1&student=${s.id}`}><Icon name="plus" size="sm" />{held.length === 0 ? t("inviteT.schedule") : t("sch.new")}</Link>
                </>
              )}
            </section>
            <section className="card sm">
              <div className="mb-3 flex items-center justify-between"><p className="cardtitle m-0">{t("prof.together")}</p><span className="pill grey">{t("prof.since2", { d: dateFmt(since, { day: "numeric", month: "short", year: "numeric" }) })}</span></div>
              <div className="grid-2">
                <div className="statt"><span className="si" style={{ background: "var(--accent)" }}><Icon name="cal" /></span><div><b>{held.length}</b><span>{t("prof.lessonsHeld")}</span></div></div>
                <div className="statt"><span className="si" style={{ background: "#5E5CE6" }}><Icon name="clock" /></span><div><b>{months}</b><span>{t("prof.monthsTogether")}</span></div></div>
              </div>
              {myMoments.length > 0 && <StudentMoments moments={myMoments} />}
            </section>
          </div>
        </div>
      )}

      {tab === "history" && (
        <>
          <div className="grid-3 mb-4">
            <div className="statt" style={{ background: "var(--surface)" }}><span className="si" style={{ background: "var(--accent)" }}><Icon name="cal" /></span><div><b>{held.length}</b><span>{t("prof.lessonsHeld")}</span></div></div>
            <div className="statt" style={{ background: "var(--surface)" }}><span className="si" style={{ background: "var(--ok)" }}><Icon name="coin" /></span><div><b>{rub(earnedTotal, lang)}</b><span>{t("prof.earnedTotal")}</span></div></div>
            <div className="statt" style={{ background: "var(--surface)" }}><span className="si" style={{ background: "var(--warn)" }}><Icon name="calx" /></span><div><b>{pastLessons.length ? Math.round((cancelled / pastLessons.length) * 100) : 0}%</b><span>{t("prof.cancelledPct")}</span></div></div>
          </div>
          <div className="profgrid">
            <section className="card sm hist">
              <p className="cardtitle">{t("prof.lessonsList")}</p>
              {s.lessons.length === 0 ? <p className="hint m-0">{t("prof.noLessons")}</p> : (
                <div>
                  {[
                    ...s.lessons.filter((l) => l.startsAt > now).slice(-3).map((l) => ({ l, up: true })),
                    ...pastLessons.slice(0, 200).map((l) => ({ l, up: false })),
                  ].map(({ l, up }, i, arr) => (
                    <div key={l.id} className={`row ${up ? "opacity-80" : ""} ${!up && i > 0 && arr[i - 1].up ? "histsep" : ""}`}>
                      <b className="min-w-[96px]">{dateFmt(l.startsAt, { weekday: "short", day: "numeric", month: "short", ...(isoDay(l.startsAt, tz).slice(0, 4) !== isoDay(now, tz).slice(0, 4) ? { year: "numeric" } : {}) }).replace(".", "")}</b>
                      <span className="min-w-[44px] text-text2" style={{ fontVariantNumeric: "tabular-nums" }}>{hhmm(l.startsAt, tz)}</span>
                      <span className={`pill ${st[l.status][0]}`}>{st[l.status][1]}</span>
                      <span className="grow small muted">{l.isTrial ? t("sch.trial") : l.note ?? ""}</span>
                      <Link href={`/teacher/schedule?w=${isoDay(l.startsAt, tz)}`} className="alink small">{t("prof.open")}</Link>
                    </div>
                  ))}
                </div>
              )}
            </section>
            <section className="card sm hist">
              <p className="cardtitle">{t("prof.payments")}</p>
              {s.invoices.length === 0 ? <p className="hint m-0">{t("prof.noPayments")}</p> : s.invoices.map((iv) => (
                <div key={iv.id} className="row">
                  <b className="min-w-[60px]">{dateFmt(iv.status === "PAID" && iv.paidAt ? iv.paidAt : iv.createdAt, { day: "numeric", month: "short" })}</b>
                  <span className="grow">{isRenewal(iv) || (iv.kind === "pack" && iv.status === "PAID") ? iv.title : iv.period ?? ""}</span>
                  <b>{rub(iv.amount, lang)}</b>
                  <span className={`pill ${iv.status === "PAID" ? "green" : iv.status === "CANCELLED" ? "grey" : "orange"}`}>{iv.status === "CANCELLED" && isRenewal(iv) && corrected.has(iv.id)
                    ? (lang === "ru" ? "Скорректирован" : "Adjusted") : t(`inv.${iv.status}` as "inv.PAID")}</span>
                  {confirmedPack(iv) && <PaidPackEdit id={iv.id} />}
                  {iv.status !== "CANCELLED" && !isRenewal(iv) && !(iv.kind === "pack" && iv.status === "PAID") && <InvoiceEdit id={iv.id} />}
                </div>
              ))}
            </section>
          </div>
        </>
      )}

      {tab === "tests" && <StudentTesting studentId={s.id} teacherId={me.id} email={me.email} age={s.birthday ? Math.floor((Date.now() - s.birthday.getTime()) / (365.25 * 86400000)) : null} timezone={tz} />}
      {tab === "roadmap" && <StudentRoadmap studentId={s.id} teacherId={me.id} tz={tz} lang={lang} />}
      {tab === "study" && <StudyTab studentId={s.id} tz={s.timezone} w={sp.w} />}
      {tab === "progress" && <>
        {practiceAccount && <PracticeFrequency initial={practiceMode(practiceAccount.notify,me.id,s.id)}
          en={lang === "en"} studentId={s.id} save={updatePracticeMode} />}
        <CheckpointProgress studentId={s.id} teacher />
        {vocabulary && <VocabularyStatsCard stats={vocabulary} scope="student" lang={lang} timezone={tz} />}
        <ProgressStats studentId={s.id} tz={tz} lang={lang} t={t} topics={held.filter((l) => l.templateId).length} />
        <AccountDynamics stats={await accountStats(s.id)} />
      </>}
      {tab === "feedback" && <FeedbackTab studentId={s.id} tz={tz} lang={lang} t={t} />}

      <div className="mt-8 border-t border-sep pt-4">
        <DeleteStudent id={s.id} name={fullName} />
      </div>
    </div>
  );
}

async function StudentRoadmap({ studentId, teacherId, tz, lang }: {
  studentId: string; teacherId: string; tz: string; lang: "ru" | "en";
}) {
  const { checkpointFocusSince, ...data } = await editorData(studentId, teacherId, tz, lang);
  const focus = await lessonCheckpointFocus(studentId, teacherId, new Date(checkpointFocusSince));
  // Keep private review suggestions separate from observation links and AI inputs.
  const review = data.reviewTopics.filter(x => Date.parse(x.last) >= checkpointFocusSince).slice(0, 5);
  const oralFocus = (focus.length > 0 || review.length > 0) && <div className="flex flex-col gap-2 mt-4">
    <h3 className="m-0">{lang === "ru" ? "Что проверить устно на следующем срезе" : "What to check aloud at the next checkpoint"}</h3>
    {review.length > 0 && <p className="m-0" data-checkpoint-review="" style={{ overflowWrap: "anywhere" }}>
      {lang === "ru" ? "Повторить по отметкам преподавателя" : "Review teacher-marked difficulties"} · {review.map(x => x.name).join(" · ")}
    </p>}
    {focus.length > 0 && <ul className="m-0 pl-5">{focus.map(({ focus: code, lessonId }) => <li key={lessonId} className="mt-1">
      <Link href={`/teacher/lesson-analysis/${lessonId}`} className="alink">{code ? focusDetails(code).label[lang] :
        lang === "ru" ? "Открыть наблюдение к уроку" : "Open lesson observation"}</Link>
      {code && <p className="small muted m-0">{focusDetails(code).prompt[lang]}</p>}
    </li>)}</ul>}
  </div>;
  return <RoadmapEditor d={data} oralFocus={oralFocus} />;
}

type TT = Awaited<ReturnType<typeof getT>>["t"];

async function FeedbackTab({ studentId, tz, lang, t }: { studentId: string; tz: string; lang: "ru" | "en"; t: TT }) {
  const list = await db.feedback.findMany({ where: { studentId }, orderBy: { createdAt: "desc" }, include: { lessonInstance: { include: { template: true } } } });
  const loc = lang === "ru" ? "ru-RU" : "en-GB";
  return (
    <>
    <FeedbackForm studentId={studentId} />
    <section className="list">
      {list.length === 0 && <p className="hint p-5 m-0">{t("pr.noFb")}</p>}
      {list.map((f) => (
        <div key={f.id} className="qrow"><div className="grow">
          <div className="flex flex-wrap justify-between gap-2"><span className="small muted">{f.lessonInstance?.template?.title ?? f.period ?? ""}</span><span className="small text-text3">{f.createdAt.toLocaleDateString(loc, { day: "numeric", month: "long", timeZone: tz })}</span></div>
          <p className="mb-0 mt-1 whitespace-pre-line">{f.text}</p>
        </div></div>
      ))}
    </section>
    </>
  );
}
