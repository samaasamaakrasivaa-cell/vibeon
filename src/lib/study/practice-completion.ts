import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { publish } from "../live/bus";
import { homeworkFor } from "../homework";
import { activity } from "../homework-milestones";
import { required } from "../homework-priority";
import { practiceAfterHomework } from "./session-practice";

// As with classroom presence, this receipt only lives for the active connection.
// An opening, refresh or client-supplied task id cannot manufacture a completion.
type Receipt = { userId:string; lessonId:string; taskId:string; at:number; action:"autoSave"|"submit" };
const runtime = globalThis as unknown as { practiceReceipts?:Map<string,Receipt> };
const receipts = runtime.practiceReceipts ??= new Map<string,Receipt>();

export function savedPracticeStep(userId:string, lessonId:string, taskId:string, action:Receipt["action"], at = Date.now()) {
  if (process.env.SESSION_PRACTICE === "off") return;
  const receipt = randomUUID();
  receipts.set(receipt, {userId,lessonId,taskId,at,action});
  setTimeout(() => receipts.delete(receipt), 60000).unref();
  publish("practice:" + userId, "homeworkReady", { lessonId, receipt });
}

export async function confirmedCompletion(tx:Prisma.TransactionClient, receipt:string, userId:string, studentId:string,
  lessonId:string, now:number) {
  const event = receipts.get(receipt);
  if (!event || event.userId !== userId || event.lessonId !== lessonId || now - event.at > 60000) return null;
  const [work] = await homeworkFor({studentId},[lessonId],tx);
  const step = work?.steps.find(s => s.id === event.taskId);
  if (!work || !step || step.phase !== "completed" || step.locked || work.blocked.length || !required(step)) return null;
  const mark = activity(work.lesson.live, step.id, step.generation);
  if (!mark.lastAction || mark.lastAction > event.at || event.at - mark.lastAction > 5000 ||
    (step.priorityAt ?? 0) > mark.lastAction || (mark.withdrawn ?? 0) >= mark.lastAction) return null;
  const pending = work.lesson.answers.some(a => a.studentId === studentId && a.taskId === step.id && a.status === "NEEDS_REVIEW");
  // Only an incomplete -> complete transition emits the event, under the lesson
  // lock. Reverse that single required step to compare against the saved totals.
  const before = { essentialReady:false, remainingAll:work.remainingAll+1, skipped:work.skipped,
    needs:work.needs - Number(pending && work.needs > 0) };
  const moment = practiceAfterHomework(before, work, pending ? "submit" : event.action, false);
  return moment ? { moment, key:JSON.stringify(["done", lessonId, step.batch, step.id, step.generation, mark.planVersion ?? 0]),
    validUntil:event.at+60000 } : null;
}
