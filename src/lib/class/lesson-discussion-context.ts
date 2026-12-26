import { materialAnswerOn } from "@/lib/tasks/image-answer";
import "server-only";
import type { Answer, Task } from "@prisma/client";
import { exerciseDiscussion, homeworkDiscussionRow, priorDiscussionNote } from "../homework-discussion";
import { isHomeworkDraft } from "../homework-review";
import type { WritingWork } from "../homework-writing";
import type { TaskOptions, TaskType } from "../tasks/catalog";
import { buildCrossword, parse } from "../tasks/parse";
import type { SavedTopic } from "./lesson-discussion";

type Exercise = Pick<Task, "id" | "type" | "title" | "content" | "options">;
type Part = { prompt: string; answer: string; key?: string };
const text = (value: unknown) => typeof value === "string" ? value : "";
const indices = (value: unknown) => Array.isArray(value) ? value.filter(Number.isInteger) as number[] : [];
const dict = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;

// Project just the learner-facing prompt and the selected response, never a
// serialized Answer, an answer key, an AI chat, a draft review or teacher notes.
function parts(task: Exercise, payload: unknown): Part[] {
  const isHighlight = task.type === "text" && (task.options as TaskOptions | null)?.markable;
  const p = parse(isHighlight ? "mark" : task.type as TaskType, task.content);
  const a = dict(payload), values = dict(a.val);
  if (materialAnswerOn(task)) return [{ key: "0", prompt: task.title, answer: text(values[0]) }];
  const one = (answer = "", prompt = task.title): Part[] => [{ prompt, answer }];
  switch (p.kind) {
    case "pairsArrow":
      return p.items.map(({ q, key }, i) => ({ prompt: key ? q + " · " + key : q, answer: text(values[i]), key: String(i) }));
    case "gaps": {
      let number = 0;
      return p.lines.flatMap((line, i) => {
        const prompt = line.map(s => s.t === "text" ? s.v : task.type === "errors" ? s.options?.[0] : "(" + (++number) + ") ___").join("");
        if (task.type === "errors") return [{ prompt, answer: text(dict(a.fix)[i]), key: String(i) }];
        return line.flatMap((s, j) => s.t === "gap" ? [{ prompt, answer: text(values[i + ":" + j]), key: i + ":" + j }] : []);
      });
    }
    case "lines": {
      if (task.type === "speak") return one("", p.items.join("\n"));
      if (task.type === "textorder") {
        const fixed = (task.options as TaskOptions | null)?.fixed ?? [];
        const order = indices(a.ord);
        return p.items.filter((_, i) => !fixed.includes(i)).map((_, i) => ({ prompt: task.title, answer: text(p.items[order[i]]) }));
      }
      return p.items.map((prompt, i) => ({ prompt: task.type === "dictation" ? task.title : prompt, answer: text(values[i]), key: String(i) }));
    }
    case "test":
      return p.qs.map(({ q, options }, i) => ({ prompt: q, answer: indices(dict(a.ans)[i]).map(j => options[j]).join(", ") }));
    case "tf":
      return p.items.map(({ s }, i) => ({ prompt: s, answer: text(dict(a.ans)[i]) }));
    case "pairs":
      return p.pairs.map(([prompt], i) => ({ prompt, answer: text(p.pairs[Number(dict(a.link)[i])]?.[1]) }));
    case "columns":
      return p.cols.flatMap(col => col.words.map(prompt => ({ prompt, answer: text(p.cols[Number(dict(a.place)[prompt])]?.name) })));
    case "sentences":
      return p.items.map((words, i) => ({ prompt: task.title, answer: indices(dict(a.built)[i]).map(j => words[j]).join(" ") }));
    case "words":
      if (task.type === "crossword") return buildCrossword(p.items).words.map(w => ({
        prompt: w.clue, answer: w.word.split("").map((_, i) =>
          text(dict(a.cell)[(w.across ? w.row : w.row + i) + "," + (w.across ? w.col + i : w.col)])).join(""),
      }));
      return p.items.map(({ word, hint }, i) => ({
        prompt: hint || task.title, answer: task.type === "picture"
          ? (Number.isInteger(dict(a.place)[word]) ? word + " → " + (Number(dict(a.place)[word]) + 1) : "")
          : indices(dict(a.built)[i]).map(j => word[j]).join(""),
      }));
    case "mark":
      return one(p.lines.flat().flatMap(s => s.t === "w" && dict(a.sel)[s.i] ? [s.v] : []).join(", "),
        p.lines.map(line => line.map(s => s.v).join("")).join("\n"));
    default:
      return task.type === "essay" ? [{ key: "text", prompt: task.content, answer: text(a.text) }] :
        task.type === "image" && (task.options as TaskOptions | null)?.answer ? (task.options as TaskOptions).images?.map((image, index) => ({
          key: String(index), prompt: image.caption || task.content, answer: text(values[index]),
        })) ?? [] :
        one("", ["record", "text"].includes(task.type) ? task.content : task.title);
  }
}

