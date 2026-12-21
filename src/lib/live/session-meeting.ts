/** The block is stored in the shared class lesson. Older lessons implicitly
 * start with meeting 0 and need no write to enter the classroom. */
export type SessionMeeting = {
  startsAt: number;
  revision: string | null;
  sequence: number;
  startedAt: number | null;
  endedAt: number | null;
};

export type MeetingVersion = Pick<SessionMeeting, "startsAt" | "revision" | "sequence">;
export type MeetingAction = "start" | "end" | "next";

export function meetingVersion(session: SessionMeeting): MeetingVersion {
  return { startsAt: session.startsAt, revision: session.revision, sequence: session.sequence };
}

export function changeMeeting(
  session: SessionMeeting,
  expected: MeetingVersion,
  action: MeetingAction,
  now: number,
): { status: "stale" } | { status: "unchanged" | "updated"; session: SessionMeeting } {
  if (expected.startsAt !== session.startsAt || expected.revision !== session.revision) return { status:"stale" };
  if (action === "next" && expected.sequence === session.sequence - 1 &&
      session.startedAt !== null && session.endedAt === null) return { status:"unchanged", session };
  if (expected.sequence !== session.sequence) return { status:"stale" };

  if (action === "start") {
    if (session.endedAt !== null) return { status:"stale" };
    if (session.startedAt !== null) return { status:"unchanged", session };
    return { status:"updated", session:{ ...session, startedAt:now } };
  }
  if (action === "end") {
    if (session.endedAt !== null) return { status:"unchanged", session };
    return { status:"updated", session:{ ...session, endedAt:now } };
  }
  if (session.endedAt === null) return { status:"stale" };
  return { status:"updated", session:{ ...session, sequence:session.sequence + 1, startedAt:now, endedAt:null } };
}
