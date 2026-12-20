import "server-only";
import { required } from "./homework-priority";
import { db } from "./db";
import { homeworkFor } from "./homework";
import { generalHomeworkPlanned } from "./study/general-homework";
import { plannedSteps } from "./study/plan-reminders";
import { activity } from "./homework-milestones";
import { describeAction, homeworkUrl, type StepInfo } from "./homework-progress";
import { homeworkPolicy as policy } from "./tasks/homework-shape";

// Lowering priority hides a reminder from the inbox. Its original key still identifies the sender.
export const manualReminderFilter = {
  OR: [{ kind: "homework_reminder" }, { kind: "hw_retired", dedupe: { startsWith: "manual:" } }],
};

type Row = Awaited<ReturnType<typeof homeworkFor>>[number];
export function sameAttempt(link: string | null, id: string, step: StepInfo) {
  if (!link?.startsWith("/class/" + id + "?")) return false;
  const url = new URL(link,"https://local.invalid");
  return url.hash === "#task-" + step.id && Number(url.searchParams.get("generation") ?? 0) === step.generation &&
    Number(url.searchParams.get("planVersion") ?? 0) === (step.planVersion ?? 0) &&
    (!url.searchParams.has("batch") || url.searchParams.get("batch") === step.batch);
}
function message(row: Row, step: StepInfo, en: boolean) {
  return { link: homeworkUrl(row.lesson.id,step),
    title: (en ? "Homework · " : "Домашка · ") + describeAction(step,en)[0] };
}
type RecentNotice = { kind: string; link: string | null; createdAt: Date; dedupe?: string | null };
export function autoTarget(rows: Row[], recent: RecentNotice[], now: Date, planned: ReadonlySet<StepInfo> = new Set()) {
  const cutoff = now.getTime() - policy.interval;
  if (recent.some(n => n.createdAt.getTime() > cutoff &&
    (n.kind === "hw_due" || (n.kind === "hw_retired" && n.dedupe?.startsWith("hw:"))))) return;
  const due=(row:Row)=>row.actions.find(required)?.priorityDue===null ? Infinity : row.lesson.homework?.dueAt?.getTime() ?? Infinity;
  for (const row of rows.sort((a,b) =>
    due(a)-due(b) ||
    (b.actions[0]?.issued ?? 0) - (a.actions[0]?.issued ?? 0) ||
    b.lesson.startsAt.getTime() - a.lesson.startsAt.getTime() || a.lesson.id.localeCompare(b.lesson.id))) {
    if (recent.some(n => n.createdAt.getTime() > cutoff && (n.link?.startsWith("/class/" + row.lesson.id + "?") || n.link === "/student#my-homework"))) continue;
    const step = row.actions.find(s => required(s) && !s.help && !planned.has(s) && !paused(row,s,recent));
    if (step) return {row,step};
  }
}
export function paused(row:Row, s:StepInfo, recent: { kind:string; link:string|null; createdAt:Date }[]) {
  const last = activity(row.lesson.live,s.id,s.generation).lastAction ?? 0;
  return recent.filter(n => n.kind === "hw_due" && n.createdAt.getTime() > last &&
    sameAttempt(n.link,row.lesson.id,s)).length >= policy.pauseAfter;
}
export async function dueNotices(now:Date) {
  const from = new Date(now.getTime() - 21 * policy.interval);
  const students = await db.student.findMany({ where: { userId: {not:null}, status:"ACTIVE",
    lessons: { some: { status:"PLANNED", startsAt: {gt:now, lte:new Date(+now+policy.interval)} } } },
    select: { id:true, user:{select:{id:true,lang:true,timezone:true,notify:true}} } });
  for (const s of students) {
    if (!s.user) continue;
    const [next, rows, recent] = await Promise.all([
      db.lessonInstance.findFirst({where:{studentId:s.id,status:"PLANNED",startsAt:{gt:now}},orderBy:{startsAt:"asc"}}),
      homeworkFor({studentId:s.id,startsAt:{gt:from}}),
      db.notification.findMany({
        where: { userId: s.user.id, createdAt: { gte: from }, OR: [
          { kind: "hw_due" },
          ...manualReminderFilter.OR,
          { kind: "hw_retired", dedupe: { startsWith: "hw:" }, createdAt: { gt: new Date(+now - policy.interval) } },
          { dedupe: { startsWith: "study:" }, link: { contains: "homework" } },
        ] },
        select: { kind: true, link: true, createdAt: true, dedupe: true },
      }),
    ]);
    if (!next || +next.startsAt > +now + policy.interval) continue;
    const target = autoTarget(rows,recent,now,await plannedSteps(rows,s.id,s.user,now));
    if (!target || await generalHomeworkPlanned(s.id, s.user.timezone, now, next.startsAt)) continue;
    const {notify} = await import("./notify");
    await notify({userId:s.user.id,kind:"hw_due",dedupe:"hw:"+s.id+":"+next.id,
      ...message(target.row,target.step,s.user.lang === "EN")});
  }
}

// Re-read on every delivery attempt. Never retarget a delayed notice to another exercise.
export async function currentDue(userId:string, link:string|null, dedupe:string|null, now:Date) {
  if (!dedupe?.startsWith("hw:") || !link?.startsWith("/class/")) return;
  const [,sid,nextId] = dedupe.split(":");
  const next = await db.lessonInstance.findFirst({where:{studentId:sid,status:"PLANNED",startsAt:{gt:now},
    student:{userId,status:"ACTIVE"}},orderBy:{startsAt:"asc"},select:{id:true,startsAt:true,student:{select:{user:{select:{lang:true,timezone:true,notify:true}}}}}});
  if (!next || next.id !== nextId || +next.startsAt > +now + policy.interval) return;
  const [row] = await homeworkFor({studentId:sid,startsAt:{gt:new Date(+now - 21 * policy.interval)}},[link.split("?")[0].split("/")[2]]);
  const step = row?.actions.find(s => required(s) && !s.help && sameAttempt(link,row.lesson.id,s));
  const user = next.student?.user;
  if (!step || !user || (await plannedSteps([row],sid,user,now)).has(step)) return;
  // The teacher may have reminded the learner while this delivery waited for quiet hours.
  const alreadyReminded = await db.notification.findFirst({
    where: {
      userId, createdAt: { gt: new Date(+now - policy.interval) },
      OR: [
        { link: { startsWith: "/class/" + row.lesson.id + "?" },
          AND: [manualReminderFilter, { OR: [
            { link: { endsWith: "#task-" + step.id } },
            ...(step.batch ? [{ dedupe: { endsWith: ":batch:" + step.batch } }] : []),
          ] }],
        },
        { kind: "lesson", dedupe: { startsWith: "study:" }, OR: [
          { link: "/student#my-homework" },
          { link: { startsWith: "/class/" + row.lesson.id + "?", endsWith: "#task-" + step.id } },
        ] },
      ],
    },
    select: { id: true },
  });
  if (alreadyReminded || await generalHomeworkPlanned(sid, user.timezone, now, next.startsAt)) return;
  return message(row,step,user.lang === "EN");
}
