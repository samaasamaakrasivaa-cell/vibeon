import { savedEntry } from "@/lib/tasks/saved-entry";
import { lessonTranslateEnabled } from "@/lib/ai/gateway";
import { archivedMaterialSections, isArchivedMaterial } from "@/lib/tasks/archived-material";
import { publicLearnerAnswer } from "@/lib/class/lesson-answers";
import { meetingAvailable, meetingsEnabled, readMeeting } from "@/lib/live/meeting-server";
import { hasHomeworkComparison } from "@/lib/class/homework-comparison";
import { priorityState } from "@/lib/homework-priority";
import { priorityEnabled, lockedAssignments, examInProgress } from "@/lib/homework-priority-server";
import { projectImageAnnotations } from "@/lib/class/image-annotations";
import { chatReadReceipts, messageForViewer, type ChatScope } from "@/lib/chat/reads";
import { getCatalog } from "@/lib/awards/catalog-db";
import { personalMessage } from "@/lib/chat/messages";
import { ActivityPing } from "@/components/ActivityPing";
import { notFound } from "next/navigation";
import { ClassRoom, type AiCheck, type Review } from "@/components/class/ClassRoom";
import type { HomeworkHistoryEntry } from "@/components/class/HomeworkTimeline";
import type { BObj } from "@/components/class/Board";
import type { Answers } from "@/components/tasks/store";
import { requireUser } from "@/lib/auth/session";
import { linkedPolicy } from "@/lib/linked-runtime";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { classAccess } from "@/lib/live/access";
import { loadLesson } from "@/lib/teacher/builder-data";
import { parse } from "@/lib/tasks/parse";
import { hhmm } from "@/lib/time";
import { nextStudentLesson } from "@/lib/student/next-lesson";
import { summarizeDiscussions } from "@/lib/homework-discussion";
import { homeworkFor, homeworkTimeline } from "@/lib/homework";
import { homeworkPlanVersion } from "@/lib/homework-milestones";
import { planFlags } from "@/lib/study/plan-flags";
import { writingField, legacyWritingReturn, readWritingWork, unfinishedReview } from "@/lib/homework-writing";
import { currentWritingPublication, hasPartialReview } from "@/lib/homework-writing-server";
import { currentSpeaking4Publication, currentSpeaking4Publications } from "@/lib/speaking4-review-server";
import { reviewedArrowStatus } from "@/lib/homework-arrow";
import { currentHomeworkAnswers, isAssignedHomeworkTask } from "@/lib/homework-review";
import { assignedHomeworkTasks } from "@/lib/tasks/homework-selection";
import { preserveHomeworkBeforeTemplateChange, restoreArchivedHomework } from "@/lib/class/apply-homework-template";
import { classroomHomework, homeworkTaskIds } from "@/lib/class/homework-template";
import { publicClassState } from "@/lib/class/public-state";
import { lessonLinks } from "@/lib/class/lesson-discussion";
import { lockedExamTasks, prioritySnapshot } from "@/lib/class/homework-priority-server";
import { isEmptyPayload } from "@/lib/class/carry";
import { loadClassAnswers } from "@/lib/class/load-answers";
import { materialRevision } from "@/lib/class/material-revision";
import { hadWrongTry, isFinal, progressOf } from "@/lib/tasks/progress";
import type { TaskOptions, TaskType } from "@/lib/tasks/catalog";

export const metadata = { title: "Урок" };
export const dynamic = "force-dynamic";

