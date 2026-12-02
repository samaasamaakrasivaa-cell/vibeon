// Домашка записана на занятие, а не на урок. При смене урока чужие задания убираем в память урока,
// а при возврате достаём домашку именно этого урока.

export type HwFields = {
  taskIds: string[];
  extraTaskIds: string[];
  removedTaskIds: string[];
  taskOrder: string[];
  wordTraining: string[];
  teacherComment: string | null;
};

export type HwBook = Record<string, HwFields>;

const empty = (): HwFields => ({ taskIds: [], extraTaskIds: [], removedTaskIds: [], taskOrder: [], wordTraining: [], teacherComment: null });

const uniq = (ids: string[]) => [...new Set(ids)];

function cleanFields(value: Partial<HwFields> | null | undefined): HwFields {
  const row = value ?? {};
  return {
    taskIds: uniq((row.taskIds ?? []).filter((id) => typeof id === "string")),
    extraTaskIds: uniq((row.extraTaskIds ?? []).filter((id) => typeof id === "string")),
    removedTaskIds: uniq((row.removedTaskIds ?? []).filter((id) => typeof id === "string")),
    taskOrder: uniq((row.taskOrder ?? []).filter((id) => typeof id === "string")),
    wordTraining: uniq((row.wordTraining ?? []).filter((id) => typeof id === "string")),
    teacherComment: typeof row.teacherComment === "string" ? row.teacherComment : null,
  };
}

export function readHomeworkBook(value: unknown): HwBook {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, Partial<HwFields>>).map(([id, row]) => [id, cleanFields(row)]));
}

function unionFields(saved: HwFields, incoming: HwFields): HwFields {
  return {
    taskIds: uniq([...saved.taskIds, ...incoming.taskIds]),
    extraTaskIds: uniq([...saved.extraTaskIds, ...incoming.extraTaskIds]),
    removedTaskIds: uniq([...saved.removedTaskIds, ...incoming.removedTaskIds]),
    taskOrder: uniq([...saved.taskOrder, ...incoming.taskOrder]),
    wordTraining: saved.wordTraining.length ? saved.wordTraining : incoming.wordTraining,
    teacherComment: saved.teacherComment ?? incoming.teacherComment,
  };
}

const sameFields = (a: HwFields, b: HwFields) => JSON.stringify(cleanFields(a)) === JSON.stringify(cleanFields(b));

/** Оставляет в занятии домашку текущего урока, а задания других уроков прячет по их урокам. */
export function projectHomework(
  hw: HwFields & { byTemplate?: unknown },
  current: string,
  ownerOf: (taskId: string) => string | null,
): { active: HwFields; byTemplate: HwBook; changed: boolean } {
  const book = readHomeworkBook(hw.byTemplate);
  const buckets = new Map<string, HwFields>();
  const bucket = (templateId: string) => {
    const row = buckets.get(templateId) ?? empty();
    buckets.set(templateId, row);
    return row;
  };
  const place = (taskId: string, key: "taskIds" | "extraTaskIds" | "removedTaskIds" | "taskOrder") => {
    bucket(ownerOf(taskId) ?? current)[key].push(taskId);
  };
  for (const id of hw.taskIds) place(id, "taskIds");
  for (const id of hw.extraTaskIds) place(id, "extraTaskIds");
  for (const id of hw.removedTaskIds) place(id, "removedTaskIds");
  for (const id of hw.taskOrder) place(id, "taskOrder");

  const owners = new Set([...hw.taskIds, ...hw.extraTaskIds, ...hw.removedTaskIds, ...hw.taskOrder].map((id) => ownerOf(id)).filter((id): id is string => !!id));
  const noteOwner = owners.size === 1 && !owners.has(current) ? [...owners][0] : current;
  const notes = bucket(noteOwner);
  notes.wordTraining = hw.wordTraining;
  notes.teacherComment = hw.teacherComment;

  for (const [templateId, part] of buckets) book[templateId] = book[templateId] ? unionFields(book[templateId], cleanFields(part)) : cleanFields(part);
  const active = book[current] ? { ...book[current] } : empty();
  const before = readHomeworkBook(hw.byTemplate);
  const changed = !sameFields(cleanFields(hw), active) || JSON.stringify(before) !== JSON.stringify(book);
  return { active, byTemplate: book, changed };
}
