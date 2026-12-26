import { materialAnswerOn } from "@/lib/tasks/image-answer";
import { currentCorrectionMessage } from "./homework-arrow";
import { writingPrompts } from "./homework-writing";
import { parse } from "./tasks/parse";

export const exerciseDiscussion = "exercise";
export type DiscussionRole = "teacher" | "student";
export type DiscussionMessage = { id: string; author: DiscussionRole; text: string; correction?: string; at?: string };
export type DiscussionThread = { messages: DiscussionMessage[]; attemptStart?: number; seen?: Partial<Record<DiscussionRole, number>> };
export type HomeworkDiscussions = Record<string, Record<string, DiscussionThread>>;
export type DiscussionSummary = Record<string, Record<string, { count: number; unread: number; feedback?: DiscussionMessage; correction?: string; correctionComment?: string }>>;

export function homeworkDiscussionRow(task: { type: string; content: string; options?: unknown }, row: string) {
  if (row === exerciseDiscussion || (row === "0" && materialAnswerOn(task))) return true;
  if (writingPrompts(task).some(({ key }) => key === row)) return true;
  if (task.type !== "gap" && task.type !== "drag" && task.type !== "dropdown" && task.type !== "errors") return false;
  const parsed = parse(task.type, task.content);
  if (parsed.kind !== "gaps") return false;
  if (task.type === "errors") return parsed.lines.some((line, index) => String(index) === row && line.some((item) => item.t === "gap"));
  return parsed.lines.some((line, index) => line.some((item, position) => item.t === "gap" && `${index}:${position}` === row));
}

export function discussionUnread(thread: DiscussionThread, role: DiscussionRole) {
  return thread.messages.slice(thread.seen?.[role] ?? 0).filter((message) => message.author !== role && message.id !== "legacy");
}

export function summarizeDiscussions(discussions: HomeworkDiscussions | undefined, role: DiscussionRole, visible: Set<string>) {
  const summaries: DiscussionSummary = {};
  let newest: DiscussionMessage | undefined;
  let unread = 0;
  for (const [taskId, rows] of Object.entries(discussions ?? {})) {
    if (!visible.has(taskId)) continue;
    summaries[taskId] = Object.fromEntries(Object.entries(rows).map(([row, thread]) => {
      const current = thread.messages.slice(thread.attemptStart ?? 0);
      const incoming = discussionUnread(thread, role);
      const last = incoming.at(-1);
      if (last && (!newest || (last.at ?? "") > (newest.at ?? ""))) newest = last;
      unread += incoming.length;
      const fix = currentCorrectionMessage(thread);
      return [row, { count: thread.messages.length, unread: incoming.length, feedback: current.findLast((message) => message.author === "teacher"),
        correction: fix?.correction, correctionComment: fix?.text }];
    }));
  }
  return { summaries, unread, latest: newest?.id };
}

export function priorDiscussionNote(payload: unknown, row: string, exerciseComment?: string) {
  if (row === exerciseDiscussion) return exerciseComment?.trim();
  const notes = (payload as { gnotes?: Record<string, unknown> } | null)?.gnotes;
  const value = notes?.[row];
  return typeof value === "string" ? value.trim() : undefined;
}

export function archiveDiscussionNote(discussions: HomeworkDiscussions, taskId: string, row: string, text?: string) {
  if (!text) return;
  const rows = discussions[taskId] ??= {};
  if (rows[row]?.messages.some(({ id }) => id === "legacy")) return;
  const thread = rows[row] ??= { messages: [] };
  if (thread.attemptStart) thread.attemptStart++;
  thread.messages.unshift({ id: "legacy", author: "teacher", text });
  for (const role of ["teacher", "student"] as const) {
    if (thread.seen?.[role] !== undefined) thread.seen[role]++;
  }
}
