import Link from "next/link";
import { Icon } from "@/components/Icon";
import { formatCheckpointDueDate } from "@/lib/checkpoints/settings";
import { getT } from "@/lib/i18n/server";
import type { StudentTest } from "@/lib/student/tests";
import { StudyPanel, StudyRow } from "./StudyPanel";

export async function MyTests({ pending, latest, tz, nextDate }: {
  pending: StudentTest[]; latest?: StudentTest; tz: string; nextDate?: string;
}) {
  const { t, lang } = await getT();
  const en = lang === "en";
  const date = new Intl.DateTimeFormat(en ? "en-GB" : "ru-RU", { day: "numeric", month: "short", timeZone: tz });
  const name = (test: StudentTest) => test.name || t(test.title);
  const rows = pending.map(test => {
    const revise = test.revision === "open";
    const active = test.state === "active";
    const status = revise ? en ? "Revise" : "На доработке" : test.start ? active ? en ? "In progress" : "В работе" :
      en ? "Assigned" : "Задано" : test.interim ? en ? "Interim results" : "Есть разбор" : en ? "In review" : "На проверке";
    const action = revise ? en ? "Revise" : "Исправить" : test.start ? t(active ? "pl.continue" : "pl.start") :
      en ? "View" : "Посмотреть";
    const href = test.revision ? test.submission + "#revision" : test.start || test.interim || test.result || test.submission;
    const due = test.dueDate ? t("st.checkpointDueOn", { date: formatCheckpointDueDate(test.dueDate, lang) }) :
      test.dueNext ? [t("st.checkpointDue"), nextDate].filter(Boolean).join(" · ") : undefined;
    return <StudyRow key={test.category + test.id} title={name(test)} en={en} href={href ?? "/student/tests"}
      status={status} color={revise ? "orange" : !test.start ? "muted" : active ? "blue" : "violet"}
      action={action} date={date.format(test.at)} detail={test.start ? due : undefined} progress={test.progress} />;
  });
  return <StudyPanel id="my-tests" title={en ? "My assessments" : "Мои контрольные срезы"} en={en}
    history="/student/tests?tab=completed" rows={rows}
    empty={<div className="study-empty">
      {latest ? <b>{en ? "All tests completed" : "Все срезы пройдены"}</b> : en ? "No tests assigned" : "Нет назначенных тестов"}
      {latest?.result && <Link href={latest.result} prefetch={false}>
        {name(latest)} {latest.score ? `· ${latest.score.points}/${latest.score.total}` : latest.level} <Icon name="right" size="sm" />
      </Link>}
    </div>}
    footer={pending.length > 0 && <Link className="study-foot" href="/student/tests?tab=completed">
      <Icon name="chart" size="sm" />{en ? "My results" : "Мои результаты"}
    </Link>} />;
}
