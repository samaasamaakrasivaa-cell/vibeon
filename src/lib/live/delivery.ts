import "server-only";
import type { User } from "@prisma/client";
import { db } from "../db";
import { classAccess, type LiveState } from "./access";
import { confirmed, publish, activeElsewhere } from "./bus";
import { journal } from "./journal";
import { classLocation, navigationTime } from "../class/navigation";
import { classroomHomework } from "../class/homework-template";
import { assignedHomeworkTasks } from "../tasks/homework-selection";
import { isArchivedMaterial } from "../tasks/archived-material";
import type { Invitation, Receipt } from "../class/delivery";

type Access = NonNullable<Awaited<ReturnType<typeof classAccess>>>;
type Stage = "sent" | "delivered" | "waiting" | "applied";
type Request = {
  id: string;
  at: number;
  host: string;
  teacher: string;
  template: string | null;
  targets: Map<string, { lesson: string; stage: Stage }>;
};
// Matches the lifetime and scope of the single-process SSE bus. No content,
// credentials or permanent redirect. The DB live pointer always wins.
const cache = globalThis as typeof globalThis & { __classRequests?: Map<string, Request> };
const rooms = (cache.__classRequests ??= new Map<string, Request>());
const TTL = 60_000;
function current(room: Request) {
  return rooms.get(room.host) === room && room.at + TTL > Date.now();
}

export function receipt(host: string): Receipt | undefined {
  const room = rooms.get(host);
  if (!room || !current(room)) return;
  const all = [...room.targets.values()];
  return {
    at: room.at,
    total: all.length,
    delivered: all.filter((t) => t.stage !== "sent").length,
    waiting: all.filter((t) => t.stage === "waiting").length,
    applied: all.filter((t) => t.stage === "applied").length,
  };
}

function active(lesson: Access["lesson"]) {
  const elapsed = Date.now() - lesson.startsAt.getTime();
  return (
    lesson.status === "PLANNED" &&
    !lesson.finishedAt &&
    elapsed >= -5 * 60000 &&
    elapsed <= (lesson.durationMin + 15) * 60000
  );
}

export function announce(acc: Access, at: number, template: string | null) {
  const host = acc.host.id;
  rooms.delete(host);
  if (acc.role !== "teacher" || !acc.host.teacherId || !active(acc.host)) return;
  const targets: Request["targets"] = new Map();
  for (const l of acc.slot)
    if (l.student?.userId && l.student.teacherId === acc.host.teacherId && active(l))
      targets.set(l.student.userId, { lesson: l.id, stage: "sent" });
  if (!targets.size) return;
  const room = { id: crypto.randomUUID(), at, host, teacher: acc.host.teacherId, targets, template };
  rooms.set(host, room);
  setTimeout(() => {
    if (rooms.get(host) === room) rooms.delete(host);
  }, TTL + 1000).unref();
  for (const student of targets.keys()) publish("practice:" + student, "door", { id: room.id });
  return receipt(host);
}

function pending(user: string) {
  let newest: Request | undefined;
  for (const room of rooms.values()) {
    if (current(room) && room.targets.has(user) && (!newest || newest.at < room.at)) newest = room;
  }
  if (newest && newest.targets.get(user)?.stage !== "applied") return newest;
}
export function invitationId(user: string) {
  return pending(user)?.id;
}

export async function resolveInvitation(
  user: User,
  id: string,
  stage: unknown,
  from: unknown,
): Promise<Invitation | undefined> {
  const room = pending(user.id);
  if (user.role !== "STUDENT" || !room || room.id !== id) return;
  const target = room.targets.get(user.id)!;
  const acc = await classAccess(target.lesson, user);
  if (
    !acc ||
    acc.role !== "student" ||
    acc.own.id !== target.lesson ||
    acc.host.id !== room.host ||
    acc.host.teacherId !== room.teacher ||
    !active(acc.host) ||
    !active(acc.own) ||
    acc.host.templateId !== room.template
  )
    return;
  const live = (acc.host.live ?? {}) as LiveState;
  if (navigationTime(live) !== room.at) return;
  const spot = live.spotlight?.at === room.at ? live.spotlight : undefined;
  const command = spot ?? live.classNavigation;
  const location = classLocation(command);
  if (
    !command ||
    !location ||
    command.templateId !== room.template ||
    command.pinnedAt !== (live.templatePinnedAt ?? 0)
  )
    return;
  if (location.tab === "lesson") {
    if (!room.template) return;
    const material = await db.lessonTemplate.findFirst({
      where: { id: room.template, unit: { course: { teacherId: room.teacher } } },
      select: { sections: true },
    });
    if (!material) return;
    const sections = Array.isArray(material.sections) ? (material.sections as { id?: string }[]) : [];
    if (location.rubricId === null ? sections.length : !sections.some((s) => s.id === location.rubricId)) return;
  }
  if (spot) {
    if (!room.template) return;
    const task = await db.task.findFirst({
      where: { id: spot.taskId, templateId: room.template, hidden: false },
      select: { id: true, section: true, rubricId: true, hidden: true, options: true },
    });
    if (
      !task ||
      isArchivedMaterial(task.section) ||
      (task.options as { teacherOnly?: boolean } | null)?.teacherOnly
    )
      return;
    if (location.tab === "homework") {
      const hw = await db.homework.findUnique({ where: { lessonInstanceId: acc.own.id } });
      if (!assignedHomeworkTasks([task], classroomHomework(hw, acc.own.live, acc.own.templateId)).length) return;
    } else if (
      location.tab !== "lesson" ||
      task.section !== "lesson" ||
      (task.rubricId && task.rubricId !== location.rubricId) ||
      live.hidden?.includes(task.id)
    )
      return;
  }
  if (pending(user.id) !== room) return;
  // A group can be entered through another member's slot URL. Never
  // return that URL: canonicalize to the learner's own lesson.
  const sameRoom = acc.slot.some((l) => l.id === from);
  if (stage === "applied" && (!sameRoom || !confirmed("class:" + room.host).includes(user.id))) return;
  const next =
    stage === "applied" ? "applied" : stage === "waiting" || target.stage === "waiting" ? "waiting" : "delivered";
  if (target.stage !== next) {
    if (target.stage === "sent" && from && !sameRoom)
      journal(room.host, user.id, "student", "other-room", 0, 0, room.id);
    target.stage = next;
    journal(room.host, user.id, "student", next, Date.now() - room.at, 200, room.id);
    publish("class:" + room.host, "delivery", receipt(room.host));
  }
  return {
    ...location,
    sameRoom,
    elsewhere: activeElsewhere(room.host, user.id),
    id,
    at: room.at,
    lesson: target.lesson,
    templateId: room.template,
    pinnedAt: live.templatePinnedAt ?? 0,
    taskId: spot?.taskId,
    remaining: room.at + TTL - Date.now(),
  };
}
