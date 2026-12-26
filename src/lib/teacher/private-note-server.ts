import "server-only";
import { db } from "../db";
import { isNoteCategory, noteLimit, normalizedNote } from "./private-note";

/** A note is private to the owning teacher. Lock the student's row so two category writes cannot discard each other. */
export async function writePrivateNote(teacherId: string, studentId: string, key: unknown, text: unknown, expected?: unknown) {
  if (!isNoteCategory(key) || typeof text !== "string" || text.length > noteLimit(key) ||
      (expected !== undefined && (typeof expected !== "string" || expected.length > noteLimit(key)))) {
    return { status: 400, error: "limit" } as const;
  }
  return db.$transaction(async tx => {
    const [row] = await tx.$queryRaw<{ privateNote: string | null; privateNotes: unknown }[]>`
      SELECT "privateNote", "privateNotes" FROM "Student" WHERE id=${studentId} AND "teacherId"=${teacherId} FOR UPDATE`;
    if (!row) return { status: 404, error: "not found" } as const;
    const notes = row.privateNotes && typeof row.privateNotes === "object" && !Array.isArray(row.privateNotes)
      ? { ...(row.privateNotes as Record<string, string>) } : {};
    const current = key === "general" ? row.privateNote ?? "" : typeof notes[key] === "string" ? notes[key] : "";
    const value = normalizedNote(key, text);
    // Retry after a lost response is idempotent. Do not replace another tab's newer value.
    if (expected !== undefined && current !== expected && current !== value) return { status: 409, error: "conflict", current } as const;
    if (current !== value) {
      if (key === "general") await tx.student.update({ where: { id: studentId }, data: { privateNote: value || null } });
      else {
        if (value) notes[key] = value; else delete notes[key];
        await tx.student.update({ where: { id: studentId }, data: { privateNotes: notes } });
      }
    }
    return { status: 200, value } as const;
  });
}
