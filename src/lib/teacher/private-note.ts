/** Shared limits for teacher-only notes. Do not silently truncate text at the server. */
export const NOTE_CATS = ["general", "interests", "work", "motivation", "learning", "behavior", "works", "mistakes", "personal", "agreements"] as const;
export type NoteCategory = (typeof NOTE_CATS)[number];
export const isNoteCategory = (key: unknown): key is NoteCategory => typeof key === "string" && (NOTE_CATS as readonly string[]).includes(key);
export const noteLimit = (key: NoteCategory) => key === "general" ? 5000 : 3000;
export const normalizedNote = (key: NoteCategory, text: string) => key !== "general" && !text.trim() ? "" : text;
