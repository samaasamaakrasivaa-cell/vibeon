import "server-only";

import { publish } from "@/lib/live/bus";

export type TeacherChatNotice = { studentId: string; name: string; id: string };
export const teacherChatChannel = (teacherId: string) => `teacher-chat:${teacherId}`;

export function announceStudentMessage(teacherId: string, studentId: string, name: string, id: string) {
  publish(teacherChatChannel(teacherId), "message", { studentId, name, id } satisfies TeacherChatNotice);
}

export function refreshTeacherChat(teacherId: string) {
  publish(teacherChatChannel(teacherId), "change", {});
}