/** Класс: урок в реальном времени для учителя и ученика. */
export default async function ClassPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; addhw?: string; preview?: string; err?: string; learner?: string; historyFrom?: string; compare?: string; generation?: string }> }) {
  const { lang } = await getT();
  const user = await requireUser();
  const { id } = await params;
  const acc = await classAccess(id, user);
  if (!acc) notFound();
  // «Как видит ученик»: учитель открывает урок глазами ученика — только просмотр, без отправки действий
  const preview = acc.role === "teacher" && (await searchParams).preview === "student";
  const { lesson, host, slot, group } = acc;
  const role: "teacher" | "student" = preview ? "student" : acc.role;
  const live = publicClassState(host.live);
  const teacherUser = await db.user.findUnique({ where: { id: lesson.teacherId ?? "" }, include: { teacherProfile: true } });
  if (!teacherUser) notFound();
  // урок не выбран — остаётся закреплённый в прошлый раз у этого ученика (у группы — у группы); учитель сменит его кнопкой «Другой урок»
  let templateId = host.templateId;
  if (acc.role === "teacher" && !preview && !templateId && (host.groupId || host.studentId)) {
    const who = host.groupId ? { groupId: host.groupId } : { studentId: host.studentId, groupId: null };
    const prev = await db.lessonInstance.findFirst({
      where: { ...who, teacherId: teacherUser.id, status: { not: "CANCELLED" },
        startsAt: { lte: new Date(Math.min(host.startsAt.getTime(), Date.now())) },
        template: { unit: { course: { teacherId: teacherUser.id } },
          AND: slot.flatMap(m => m.studentId ? [{ recipients: { some: { studentId: m.studentId } } }] : []) } },
      orderBy: { startsAt: "desc" }, select: { templateId: true },
    });
    const inherited = prev?.templateId;
    if (inherited) {
      const slotIds = slot.map((x) => x.id);
      templateId = await db.$transaction(async (tx) => {
        await restoreArchivedHomework(tx, slotIds);
        const current = await tx.lessonInstance.findUniqueOrThrow({ where: { id: host.id }, select: { templateId: true } });
        if (current.templateId) return current.templateId;
        await preserveHomeworkBeforeTemplateChange(tx, slotIds, inherited, teacherUser.id);
        await tx.lessonInstance.updateMany({ where: { id: { in: slotIds } }, data: { templateId: inherited } });
        return inherited;
      });
    }
  }
  const data = templateId ? await loadLesson(templateId) : null;
  // групповое занятие: учитель видит уроки всех учеников, ученик — только свой
  const ids = role === "teacher" ? slot.map((x) => x.id) : [lesson.id];
  // Read published feedback and the original answer from the same database snapshot.
  const writingSnapshotAt = Date.now();
  const homeworkSnapshot = db.$transaction([
    db.lessonInstance.findMany({ where: { id: { in: ids } },
      select: { id: true, studentId: true, templateId: true, live: true, homework: true } }),
    db.answer.findMany({ where: { lessonInstanceId: { in: ids } } }),
    db.aiReview.findMany({
      where: { teacherId: teacherUser.id, lessonInstanceId: { in: ids }, taskType: "lesson_writing", status: "published" },
      select: { taskId: true, studentId: true, lessonInstanceId: true, createdAt: true, final: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
  ], { isolationLevel: "RepeatableRead" });
  const [[memberSnapshots, answersSnapshot, publications], allWords, messages, templates, grp] = await Promise.all([
    homeworkSnapshot,
    db.word.findMany({ where: { sourceLessonId: { in: ids } }, orderBy: { createdAt: "asc" } }),
    lesson.studentId && !group ? db.message.findMany({ where: { studentId: lesson.studentId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 }) : [],
    role === "teacher" ? db.lessonTemplate.findMany({ where: { unit: { course: { teacherId: teacherUser.id } } }, include: { unit: { include: { course: true } } }, orderBy: [{ unit: { course: { order: "asc" } } }, { unit: { order: "asc" } }, { order: "asc" }] }) : [],
    group && (host.groupId ?? lesson.groupId) ? db.group.findUnique({ where: { id: (host.groupId ?? lesson.groupId)! }, select: { title: true, callLink: true, messages: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 60 } } }) : null,
  ]);
  const { rows: rows0, allRows, carriedFrom } = await loadClassAnswers(slot, ids, templateId, host.startsAt, answersSnapshot);
  const snapshotByLesson = new Map(memberSnapshots.map((member) => [member.id, member]));
  const lessonSnapshot = snapshotByLesson.get(lesson.id);
  if (!lessonSnapshot || lessonSnapshot.studentId !== lesson.studentId) notFound();
  // домашка прошлого урока этого ученика — чтобы на этом уроке разобрать ошибки (индивидуальные уроки)
  const prevHw = !group && lesson.studentId ? await (async () => {
    const items = (await homeworkFor({ studentId: lesson.studentId! })).filter((h) => h.lesson.id !== lesson.id && h.lesson.startsAt < lesson.startsAt);
    const h = items.sort((a, b) => +b.lesson.startsAt - +a.lesson.startsAt)[0];
    if (!h) return null;
    const errors = h.assignedTasks.filter((tk) => {
      const a = h.lesson.answers.find((x) => x.taskId === tk.id)?.payload as Record<string, unknown> | undefined;
      if (!a) return false;
      if (hadWrongTry(tk, a)) return true; // ошибался по пути (красные точки), даже если потом исправил
      if (!isFinal({ options: (tk.options ?? {}) as TaskOptions }, a)) return false;
      const st = progressOf({ ...tk, type: tk.type as TaskType, options: (tk.options ?? {}) as TaskOptions }, a);
      return !!st && st.some((x) => x === "bad" || (a.checked === true && x === "todo"));
    }).length;
    return { id: h.lesson.id, date: h.lesson.startsAt.toLocaleDateString(lang === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "long", timeZone: user.timezone }), done: h.essential.done, total: h.essential.total, errors };
  })() : null;
  // чат группового урока: имена всех участников
  const chatNames: Record<string, string> = Object.fromEntries(slot.filter((x) => x.student?.userId).map((x) => [x.student!.userId!, x.student!.name]));
  // ответы, проверки и слова — по ученикам
  const pack = (sid: string | null) => {
    const rows = allRows.filter((a) => a.studentId === sid);
    return {
      answers: Object.fromEntries(rows.filter((a) => Object.keys((a.payload as object) ?? {}).length).map((a) => [a.taskId, a.payload as Record<string, unknown>])) as Answers,
      statuses: Object.fromEntries(rows.map((a) => [a.taskId, a.status])) as Record<string, string>,
      times: Object.fromEntries(rows.filter((a) => a.lessonMs || a.hwMs).map((a) => [a.taskId, [a.lessonMs, a.hwMs]])) as Record<string, [number, number]>,
      reviews: Object.fromEntries(rows.filter((a) => a.teacherReview).map((a) => [a.taskId, a.teacherReview as Review])),
      aiDrafts: role === "teacher" ? Object.fromEntries(rows.filter((a) => a.aiDraft).map((a) => [a.taskId, a.aiDraft as AiCheck])) : {},
      words: allWords.filter((w) => w.studentId === sid).map((w) => ({ id: w.id, word: w.word, translation: w.translation, definition:w.definition, example: w.example, hasOwnExample: !!w.ownExample, level: w.level })),
      note: slot.find((x) => x.studentId === sid)?.studentNote ?? "",
    };
  };
  const members = slot.filter((x) => x.student).map((x) => ({ sid: x.student!.id, instanceId: x.id, userId: x.student!.userId, name: [x.student!.name, x.student!.lastName].filter(Boolean).join(" "), gender: x.student!.gender }));
  // Продолженные с другого урока ответы видны в задании, но сами по себе не требуют проверки этой домашки.
  const homeworkReviewStatuses = role === "teacher" ? Object.fromEntries(members.map((m) => [
    m.sid, Object.fromEntries(currentHomeworkAnswers(rows0, m.instanceId, m.sid)
      .filter((answer) => !isEmptyPayload(answer.payload))
      .map((answer) => [answer.taskId, answer.status])),
  ])) : undefined;
  const groupReviewAssignments = group && role === "teacher" ? Object.fromEntries(memberSnapshots.flatMap((member) =>
    member.studentId ? [[member.studentId, classroomHomework(member.homework, member.live, member.templateId)] as const] : [],
  )) : undefined;
  const homeworkAssignment = classroomHomework(lessonSnapshot.homework, lessonSnapshot.live, lessonSnapshot.templateId);
  const writingExercises = role === "student" && !preview ? readWritingWork(lessonSnapshot.live).exercises : {};
  const currentTasks = (data?.tasks ?? []).map(task => ({ ...task, sourceTitle: data?.l.title }));
  const currentIds = new Set(currentTasks.map((task) => task.id));
  const historicalIds = [...new Set([homeworkAssignment, ...Object.values(groupReviewAssignments ?? {})].flatMap(homeworkTaskIds))]
    .filter((taskId) => !currentIds.has(taskId));
  const historical = historicalIds.length ? await db.task.findMany({
    where: { id: { in: historicalIds }, template: { unit: { course: { teacherId: teacherUser.id } } } },
    include: { template: { select: { title: true } } },
  }) : [];
  const tasks = [...currentTasks, ...historical.map((task) => ({
    id: task.id, type: task.type as TaskType, title: task.title, content: task.content, options: (task.options ?? {}) as TaskOptions,
    section: "homework" as const, rubricId: null, hidden: task.hidden, homeworkOnly: true,
    archivedMaterial: isArchivedMaterial(task.section), sourceTitle: task.template.title,
    ...(role === "teacher" ? { sourceTemplateId: task.templateId } : {}),
  }))];
  const assigned = new Set(assignedHomeworkTasks(tasks, homeworkAssignment).map((task) => task.id));
  // Fingerprint the same rows the rendered material came from, not a second
  // read which may already contain an edit that the current page cannot see.
  const revision = materialRevision({
    role, template: data?.l ?? null, tasks: [...(data?.l.tasks ?? []).filter(task => !isArchivedMaterial(task.section)), ...historical],
    assignments: [...memberSnapshots].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      .map(member => classroomHomework(member.homework, member.live, member.templateId)),
    liveHidden: live.hidden,
  });
  // Never project an earlier lesson's inherited answers into a new assignment.
  for (const member of memberSnapshots) {
    const selection = classroomHomework(member.homework, member.live, member.templateId);
    const ownIds = new Set(assignedHomeworkTasks(tasks, selection).map((task) => task.id));
    for (let i = allRows.length - 1; i >= 0; i--) {
      const row = allRows[i];
      if (row.lessonInstanceId !== member.id || !ownIds.has(row.taskId)) continue;
      const saved = rows0.find((item) => item.lessonInstanceId === member.id && item.taskId === row.taskId && item.studentId === row.studentId);
      if (saved) allRows[i] = saved;
      else allRows.splice(i, 1);
    }
  }
  // Removed ordinary lesson cards are still accessible in a read-only history
  // panel, but only to the member with a saved answer (or their teacher).
  // Previously assigned cards instead remain in the normal homework flow.
  // A publication can refer to a carried answer with no local Answer row.
  const savedHistoryIds = [...new Set([...rows0.map(row => row.taskId), ...publications.flatMap(p => p.taskId ? [p.taskId] : [])])];
  const archivedRows = savedHistoryIds.length ? await db.task.findMany({ where: {
    id: { in: savedHistoryIds }, section: { in: archivedMaterialSections }, template: { unit: { course: { teacherId: teacherUser.id } } },
  }, orderBy: [{ order: "asc" }, { id: "asc" }] }) : [];
  const archivedHistory = Object.fromEntries(memberSnapshots.flatMap(member => {
    if (!member.studentId) return [];
    const assignment = classroomHomework(member.homework, member.live, member.templateId);
    const memberAnswers = new Map(currentHomeworkAnswers(rows0, member.id, member.studentId).map(row => [row.taskId, row]));
    const cards = archivedRows.flatMap(task => {
      const answer = memberAnswers.get(task.id);
      const writing = publications.flatMap(p => {
        if (p.lessonInstanceId !== member.id || p.studentId !== member.studentId || p.taskId !== task.id ||
            !p.final || typeof p.final !== "object" || Array.isArray(p.final)) return [];
        const fields = Object.values(p.final).flatMap(value => {
          const result = writingField.safeParse(value);
          return result.success && !result.data.spans.some(span => span.ai) ? [result.data] : [];
        });
        return fields.length ? [fields] : [];
      });
      if (!writing.length && (!answer || isAssignedHomeworkTask(task, assignment))) return [];
      const options = (task.options ?? {}) as TaskOptions;
      if (role === "student" && (task.hidden || options.teacherOnly || live.hidden?.includes(task.id))) return [];
      return [{ task: { id: task.id, type: task.type as TaskType, title: task.title, content: task.content,
        options: role === "teacher" ? options : { ...options, teacherKey: undefined, help: options.help?.hidden ? undefined : options.help } },
        writing, answer: !answer ? {} : role === "teacher" ? (answer.payload as Record<string, unknown>) : publicLearnerAnswer(answer.payload as Record<string, unknown>),
        review: answer && (role === "teacher" || answer.shownToStudent) ? (answer.teacherReview as Review | null) : null }];
    });
    return [[member.studentId, cards] as const];
  }));
  const visibleTasks = role === "teacher" ? tasks : tasks.filter((task) =>
    !task.options?.teacherOnly && !task.hidden &&
    (task.section !== "lesson" || !live.hidden?.includes(task.id) || assigned.has(task.id)) &&
    (task.section !== "homework" || assigned.has(task.id)),
  ).map((task) => !task.options?.teacherKey && !task.options?.help?.hidden ? task : {
    ...task, options: { ...task.options, teacherKey: undefined, help: task.options?.help?.hidden ? undefined : task.options?.help },
  });
  // Project the recovery without writing during a page load. Both roles must
  // see the same open answer, including in the group member's review filters.
  const visibleById = new Map(visibleTasks.map((task) => [task.id, task]));
  for (const answer of rows0) {
    const member = snapshotByLesson.get(answer.lessonInstanceId);
    const task = visibleById.get(answer.taskId);
    if (!member || member.studentId !== answer.studentId || !task) continue;
    const work = readWritingWork(member.live);
    if (answer.status === "NEEDS_REVIEW" && !answer.teacherReview) {
      const status = reviewedArrowStatus(task, answer.payload, work);
      if (status && status !== answer.status) {
        answer.status = status;
        if (homeworkReviewStatuses?.[answer.studentId]?.[task.id]) homeworkReviewStatuses[answer.studentId][task.id] = status;
      }
    }
    if (answer.status !== "REVIEWED") continue;
    const legacy = legacyWritingReturn(task, work.exercises[task.id], answer);
    if (legacy && member.id === lesson.id && role === "student" && !preview) writingExercises[task.id] = legacy;
    const resumed = unfinishedReview(task, work.exercises[task.id], answer);
    if (!resumed) continue;
    work.exercises[task.id] = resumed;
    answer.teacherReview = null;
    answer.status = "DRAFT";
    if (member.studentId && homeworkReviewStatuses?.[member.studentId]?.[task.id])
      homeworkReviewStatuses[member.studentId][task.id] = "DRAFT";
  }
  const visibleIds = new Set(visibleById.keys());
  // Hints only. The writing endpoint verifies the current answer, generation and text.
  const writingHints: Record<string, number> = {};
  for (const p of publications) {
    if (!p.taskId || !visibleIds.has(p.taskId) || !p.lessonInstanceId ||
        !p.studentId || snapshotByLesson.get(p.lessonInstanceId)?.studentId !== p.studentId) continue;
    writingHints[JSON.stringify([p.studentId, p.taskId])] ??= p.createdAt.getTime();
  }
  const savedHomeworkAnswers = new Map((role === "student" ? currentHomeworkAnswers(rows0, lesson.id, lesson.studentId) : [])
    .filter((answer) => visibleIds.has(answer.taskId) && !isEmptyPayload(answer.payload)).map((answer) => [answer.taskId, answer]));
  const priorityEditing = role==="teacher" && !preview && priorityEnabled();
  const studentHomework = acc.role === "student" && ["PLANNED", "DONE"].includes(lesson.status);
  const ownAssigned = studentHomework ? visibleTasks.filter(task => assigned.has(task.id)).map(task => task.id) : [];
  const locked = await lockedAssignments(db, ownAssigned);
  const protectedIds = priorityEditing ? await lockedExamTasks(db, teacherUser.id,
    [...currentTasks.map(task => ({ ...task, templateId: templateId! })), ...historical]) : [];
  const assignmentPriorities = role === "teacher" && !preview ? Object.fromEntries(memberSnapshots.filter(m => m.studentId).map(m =>
    [m.id, prioritySnapshot(m.live, m.homework, m.templateId, m.studentId, protectedIds)])) : undefined;
  const discussionByLesson = Object.fromEntries(memberSnapshots.map((member) => {
    const assignment = member.studentId ? groupReviewAssignments?.[member.studentId] ?? homeworkAssignment : homeworkAssignment;
    const visible = new Set(assignedHomeworkTasks(visibleTasks, assignment)
      .filter((task) => !task.options?.teacherOnly).map((task) => task.id));
    const work = readWritingWork(member.live);
    return [member.id, {
      priorities:Object.fromEntries([...visible].map(id=>[id,{...priorityState(member.live,id,work.history?.[id]?.length??0),
        editable:priorityEditing && !protectedIds.includes(id) && !examInProgress(member.live,id)}])),
      ...summarizeDiscussions(work.discussions, role, visible),
      compareIds: !preview ? visibleTasks.flatMap(task => visible.has(task.id) &&
        hasHomeworkComparison(member, task, rows0.find(a => a.lessonInstanceId === member.id && a.taskId === task.id &&
          a.studentId === member.studentId), work) ? [task.id] : []) : [],
      links: lessonLinks(work, visible, { studentId: member.studentId, teacherId: teacherUser.id, groupId: lesson.groupId }),
      previousRecordings: Object.fromEntries(Object.entries(work.previousRecordings ?? {}).filter(([id]) => visible.has(id))
        .map(([id, entries]) => [id, entries.map(({ at, recording, comment }) => ({ at, recording, comment }))])),
      bookmarks: (work.bookmarks ?? []).filter((id) => visible.has(id)),
      history: Object.fromEntries(Object.entries(work.history ?? {}).filter(([id]) => visible.has(id)).map(([id, entries]) =>
        [id, entries.map(({ at, answer, exercise, publication, speaking4 }) => ({
          at, publication,
          payload: role === "teacher" ? answer.payload as Record<string, unknown> : publicLearnerAnswer(answer.payload as Record<string, unknown>), speaking4, attempts: exercise?.attempts,
          comment: exercise?.comment ?? (role === "teacher" || answer.shownToStudent ? (answer.teacherReview as { comment?: string } | null)?.comment : undefined),
        }))])),
      acceptedRows: Object.fromEntries(Object.entries(work.acceptedRows ?? {}).filter(([id]) => visible.has(id))),
      approved: Object.entries(work.exercises).flatMap(([id, exercise]) => visible.has(id) && exercise.state === "accepted" ? [id] : []),
    }];
  }));
  // A group shares its host's live state. Only project the signed-in learner's
  // own visible assignment versions, never the host's raw milestones.
  const homeworkSupport = studentHomework ? {
    ...planFlags(),
    locked: ownAssigned.filter(id => locked.has(id) || examInProgress(lessonSnapshot.live, id)),
    versions: Object.fromEntries(ownAssigned.map(id =>
      [id, homeworkPlanVersion(lessonSnapshot.live, id, discussionByLesson[lesson.id]?.history[id]?.length ?? 0)])),
  } : undefined;
  const withAssignment = (sid: string) => {
    const assignment = groupReviewAssignments?.[sid];
    return !!assignment && (assignedHomeworkTasks(tasks, assignment).some((task) => !task.options?.teacherOnly) || assignment.wordTraining.length > 0);
  };
  const { learner, historyFrom, err, compare, generation } = await searchParams;
  const initialHomeworkSid = role === "teacher" && group
    ? members.find((member) => member.sid === learner)?.sid
      ?? members.find((member) => member.instanceId === lesson.id && withAssignment(member.sid))?.sid
      ?? members.find((member) => withAssignment(member.sid))?.sid
    : undefined;
  const homeworkHistory: HomeworkHistoryEntry[] = [];
  const homeworkHistoryMembers = new Map(members.map(({ sid, name }) => [sid, name]));
  const historyGroup = group ? host.groupId ?? lesson.groupId : null;
  if (group ? historyGroup : lesson.studentId) {
    const timeline = await homeworkTimeline({
      teacherId: teacherUser.id,
      ...(role === "teacher" ? { groupId: historyGroup } : {}),
      ...(role === "teacher" && group ? {} : { studentId: lesson.studentId }),
    });
    const dateFormat = new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : "en-US", {
      day: "numeric", month: "short", timeZone: user.timezone,
    });
    const longDateFormat = new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : "en-GB", {
      day: "numeric", month: "long", timeZone: user.timezone,
    });
    for (const item of timeline) {
      const { id, slotId, startsAt, student } = item.lesson;
      if (!student) continue;
      if (role === "teacher" && group) homeworkHistoryMembers.set(student.id, [student.name, student.lastName].filter(Boolean).join(" "));
      homeworkHistory.push({ id, slotId, sid: student.id, blocked: item.essential.blocked, optional:item.optional, practice:item.words, done: item.essential.done, total: item.essential.total, remaining: item.essential.remaining, title: item.title,
        course: item.courseTitle, state: item.needs ? "review" : item.essentialReady ? "checked" : item.state, needsRevision: item.actions.some(a=>a.priority==="essential" && a.phase==="revision"), date: dateFormat.format(startsAt), longDate: longDateFormat.format(startsAt) });
    }
  }
  const writingCards = Object.fromEntries(memberSnapshots.map((member) => {
    const work = readWritingWork(member.live);
    const assignment = member.studentId ? groupReviewAssignments?.[member.studentId] ?? homeworkAssignment : homeworkAssignment;
    const answers = new Map(currentHomeworkAnswers(rows0, member.id, member.studentId).map((answer) => [answer.taskId, answer]));
    const entries = visibleTasks.flatMap((task) => {
      if (!isAssignedHomeworkTask(task, assignment)) return [];
      const answer = answers.get(task.id);
      const exercise = legacyWritingReturn(task, work.exercises[task.id], answer) ?? work.exercises[task.id];
      const publication = currentWritingPublication(work, task, answer);
      const speaking4 = currentSpeaking4Publication(work, task, answer);
      const speaking4Slots = currentSpeaking4Publications(work, task, answer);
      const resumePartial = role === "teacher" && !preview && hasPartialReview(member.id, work, task, answer);
      if (!exercise && !publication && !speaking4 && !speaking4Slots && !resumePartial) return [];
      const marked = role === "teacher" && exercise?.state === "accepted";
      const returned = exercise?.state === "returned";
      const accepted = exercise?.state === "accepted";
      return exercise?.state || exercise?.comment || publication || speaking4 || speaking4Slots || resumePartial
        ? [[task.id, { resumePartial, comment: exercise?.comment, submitted: !!exercise?.state, marked, returned, accepted, publication, speaking4, speaking4Slots }] as const] : [];
    });
    return [member.id, Object.fromEntries(entries)];
  }));
  const answersRows = allRows.filter((a) => a.studentId === lesson.studentId && (role === "teacher" || visibleIds.has(a.taskId)));
  const words = allWords.filter((w) => w.studentId === lesson.studentId);
  const answers: Answers = Object.fromEntries(answersRows.flatMap((a) => {
    const raw = (a.payload ?? {}) as Record<string, unknown>;
    const payload = role === "teacher" ? raw : publicLearnerAnswer(raw);
    return Object.keys(payload).length ? [[a.taskId, payload] as const] : [];
  }));
  const statuses = Object.fromEntries(answersRows.map((a) => [a.taskId, a.status]));
  // активное время ученика над заданиями: на уроке / вне урока (домашка) — учителю
  const times = role === "teacher" ? Object.fromEntries(answersRows.filter((a) => a.lessonMs || a.hwMs).map((a) => [a.taskId, [a.lessonMs, a.hwMs]])) as Record<string, [number, number]> : {};
  const reviews = Object.fromEntries(answersRows.filter((a) => (role === "teacher" || a.shownToStudent) && a.teacherReview).map((a) => [a.taskId, a.teacherReview as Review]));
  // черновики проверки ИИ видит только учитель
  const aiDrafts = role === "teacher" ? Object.fromEntries(answersRows.filter((a) => a.aiDraft).map((a) => [a.taskId, a.aiDraft as AiCheck])) : {};
  const lessonWords = visibleTasks.filter((x) => x.type === "wordset" && !("homeworkOnly" in x)).flatMap((x) => { const p = parse("wordset", x.content); return p.kind === "wordset" ? p.items.map((item, index) => ({ ...item, taskId: x.id, index })) : []; });
  // Never re-parent a personal word saved in another lesson. Only the learner
  // receives a membership bit, never the other card, its id or personal notes.
  const alreadySaved: Record<string,{hasOwnExample:boolean}> = {};
  const terms = lessonWords.filter(e=>e.definition!==undefined);
  if (role==="student" && lesson.studentId && terms.length) {
    const matches=await db.word.findMany({
      where:{studentId:lesson.studentId,student:{userId:user.id},word:{in:[...new Set(terms.map(e=>e.word.replace(/\s+/g," ")))],mode:"insensitive"},
        OR:[{sourceLessonId:null},{sourceLessonId:{notIn:ids}}]},
      select:{word:true,translation:true,definition:true,example:true,ownExample:true},
    });
    for (const entry of terms) {
      const match = savedEntry(matches, entry);
      if (match) alreadySaved[entry.taskId+":"+entry.index] = { hasOwnExample: !!match.ownExample };
    }
  }
  const chatGroupId = group ? host.groupId ?? lesson.groupId : null;
  const chatScope: ChatScope | null = chatGroupId ? `group:${chatGroupId}` : lesson.studentId ? `personal:${lesson.studentId}` : null;
  const chatReads = chatScope && !preview ? chatReadReceipts(user.notify, chatScope) : undefined;
  const tz = user.timezone;
  const loc = lang === "ru" ? "ru-RU" : "en-GB";
  const now = new Date();
  const nextLesson = acc.role === "student" && acc.own.status === "DONE" && acc.own.finishedAt
    ? await nextStudentLesson(user.id, now) : null;
  const roadmap = lesson.studentId && !group ? await db.roadmap.findFirst({ where: { studentId: lesson.studentId, approvedAt: { not: null } }, orderBy: { createdAt: "desc" } }) : null;
  const board = (host.board as { pages?: BObj[][] })?.pages ?? [[]];
  const hiddenOnLesson = new Set(live.hidden);
  const imageAnnotations = projectImageAnnotations(host.board, visibleTasks.filter((task) =>
    task.section === "lesson" && !task.hidden && (role === "teacher" || !hiddenOnLesson.has(task.id)),
  ), { id: user.id, teacher: role === "teacher" });
  return (
    <>
    {role === "student" && !preview && <ActivityPing cls presence />}
    <ClassRoom
      d={{
        practiceEnabled:studentHomework && process.env.SESSION_PRACTICE !== "off",
        meeting:role === "teacher" && meetingsEnabled() && meetingAvailable(lesson) && !slot.some(l => l.status === "DONE" && !meetingAvailable(l))
          ? readMeeting(host) : undefined,
        id, linkedCriteria: role === "teacher" && (await linkedPolicy(db)).enabled, translateV2: lessonTranslateEnabled(), templateId: templateId, materialRevision: revision, role, me: { id: user.id, name: user.name }, ...(preview ? { preview: true } : {}),
        ...(group ? { group: { title: grp?.title ?? members.map((m) => m.name.split(" ")[0]).join(", "), members: role === "teacher" ? members : members.filter((m) => m.instanceId === lesson.id) } } : {}),
        ...(group && role === "teacher" ? { byStudent: Object.fromEntries(members.map((m) => [m.sid, pack(m.sid)])) } : {}),
        teacher: { id: teacherUser.id, name: teacherUser.name, lastName: teacherUser.lastName },
        student: lesson.student && !(group && role === "teacher") ? { id: lesson.student.id, userId: lesson.student.userId, name: lesson.student.name, lastName: lesson.student.lastName, level: lesson.student.level, course: lesson.student.course, gender: lesson.student.gender } : null,
        title: data?.l.title ?? null,
        crumbs: data ? `${data.l.unit.course.title} · Unit ${data.unitNo} · Lesson ${data.lessonNo}` : null,
        course: data ? { title: data.l.unit.course.title, cover: data.l.cover || data.l.unit.course.cover } : null,
        rubrics: data?.rubrics ?? [], tasks: visibleTasks, archivedHistory, answers, statuses, reviews, aiDrafts, times, homeworkReviewStatuses, groupReviewAssignments,
        savedHomeworkTaskIds: role === "student" ? Array.from(savedHomeworkAnswers.keys()) : undefined,
        live, homeworkSupport, assignmentPriorities, priorityEditing,
        cancelledMembers: assignmentPriorities ? slot.filter(m=>m.status==="CANCELLED").map(m=>m.id) : undefined,
        compare: !preview && id === lesson.id && typeof compare === "string" && assigned.has(compare)
          && (generation === undefined || typeof generation === "string" && /^\d{1,9}$/.test(generation))
          ? { taskId: compare, generation: generation === undefined ? undefined : Number(generation) } : undefined,
        initialHomeworkErrors: err === "1",
        board, imageAnnotations, homeworkLessonId: lesson.id, writingCards, writingHints, writingSnapshotAt, discussionByLesson, initialHomeworkSid, homeworkHistory,
        homeworkHistoryMembers: role === "teacher" && group ? [...homeworkHistoryMembers].map(([sid, name]) => ({ sid, name })) : undefined,
        homeworkHistoryLearner: role === "teacher" && group && learner && homeworkHistoryMembers.has(learner) ? learner : undefined,
        homeworkHistoryFrom: role === "teacher" && typeof historyFrom === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(historyFrom) ? historyFrom : undefined,
        managedWriting: Object.entries(writingExercises).filter(([id, exercise]) => assigned.has(id) && !!exercise.state).map(([taskId]) => taskId),
        canChooseLessonWords: role === "student" && !preview && lesson.status === "DONE",
        ...(nextLesson ? { completionNext: {
          startsAt: nextLesson.startsAt.getTime(), initialNow: now.getTime(),
          when: nextLesson.startsAt.toLocaleString(loc, { dateStyle: "medium", timeStyle: "short", timeZone: tz }),
        } } : {}),
        prevHw,
        tgLinked: role === "student" ? !!user.telegramChatId : null,
        carriedFrom: carriedFrom ? carriedFrom.toLocaleDateString(lang === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "long", timeZone: user.timezone }) : null,
        homework: homeworkAssignment,
        lessonWords, alreadySaved, words: words.map((w) => ({ id: w.id, word: w.word, translation: w.translation, definition:w.definition, example: w.example, hasOwnExample: !!w.ownExample, level: w.level })),
        chatTimeZone: tz, chatGroupId,
        messages: (group ? [...(grp?.messages ?? [])] : messages).reverse().map((row) => messageForViewer(personalMessage(row), user.id, chatReads)),
        ...(group ? { chatNames } : {}),
        note: host.note, studentNote: role === "student" ? lesson.studentNote : group ? null : lesson.studentNote,
        // одна ссылка на созвон: из анкеты ученика (у группы — из настроек группы); ссылка урока — если в анкете пусто
        callLink: (group ? grp?.callLink : lesson.student?.callLink) || lesson.callLink || host.callLink || teacherUser.teacherProfile?.callLink || null,
        callOwn: !!((group ? grp?.callLink : lesson.student?.callLink) || lesson.callLink || host.callLink),
        when: `${host.startsAt.toLocaleDateString(loc, { weekday: "short", day: "numeric", month: "long", timeZone: tz })}, ${hhmm(host.startsAt, tz)}`,
        durationMin: host.durationMin, status: host.status, goal: roadmap?.goal ?? null,
        templates: templates.map((x) => ({ id: x.id, label: `${x.unit.course.title} · ${x.unit.title} · ${x.title}` })),
        // «Другой урок»: курсы учителя по разделам; курсы, по которым уже занимались с этим учеником (группой), — первыми
        picker: role === "teacher" ? { groupId: host.groupId,
          courses: [...new Map(templates.map((x) => [x.unit.course.id, x.unit.course])).values()].map((c) => ({
            id: c.id, title: c.title, cover: c.cover ?? null,
            units: [...new Map(templates.filter((x) => x.unit.courseId === c.id).map((x) => [x.unit.id, x.unit])).values()].map((u) => ({
              id: u.id, title: u.title, topics: u.outcomes ?? [],
              lessons: templates.filter((x) => x.unitId === u.id).map((x) => ({ id: x.id, title: x.title, sub: x.subtitle ?? null, cover: x.cover ?? c.cover ?? null })),
            })),
          })),
          // пройденные и незаконченные уроки этого ученика (группы)
          progress: Object.fromEntries((await db.lessonProgress.findMany({ where: { owner: host.groupId ? `g:${host.groupId}` : `s:${host.studentId ?? "-"}` } })).map((x) => [x.templateId, x.state])),
          used: [...new Set((await db.lessonInstance.findMany({ where: { ...(host.groupId ? { groupId: host.groupId } : { studentId: host.studentId ?? "-", groupId: null }), templateId: { not: null } }, orderBy: { startsAt: "desc" }, select: { template: { select: { unit: { select: { courseId: true } } } } }, take: 200 })).map((x) => x.template!.unit.courseId))],
        } : null,
        homeHref: role === "teacher" ? "/teacher" : "/student",
        ...(role === "teacher" ? { cheers: (await getCatalog()).filter((c) => c.group === "nice") } : {}),
        addHw: (await searchParams).addhw === "1",
        initialTab: ((t) => (t === "homework" || t === "words" || t === "board" ? t : "lesson"))((await searchParams).tab),
      }}
    />
    </>
  );
}
