import { teacherCheckpointAssignments } from "@/lib/checkpoints/data";
import { getT } from "@/lib/i18n/server";
import { CheckpointHistoryList } from "./CheckpointHistoryList";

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
  return <CheckpointHistoryList entries={assignments.map(entry => {
    const [tone, status] = checkpointHistoryStatus[entry.state];
    return { ...entry, tone, status: t(status), formattedDate: date.format(entry.assignedAt),
      result: entry.rate === undefined ? undefined : percent.format(entry.rate),
      action: {
        href: `/teacher/placement/checkpoints/${entry.id}`,
        label: t(entry.state === "reviewed" ? "pl.listView" : entry.state === "submitted" ? "pl.listCheck" : "pl.listOpen"),
      },
    };
  })} />;
}