export function discussionContext(lessonId: string, task: Exercise, work: WritingWork, answer: Answer | undefined,
  generation: number, item?: number, followFirst = false): SavedTopic["context"] {
  const archive = work.history?.[task.id]?.[generation];
  const selected = archive?.answer ?? answer;
  const exercise = archive ? archive.exercise : work.exercises[task.id];
  const first = followFirst ? exercise?.attempts?.[0] : undefined;
  const payload = first ? task.type === "essay" ? first.values : { val: first.values } :
    !isHomeworkDraft(selected?.payload) ? dict(selected?.payload) : {};
  const rows = parts(task, payload);
  const single = item ? rows[item - 1] : rows.length === 1 ? rows[0] : undefined;
  if (item && !single) return;
  const row = single?.key && homeworkDiscussionRow(task, single.key) ? single.key : exerciseDiscussion;
  const thread = !archive && !first ? work.discussions?.[task.id]?.[row] : undefined;
  const teacher = thread?.messages.slice(thread.attemptStart ?? 0).findLast(m => m.author === "teacher");
  const review = selected?.shownToStudent ? text(dict(selected.teacherReview).comment) : "";
  // previousRecordings spans all homework generations. A recording kept
  // before the selected generation must never become its first submission.
  const after = work.history?.[task.id]?.[generation - 1]?.at;
  const past = followFirst ? work.previousRecordings?.[task.id]?.find(r =>
    (!generation || (after && r.at > after)) && (!archive || r.at < archive.at)) : undefined;
  const comment = first ? first.comment || first.legacyComment || first.feedback.note : past ? past.comment :
    [teacher?.text, teacher?.correction].filter(Boolean).join("\n") ||
    priorDiscussionNote(payload, row, exercise?.comment) || exercise?.published?.note || review;
  const audio = past?.recording ?? text(dict(payload).recording);
  const prefix = "/api/class/" + lessonId + "/recording/";
  const file = (task.type === "record" || task.type === "speak") && audio.startsWith(prefix)
    && /^[\w-]{24}\.(webm|ogg|mp4|wav)$/.test(audio.slice(prefix.length)) ? audio.slice(prefix.length) : undefined;
  const lines = (key: "prompt" | "answer") => {
    if (!rows.some(r => r[key])) return "";
    // A sentence with many gaps is shown once, with numbers matching the
    // answer list. Never repeat the entire paragraph for each missing word.
    if (key === "prompt" && ["gap", "drag", "dropdown"].includes(task.type))
      return [...new Set(rows.map(r => r.prompt))].join("\n");
    return rows.map((r, i) => (i + 1) + ". " + r[key]).join("\n");
  };
  return { generation, row, file, prompt: single?.prompt || (single ? "" : lines("prompt")) || task.title,
    answer: single ? single.answer : lines("answer"), comment: comment || undefined };
}
