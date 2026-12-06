import "server-only";

import { publish } from "@/lib/live/bus";
import type { MessagePosition } from "./messages";

export type TeacherChatNotice = MessagePosition & { studentId: string; name: string };
export const teacherChatChannel = (teacherId: string) => `teacher-chat:${teacherId}`;

export function announceStudentMessage(teacherId: string, studentId: string, name: string, { id, at }: MessagePosition) {
  publish(teacherChatChannel(teacherId), "message", { studentId, name, id, at } satisfies TeacherChatNotice);
}

export function refreshTeacherChat(teacherId: string) {
  publish(teacherChatChannel(teacherId), "change", {});
}
