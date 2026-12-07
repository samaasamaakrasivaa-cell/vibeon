import { teacherCheckpointAssignments } from "@/lib/checkpoints/data";
import { getT } from "@/lib/i18n/server";
import { TeacherTestHistoryRow } from "./TeacherTestHistoryRow";

export const checkpointHistoryStatus = {
  assigned: ["grey", "pl.historyAssigned"],
  active: ["blue", "pl.st.active"],
  submitted: ["orange", "pl.st.submitted"],
  reviewed: ["green", "pl.st.reviewed"],
} as const;

export async function CheckpointAssignmentHistory({ teacherId, timeZone }: { teacherId: string; timeZone: string }) {
  const [{ t, lang }, assignments] = await Promise.all([getT(), teacherCheckpointAssignments(teacherId)]);
  const locale = lang === "ru" ? "ru-RU" : "en-GB";
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  return <section className="card scroll-mt-24" id="checkpoint-history" aria-labelledby="checkpoint-history-title">
    <h2 className="m-0" id="checkpoint-history-title">{t("pl.assignmentHistory")}</h2>
    {assignments.length ? <ul className="teacher-test-history mt-2">{assignments.map(entry => {
      const [tone, status] = checkpointHistoryStatus[entry.state];
      return <TeacherTestHistoryRow key={entry.id} name={entry.student} context={entry.topic || t("rt.sliceTest")}
        date={entry.assignedAt} formattedDate={date.format(entry.assignedAt)} tone={tone} status={t(status)}
        result={entry.rate === undefined ? undefined : percent.format(entry.rate)}
        action={{
          href: `/teacher/placement/checkpoints/${entry.id}`,
          label: t(entry.state === "reviewed" ? "pl.listView" : entry.state === "submitted" ? "pl.listCheck" : "pl.listOpen"),
        }} />;
    })}</ul> : <p className="muted mt-2 mb-0">{t("pl.noCheckpointAssignments")}</p>}
  </section>;
}
