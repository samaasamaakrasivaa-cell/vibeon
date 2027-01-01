import { videoState } from "@/lib/live/video";
import { journal } from "@/lib/live/journal";
import { learnerRoomEvent } from "@/lib/class/room-recovery";
import { publicLearnerAnswer } from "@/lib/class/lesson-answers";
import type { NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { classAccess } from "@/lib/live/access";
import { join, leave, confirmed, publish, roomChannel, subscribe } from "@/lib/live/bus";
import type { LessonFinishedEvent } from "@/lib/live/lesson-session";

export const dynamic = "force-dynamic";

/** Поток событий класса (Server-Sent Events): ответы, состояние урока, доска, чат, присутствие. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  const { id } = await params;
  if (!user) return new Response("auth", { status: 401 });
  const acc = await classAccess(id, user);
  if (!acc) return new Response("forbidden", { status: 403 });
  const ch = `class:${acc.host.id}`; // у группового занятия класс общий
  const channel = roomChannel(acc.host.id);
  const enc = new TextEncoder();
  const trace = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const conn = trace;
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(ctrl) {
      if (req.signal.aborted) {
        ctrl.close();
        return;
      }
      const send = (event: string, data: unknown) => {
        if (acc.role === "student" && !learnerRoomEvent(event, data, acc.own.studentId)) return;
        if (acc.role === "student" && event === "retry") {
          const retry = data as { payload?: Record<string, unknown> };
          if (retry.payload) data = { ...retry, payload: publicLearnerAnswer(retry.payload) };
        }
        if (event === "delivery" && acc.role !== "teacher") return;
        if (event === "classPositionRequest" && acc.role !== "student") return;
        if (event === "chatRead") {
          const { reader, sender } = data as { reader?: string; sender?: string };
          if (reader !== user.id && sender !== user.id) return;
        }
        if (event === "finished") {
          const { lessons } = data as LessonFinishedEvent;
          if (acc.role === "student") {
            const own = lessons.find((lesson) => lesson.id === acc.own.id);
            if (!own) return;
            data = { hasHw: own.hasHw };
          } else {
            data = { hasHw: lessons.some((lesson) => lesson.hasHw) };
          }
        }
        ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      const members = acc.role === "teacher" ? acc.slot.flatMap((lesson) => lesson.student?.userId ? [lesson.student.userId] : []) : [];
      let done = false;
      const sendPlatformPresence = async () => {
        if (!members.length) return;
        try {
          const users = await db.user.findMany({
            where: { id: { in: members }, role: "STUDENT", lastSeenAt: { gt: new Date(Date.now() - 70_000) } },
            select: { id: true },
          });
          if (!done) send("platformPresence", { online: users.map(({ id }) => id) });
        } catch { /* следующий пинг обновит статус */ }
      };

      const unsub = subscribe(ch, send);
      const unsubMeeting = subscribe(acc.role === "teacher" ? "meeting:" + acc.host.id : "practice:" + user.id, send);
      const studentId = acc.group ? null : acc.lesson.studentId;
      const groupId = acc.group ? acc.host.groupId ?? acc.lesson.groupId : null;
      const unsubChat = studentId ? subscribe(`chat:${studentId}`, send)
        : groupId ? subscribe(`group-chat-read:${groupId}`, send) : undefined;
      const opened = Date.now();
      journal(acc.host.id, user.id, acc.role, "open", 0, 200, trace);
      send("room", { channel, now: opened, trace });
      join(ch, user.id, conn);
      publish(ch, "presence", { online: confirmed(ch) });
      if (acc.role === "teacher") publish(ch, "classPositionRequest", {});
      void sendPlatformPresence();
      // раз в 20 секунд — пинг; заодно напоминаем всем, кто в классе (если чьё-то событие о входе потерялось)
      let lastPing = opened;
      const ping = setInterval(() => {
        try { ctrl.enqueue(enc.encode(": ping\n\n")); send("presence", { online: confirmed(ch), videoVersion: videoState(acc.host.id)?.version ?? "" }); void sendPlatformPresence();
          if (Date.now() - lastPing > 26000) journal(acc.host.id, user.id, acc.role, "heartbeat", Date.now() - lastPing, 0, trace);
          lastPing = Date.now();
        } catch {
          journal(acc.host.id, user.id, acc.role, "error", 0, 0, trace);
          cleanup();
        }
      }, 20000);
      // закрыть соединение — один раз (обрыв и отмена потока приходят оба)
      cleanup = () => { if (done) return; done = true; journal(acc.host.id, user.id, acc.role, "close", Date.now() - opened, 0, trace); clearInterval(ping); unsub(); unsubMeeting(); unsubChat?.(); leave(ch, user.id, conn); publish(ch, "presence", { online: confirmed(ch) }); };
      const abort = () => { cleanup(); try { ctrl.close(); } catch { /* уже закрыто */ } };
      req.signal.addEventListener("abort", abort, { once: true });
      if (req.signal.aborted) abort();
    },
    cancel() { cleanup(); },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}
