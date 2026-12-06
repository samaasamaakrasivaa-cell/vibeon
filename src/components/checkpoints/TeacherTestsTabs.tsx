import { SectionTabs } from "@/components/student/SectionTabs";
import { getT } from "@/lib/i18n/server";

export async function TeacherTestsTabs({ active }: { active: "placement" | "checkpoints" }) {
  const { t } = await getT();
  return <SectionTabs label={t("pl.tab")} items={[
    { href: "/teacher/placement", label: "Placement Test", active: active === "placement" },
    { href: "/teacher/placement/templates", label: t("pl.checkpointsTab"), active: active === "checkpoints" },
  ]} />;
}
