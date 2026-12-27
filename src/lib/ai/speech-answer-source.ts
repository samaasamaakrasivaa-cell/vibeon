import "server-only";
import { createHash } from "node:crypto";

/** Identity of the saved audio and the exact transcript used to create its review. */
export function speechAnswerSource(payload: unknown): { fingerprint: string; transcript: string; recording: string | null } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const { recording, rec } = payload as { recording?: unknown; rec?: unknown };
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return null;
  const { recording: transcriptRecording, transcript } = rec as { recording?: unknown; transcript?: unknown };
  if (typeof transcript !== "string" || !transcript.trim()) return null;
  if (recording != null && (typeof recording !== "string" || !recording.trim())) return null;
  if ((recording ?? null) !== (transcriptRecording ?? null)) return null;

  const fingerprint = createHash("sha256").update(JSON.stringify([recording ?? null, transcript])).digest("hex");
  return { fingerprint, transcript, recording: typeof recording === "string" ? recording : null };
}
