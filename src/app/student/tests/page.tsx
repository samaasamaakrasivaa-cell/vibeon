import { TestOverviewCards, TestOverviewSection } from "@/components/checkpoints/TestOverview";
import { SectionTabs, StudyHead } from "@/components/student/SectionTabs";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { studentTests } from "@/lib/student/tests";

export const metadata = { title: "Мои тесты" };
export const dynamic = "force-dynamic";

export default async function MyTests({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const me = await requireUser("STUDENT");
  const { t, lang } = await getT();
  const student = await db.student.findUnique({ where: { userId: me.id }, select: { id: true } });
  if (!student) return null;
  const tests = await studentTests(student.id);
  const requested = (await searchParams).tab;
  const tab = requested === "assigned" || requested === "completed" ? requested : tests.assigned.length ? "assigned" : "completed";
  const rows = tests[tab];
  const empty = t(tab === "assigned" ? "stl.noAssigned" : "stl.noCompleted");
  return (
    <div className="page test-overview-page">
      <StudyHead active="tests" />
      <SectionTabs items={[
        { href: "/student/tests?tab=assigned", label: t("stl.assigned"), active: tab === "assigned", count: tests.assigned.length },
        { href: "/student/tests?tab=completed", label: t("stl.completed"), active: tab === "completed", count: tests.completed.length },
      ]} />
      <div className="test-overview">
        <TestOverviewSection category="placement" lang={lang}>
          <TestOverviewCards tests={rows.filter(test => test.category === "placement")} lang={lang} timezone={me.timezone} empty={empty} />
        </TestOverviewSection>
        <TestOverviewSection category="checkpoint" lang={lang}>
          <TestOverviewCards tests={rows.filter(test => test.category === "checkpoint")} lang={lang} timezone={me.timezone}
            empty={t(tab === "assigned" ? "stl.noAssignedCheckpoints" : "stl.noCompletedCheckpoints")} />
        </TestOverviewSection>
      </div>
    </div>
  );
}
