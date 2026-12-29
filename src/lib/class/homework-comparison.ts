import { isHomeworkArrow, reviewedArrowStatus } from "../homework-arrow";
import { isHomeworkDraft } from "../homework-review";
import { writingComplete, writingFeedback, writingValues, type WritingFeedback, type WritingValues, type WritingWork } from "../homework-writing";
import { aiDialogue } from "../tasks/homework-shape";

/** Use the recipient's own lesson, never the slot host or a template ID. */
export function homeworkComparisonUrl(lessonId: string, taskId: string, generation: number, learner?: string) {
  const params = new URLSearchParams({ tab: "homework", compare: taskId, generation: String(generation) });
  if (learner) params.set("learner", learner);
  return `/class/${encodeURIComponent(lessonId)}?${params}`;
}

type Lesson = { id: string; studentId: string | null };
type Task = { id: string; type: string; title?: string; content: string; options: unknown };
type Answer = { lessonInstanceId: string; taskId: string; studentId: string; status: string;
  payload: unknown; shownToStudent: boolean; teacherReview: unknown };
type Version = {
  recording?: string;
  rows?: { text: string; edited?: string; notes: { quote: string; replacement?: string; note?: string }[] }[];
  comments: string[];
};
export type Comparison = { title: string; previous?: Version; previousIsFirst?: boolean; current: Version };

function comments(...items: unknown[]) {
  return [...new Set(items.filter((item): item is string => typeof item === "string" && !!item.trim()))];
}

// Construct a closed, read-only view. Even published legacy objects may have
// provider metadata, private summaries and nested drafts that must stay on the server.
function writingVersion(keys: string[], values: WritingValues, feedback: WritingFeedback | undefined, ...notes: unknown[]): Version {
  const parsed = writingFeedback.safeParse(feedback);
  const review = parsed.success ? parsed.data : undefined;
  return {
    comments: comments(...notes, review?.note),
    rows: keys.map(key => {
      const field = review?.fields[key];
      const text = values[key];
      return {
        text, edited: field && field.text !== text ? field.text : undefined,
        notes: field?.spans.flatMap(({ start, end, replacement, note }) =>
          replacement !== undefined || note ? [{ quote: field.text.slice(start, end), replacement, note }] : []) ?? [],
      };
    }),
  };
}

function recordingFor(lesson: string, url: unknown) {
  const prefix = `/api/class/${lesson}/recording/`;
  return typeof url === "string" && url.startsWith(prefix) && /^[\w-]{24}\.(webm|ogg|mp4|wav)$/.test(url.slice(prefix.length)) ? url : undefined;
}

/** Called only after loadWritingHomework checked the session, exact lesson and active assignment. */
export function homeworkComparison(
  lesson: Lesson, task: Task, answer: Answer | undefined,
  work: WritingWork, generation?: number, publishedLanguage?: WritingFeedback,
): Comparison | null {
  const history = work.history?.[task.id] ?? [];
  if (!answer || answer.taskId !== task.id || answer.studentId !== lesson.studentId || answer.lessonInstanceId !== lesson.id ||
      isHomeworkDraft(answer.payload) || (generation !== undefined && generation !== history.length)) return null;
  const review = answer.teacherReview as { ok?: boolean; comment?: string } | null;
  const accepted = answer.status === "REVIEWED" && review?.ok === true;
  const title = task.title ?? "";
  const assignedAfter = history.length ? Date.parse(history.at(-1)?.at ?? "") : 0;

  if (task.type === "record" || task.type === "speak") {
    if (!accepted || aiDialogue(task)) return null;
    const recording = recordingFor(lesson.id, (answer.payload as { recording?: unknown } | null)?.recording);
    if (!recording) return null;
    const result: Comparison = { title, current: { recording, comments: comments(answer.shownToStudent ? review.comment : undefined) } };
    const recordings = work.previousRecordings?.[task.id] ?? [];
    const prior = recordings.at(-1);
    // Previous recordings predate the generation counter. Never pair a recording
    // from before "Assign again" with this assignment, even for the same learner.
    const earlier = recordingFor(lesson.id, prior?.recording);
    if (prior && earlier && earlier !== recording && (prior.review as { ok?: boolean } | null)?.ok === false &&
        Date.parse(prior.at) > assignedAfter) {
      // Reassignment keeps earlier recordings. An ambiguous date cannot prove this was the first.
      result.previousIsFirst = recordings.length === 1 || (assignedAfter > 0 &&
        recordings.slice(0, -1).every(item => Date.parse(item?.at) < assignedAfter));
      result.previous = { recording: earlier, comments: comments(prior.comment) };
    }
    return result;
  }

  const saved = work.exercises[task.id];
  if (saved?.revision || saved?.state === "returned" || review?.ok === false) return null;
  const values = writingValues(task, answer.payload);
  if (!writingComplete(values)) return null;
  const arrowStatus = isHomeworkArrow(task.type) && reviewedArrowStatus(task, answer.payload, work);
  // A resubmitted translation may have been accepted automatically or row by row.
  const resolved = arrowStatus && (arrowStatus === "AUTO_CHECKED" || arrowStatus === "REVIEWED") &&
    answer.status === arrowStatus && !answer.teacherReview;
  if (!resolved && (!accepted || !answer.shownToStudent || (saved?.state && saved.state !== "accepted"))) return null;
  const keys = Object.keys(values);
  const current = writingVersion(keys, values, publishedLanguage ?? (accepted ? saved?.published : undefined), saved?.comment, answer.shownToStudent ? review?.comment : undefined);
  const result: Comparison = { title, current };
  // "Assign again" clears exercises[task.id]. Never fall back to history or
  // scan backwards past a malformed snapshot or an incomplete legacy answer.
  const prior = saved?.attempts?.at(-1);
  if (prior && !prior.partial && prior.values && Object.keys(prior.values).length === keys.length &&
      keys.every(key => typeof prior.values[key] === "string" && prior.values[key].trim()) &&
      prior.feedback?.correct === false) {
    result.previousIsFirst = saved?.attempts?.length === 1 && Date.parse(prior.returnedAt) > assignedAfter;
    result.previous = writingVersion(keys, prior.values, prior.feedback, prior.comment, prior.legacyComment);
  }
  return result;
}

/** 03/04 server-side card hint, only for an already authorized, assigned task.
 * Pass just the boolean and the URL to the client. The private route checks again. */
export function hasHomeworkComparison(lesson: Lesson, task: Task, answer: Answer | undefined, work: WritingWork) {
  const speech = task.type === "record" || task.type === "speak";
  if (!(speech ? work.previousRecordings?.[task.id]?.length : work.exercises[task.id]?.attempts?.length)) return false;
  return !!homeworkComparison(lesson, task, answer, work)?.previous;
}
