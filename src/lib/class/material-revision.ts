import { createHash } from "node:crypto";
import { isArchivedMaterial } from "../tasks/archived-material";
import { assignedHomeworkTasks } from "../tasks/homework-selection";
import { homeworkTaskIds, type classroomHomework } from "./homework-template";

type Assignment = ReturnType<typeof classroomHomework>;
type TaskRow = {
  id: string; templateId: string; type: string; title: string; section: string;
  rubricId: string | null; hidden: boolean; order: number; options: unknown;
};
export type MaterialTask = TaskRow & ({ content: string } | { contentDigest: string });
export type MaterialTemplate = { id: string; title: string; sections: unknown };

const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(record(value)[key])]));
}
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/**
 * Compact role-specific fingerprint of the material actually loaded by the class
 * page. It never uses an answer row, activity duration, notes, or unrelated live
 * state. Both the page and the polling endpoint project the same visible cards.
 * Polling supplies a SQL content digest instead of fetching the original texts.
 */
export function materialRevision({
  role, template, tasks, assignments, liveHidden = [],
}: {
  role: "teacher" | "student"; template: MaterialTemplate | null;
  tasks: MaterialTask[]; assignments: Assignment[]; liveHidden?: string[];
}) {
  const explicit = new Set(assignments.flatMap(homeworkTaskIds));
  const entries = tasks.filter(task => !isArchivedMaterial(task.section) || explicit.has(task.id)).map(task => {
    const homeworkOnly = isArchivedMaterial(task.section) || task.templateId !== template?.id;
    return { ...task, homeworkOnly, section: homeworkOnly ? "homework" : task.section };
  });
  const assigned = new Set(assignments.flatMap(assignment => assignedHomeworkTasks(entries, assignment).map(task => task.id)));
  const hidden = new Set(liveHidden);
  const rubrics = Array.isArray(template?.sections) ? template.sections.flatMap(value => {
    const { id, title } = record(value);
    return typeof id === "string" && id ? [[id, title]] : [];
  }) : [];
  const visible = entries.filter(task =>
    role === "teacher" || (!record(task.options).teacherOnly && !task.hidden &&
      (task.section !== "homework" || assigned.has(task.id)) &&
      (task.section !== "lesson" || !hidden.has(task.id) || assigned.has(task.id))));
  const cards = visible.sort((a, b) => cmp(a.id, b.id)).map(task => {
    const { tags: _tags, ...options } = record(task.options);
    if (role === "student") {
      delete options.teacherKey;
      if (record(options.help).hidden) delete options.help;
    }
    return [
      task.id, task.type, task.title, "contentDigest" in task ? task.contentDigest : sha(task.content),
      task.templateId, task.section, task.rubricId, task.hidden, task.order, canonical(options),
      role === "student" && task.section === "lesson" && hidden.has(task.id),
    ];
  });
  // The selection can change without rewriting a card (e.g. assigning a lesson
  // exercise as homework). Keep only visible IDs, never another learner's work.
  const assignmentCards = assignments.map(assignment => {
    // Manual assignment order is meaningful even without explicit taskOrder.
    // Automatic homework follows card order, not incidental database row order.
    const ordered = [...visible].sort((a, b) => Number(a.homeworkOnly) - Number(b.homeworkOnly) || a.order - b.order || cmp(a.id, b.id));
    const ids = assignedHomeworkTasks(ordered, assignment).map(task => task.id);
    const explicit = (assignment.taskOrder ?? []).filter(id => ids.includes(id));
    return [...explicit, ...ids.filter(id => !explicit.includes(id))];
  });
  return sha(JSON.stringify(canonical({
    templateId: template?.id ?? null, title: template?.title ?? null, rubrics,
    cards, assignmentCards,
  })));
}
