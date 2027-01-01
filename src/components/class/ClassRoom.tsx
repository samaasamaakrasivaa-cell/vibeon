"use client";
import { isFreeSort } from "@/lib/tasks/free-columns";
import { VideoRoom } from "./VideoRoom";
import { videoSlot } from "@/lib/class/video";
import { ClassInvite, hint } from "./ClassInvite";
import type { Invitation, Receipt } from "@/lib/class/delivery";
import { useCardRemoval } from "../builder/useCardRemoval";
import { materialWriting } from "@/lib/tasks/image-answer";
import { builderRevision } from "@/lib/tasks/builder-revision";
import { matchesOpening, type ShortOpening } from "@/lib/class/short-opening";
import { HomeworkComparison } from "./HomeworkComparison";
import { LessonDiscussion, DiscussionEditor, type DiscussionTarget } from "./LessonDiscussion";
import type { LessonDiscussion as LessonLinks } from "@/lib/class/lesson-discussion";
import { priorityAllowed, type PrioritySnapshot } from "@/lib/class/homework-priority";
import { PriorityEditor, mixedLabel, minimumLabel, type Recipient } from "./HomeworkPriorities";
import {HomeworkPriority} from "./HomeworkPriority";
import {required,priorityProgress,priorityLabel,skipLabel,type PriorityState} from "@/lib/homework-priority";
import { HomeworkNext, ExitHomework, focusStep } from "./HomeworkNext";
import { describeHomework, orderedActions, remainingStep, type StepInfo } from "@/lib/homework-progress";
import { fragmentRules } from "@/lib/study/fragments";
import { canPlanStep } from "@/lib/study/homework-target";
import { PlanHomework } from "@/components/student/PlanHomework";
import { resetFragments, ShortHomework } from "@/components/student/ShortHomework";
import { classLocation, navigationPin, navigationTime, type ClassLocation, type ClassTab } from "@/lib/class/navigation";
import { ChatMessageMeta } from "@/components/chat/ChatMessageMeta";
import { ChatNotice, useChatNotice } from "@/components/chat/ChatNotice";
import { useVisibleReads } from "@/components/chat/useChatHistory";
import { markThreadRead } from "@/lib/student/actions";
import { TgAskInMsg } from "../TgAskInMsg";
import Link from "next/link";
import { criteriaWriting, writingComplete, writtenExercise, writingPrompts, writingValues } from "@/lib/homework-writing";
import type { currentWritingPublication } from "@/lib/homework-writing-server";
import type { Speaking4Report } from "@/lib/speaking4-review";
import { HomeworkTimeline, homeworkHistoryLink, homeworkHistoryStatusText, homeworkHistoryTone, type HomeworkHistoryEntry } from "./HomeworkTimeline";
import { HomeworkPlaque, StudentHomeworkSummary } from "./StudentHomeworkSummary";
import { HomeworkRewardProvider } from "./HomeworkReward";
import { homeworkMaterialTitle } from "@/lib/class/homework-material-title";
import { homeworkBatchesForTasks, type HomeworkBatch } from "@/lib/class/homework-batches";
import styles from "./ClassRoom.module.css";
import { hasFeedbackMenu, wholeDifficulty } from "@/lib/class/difficulties";
import { DifficultyContext } from "../tasks/DifficultySlot";
import { useDifficulties } from "./Difficulties";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { TEACHER_NOTE, type NoteState, useSharedNotes } from "./useSharedNotes";
import { linkedLessonTask, useClassResume } from "./class-resume";
import { useReadingPosition } from "./reading-position";
import { compareMessages, MESSAGE_LIMIT, mergeMessages, mergePersonal, type MessagePosition, type PersonalMessage } from "@/lib/chat/messages";
import { PracticePrompt } from "../student/PracticePrompt";
import { MeetingControls } from "./MeetingControls";
import type { SessionMeeting } from "@/lib/live/session-meeting";
import { CourseDialog, LessonPicker, Practice } from "./Materials";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { LangSwitch } from "../LangSwitch";
import { LessonCountdown } from "@/components/LessonCountdown";
import { LogoMark } from "../Logo";
import { PlanReviewCtx } from "../tasks/PlanReview";
import { ErrOnlyCtx, RecordingAttemptCtx, HomeworkSpeakingCtx, KeyCtx, LessonImageContext, MarkCtx, Solution, TeacherSpeakingReviewCtx, WritingReviewCtx, WritingCorrections, markMap, TaskBody, TaskCard, type MarkLayer, type TaskData } from "../tasks/TaskView";
import { mergeAnswerMaps, recoverAnswerMap, recoverLearnerAnswerMap, sameAnswerScope, publicLearnerAnswer, canRecoverLessonAnswer, type AnswerScope, type LearnerAnswerSnapshot } from "@/lib/class/lesson-answers";
import { expiredRoomCommand } from "@/lib/class/room-recovery";
import { liveWriteDelay } from "@/lib/class/live-write";
import { hadWrongTry, isFinal, progressOf, summary, type Step } from "@/lib/tasks/progress";
import { assignedHomeworkTasks } from "@/lib/tasks/homework-selection";
import { canReviewHomeworkTask, countsAsAutoCheckedHomework, isAssignedHomeworkTask, needsHomeworkReview } from "@/lib/homework-review";
import { AnswerProvider, type Answers, type AnswerWriteMeta } from "../tasks/store";
import { applyTestRecovery, buttonTest, isNewRetry, testRoundToken } from "@/lib/tasks/test-result";
import { FittingTextarea } from "../tasks/AnswerText";
import { Catalog } from "../builder/Catalog";
import { useRevisionFocus } from "../builder/useRevisionFocus";
import type { RevisionChoice } from "@/lib/teacher/card-revision";
import { TaskEditor } from "../builder/TaskEditor";
import { SectionPicker } from "../builder/SectionPicker";
import { ExerciseAttachment } from "../builder/ExerciseAttachment";
import type { ExerciseDraft } from "@/lib/tasks/exercise-attachment";
import { Board, type BObj } from "./Board";
import { LessonImage } from "./LessonImage";
import type { ImageLayer } from "@/lib/class/image-annotations";
import { useLive } from "./useLive";
import { roomReport } from "./roomReport";
import { type RoomState, usePinnedLesson } from "./usePinnedLesson";
import { draftWriting, lessonWriting } from "@/lib/class/lesson-writing";
import { PublishedSlots } from "../tasks/store";
import { closedKeys } from "@/lib/tasks/closed-result";
import { currentGapRule, typedGap } from "@/lib/tasks/gap-result";
import { LessonWriting } from "./LessonWriting";
import { ClassWritingActions } from "./ClassWritingActions";
import { Ege37Review } from "./Ege37Review";
import { Ege38Published } from "./Ege38Review";
import { PublishedWritingFeedback, StudentWritingRewrite } from "./HomeworkWriting";
import { Speaking4Published } from "./Speaking4Published";
import { FinishHomeworkReview } from "./FinishHomeworkReview";
import { HomeworkCommentToast, HomeworkDiscussionContext, HomeworkThread } from "./HomeworkThread";
import { exerciseDiscussion, type DiscussionSummary } from "@/lib/homework-discussion";
import { arrowHomeworkStatus, isHomeworkArrow, type ArrowAcceptances } from "@/lib/homework-arrow";
import { HomeworkTools, type PastHomework } from "./HomeworkTools";
import { checkedHomework, homeworkHints } from "@/lib/homework-self-check";
import { homeworkTaskDone, isHomeworkDraft, submissionRequired } from "@/lib/homework-review";
import { HomeworkReminder } from "./HomeworkReminder";
import { ClassContextDictionary } from "./ClassContextDictionary";
import { WordSavedNotice, useWordSavedNotice } from "../WordSavedNotice";
import { savedEntry, WordSetCard, WordSetContext } from "../tasks/WordSetCard";
import { wordExampleKey } from "@/lib/tasks/word-example";
import { ClassDictionary } from "./ClassDictionary";
import { LessonWordPicker, type LessonWord } from "./LessonWordPicker";
import { parse } from "@/lib/tasks/parse";
import { AiCheckView, type AiCheck } from "../ai/AiCheckView";
import { AiReviewPanel, StudentCheck, type AiPick, type PreparedSpeech, type SpeechPreparation, type StudentCheckData } from "../ai/AiReviewPanel";
import { askAi, checkAnswer } from "@/lib/ai/actions";
import { readableSpeechText } from "@/lib/ai/speech-review";
import { refreshTeacherDashboard, setCallLink } from "@/lib/teacher/actions";
import { useT } from "@/lib/i18n/client";
import { emptyTaskFields, MAX_SECTION_TITLE, numbered, RUBRICS, sectionTitle, TYPES, type Rubric, type TaskType } from "@/lib/tasks/catalog";
import { saveTask, setRubrics } from "@/lib/teacher/courses";
import type { LiveState } from "@/lib/live/access";
import { LessonCheer } from "../awards/LessonCheer";
import type { CatalogItem } from "@/lib/awards/catalog";
import { CelebrateAwards, type NewAward } from "../awards/StudentAwards";

type AttachmentTarget = {
  lessonId: string;
  rubricId: string | null;
  position: { index: number; before?: string; after?: string };
};
type CTask = TaskData & { section: "lesson" | "homework" | "words"; rubricId: string | null; hidden: boolean; homeworkOnly?: boolean; archivedMaterial?: boolean; sourceTemplateId?: string; sourceTitle?: string };
const KEYSTROKE_IDLE_MS = 50;
const KEYSTROKE_MAX_WAIT_MS = 100;
const KEYSTROKE_MIN_INTERVAL_MS = 150;
const dashboardChanges = new Set(["hw", "hwRemove", "hwRestore", "training", "finish"]);
type Word = { definition?: string | null; hasOwnExample?: boolean; id: string; word: string; translation: string | null; example: string | null; level: number };
type Msg = PersonalMessage;
export type Review = { ok: boolean; comment: string | null; at?: string; ai?: AiCheck; ai2?: StudentCheckData; speechSource?: string };
export type { AiCheck };
export type ClassData = {
  writingHints?: Record<string, number>;
  translateV2?: boolean;
  ege37Enabled?: boolean;
  practiceEnabled?:boolean; meeting?:SessionMeeting;
  id: string; templateId: string | null; materialRevision: string; role: "teacher" | "student"; me: { id: string; name: string }; preview?: boolean;
  teacher: { id: string; name: string; lastName: string | null }; student: { id: string; userId: string | null; name: string; lastName: string | null; level: string | null; course: string | null; gender?: string | null } | null;
  title: string | null; crumbs: string | null; course: { title: string; cover: string | null } | null; rubrics: Rubric[]; tasks: CTask[];
  archivedHistory?: Record<string, { writing: import("@/lib/homework-writing").WritingField[][]; task: TaskData; answer: Record<string, unknown>; review: Review | null }[]>;
  answers: Answers; statuses: Record<string, string>; reviews: Record<string, Review>; aiDrafts: Record<string, AiCheck>; live: LiveState;
  canChooseLessonWords?: boolean;
  homeworkLessonId?: string;
  homeworkSupport?: { planning: boolean; fragments: boolean; locked: string[]; versions: Record<string, number> };
  managedWriting?: string[];
  initialHomeworkSid?: string;
  homeworkHistory?: HomeworkHistoryEntry[];
  homeworkHistoryMembers?: { sid: string; name: string }[];
  homeworkHistoryLearner?: string;
  homeworkHistoryFrom?: string;
  initialHomeworkErrors?: boolean;
  priorityEditing?: boolean;
  cancelledMembers?: string[];
  assignmentPriorities?: Record<string,PrioritySnapshot>;
  compare?: {taskId: string; generation?: number};
  discussionByLesson?: Record<string, { links?: LessonLinks; compareIds?: string[]; priorities?: Record<string,PriorityState & {editable:boolean}>; previousRecordings?: Record<string, Array<{ at: string; recording: string; comment?: string }>>; history?: Record<string, PastHomework[]>; bookmarks?: string[]; summaries: DiscussionSummary; latest?: string; acceptedRows?: Record<string, ArrowAcceptances>; approved?: string[] }>;
  writingCards?: Record<string, Record<string, {
    comment?: string; marked: boolean; submitted?: boolean; returned?: boolean; accepted?: boolean; publication?: ReturnType<typeof currentWritingPublication>; speaking4?: Speaking4Report; speaking4Slots?: Record<string, Speaking4Report>;
  }>>;
  linkedCriteria?: boolean;
  writingSnapshotAt: number;
  savedHomeworkTaskIds?: string[];
  completionNext?: { startsAt: number; initialNow: number; when: string };
  homeworkReviewStatuses?: Record<string, Record<string, string>>;
  groupReviewAssignments?: Record<string, ClassData["homework"]>;
  times?: Record<string, [number, number]>; // активное время над заданием: [на уроке, вне урока (домашка)], мс
  tgLinked?: boolean | null; // ученик: подключён ли Telegram-бот (кнопка под сообщением «подключите бот»)
  carriedFrom?: string | null; // тот же урок продолжаем с прошлого занятия — ответы оттуда
  prevHw?: { id: string; date: string; done: number; total: number; errors: number } | null; // домашка прошлого урока (разобрать ошибки)
  board: BObj[][]; imageAnnotations?: Record<string, ImageLayer[]>; homework: { extraTaskIds: string[]; taskIds?: string[]; wordTraining: string[]; teacherComment: string | null; taskOrder?: string[]; removedTaskIds?: string[]; manual?: boolean; batches?: HomeworkBatch[] };
  alreadySaved?: Record<string,{hasOwnExample:boolean}>;
  lessonWords: LessonWord[]; words: Word[]; messages: Msg[];
  note: string | null; studentNote: string | null; callLink: string | null; callOwn?: boolean; when: string; durationMin: number; status: string; goal: string | null;
  templates: { id: string; label: string }[]; homeHref: string;
  picker?: { groupId?: string | null; courses: { id: string; title: string; cover: string | null; units: { id: string; title: string; topics?: string[]; lessons: { id: string; title: string; sub: string | null; cover: string | null }[] }[] }[]; used: string[]; progress?: Record<string, string> } | null; initialTab?: "lesson" | "homework" | "words" | "board"; addHw?: boolean;
  /** Групповое занятие: у каждого ученика свой урок (instanceId), класс общий. Учитель переключается между учениками. */
  group?: { title: string; members: { sid: string; instanceId: string; userId: string | null; name: string; gender?: string | null }[] };
  chatTimeZone: string;
  chatGroupId?: string | null;
  chatNames?: Record<string, string>; // чат группового урока: userId → имя
  cheers?: CatalogItem[]; // «Подарить приятность»: каталог приятностей (с правками владельца) — только учителю
  byStudent?: Record<string, { answers: Answers; statuses: Record<string, string>; reviews: Record<string, Review>; aiDrafts: Record<string, AiCheck>; words: Word[]; note?: string; times?: Record<string, [number, number]> }>;
};

// Show only typed text. Never expose answer metadata, recording links or automatic check payloads.
function previousText(key: string, value: unknown): string {
  if (key === "rec") {
    const transcript = value && typeof value === "object" && !Array.isArray(value) ? (value as { transcript?: unknown }).transcript : "";
    return typeof transcript === "string" ? transcript.trim() : "";
  }
  if (!["val", "text", "cell", "fix"].includes(key) && !key.startsWith("wordExample:")) return "";
  const parts = value && typeof value === "object" ? Object.values(value) : [value];
  return parts.filter(v => typeof v === "string" && v.trim()).join("\n");
}

function restoreVisibleHomework<T>(current: Record<string, T>, saved: Record<string, T>, taskIds: string[]) {
  const next = { ...current };
  for (const id of taskIds) {
    const value = saved[id];
    if (value === undefined) delete next[id];
    else next[id] = value;
  }
  return next;
}

function isRecordingTask(task: Pick<CTask, "type" | "options">) {
  return task.type === "record" || (task.type === "speak" && !task.options.aiTalk);
}

function locationScrollKey(lesson: string, tab: ClassTab, rubricId: string | null) {
  return `${lesson}:${tab}:${tab === "lesson" ? rubricId ?? "" : ""}`;
}

// Pending checks must not look like a saved pre-atomic gap result before
// the server sends the actual result. Retain any credits from a partial reset.
function optimisticAnswer(sid: string, taskId: string, key: string, value: unknown,
  meta: AnswerWriteMeta | undefined, gap: boolean) {
  return (all: Record<string, Answers>) => {
    const a = all[sid] ?? {};
    const pending = gap && key === "checked" && value === true ? { gapRule: a[taskId]?.gapRule ?? currentGapRule } : {};
    return { ...all, [sid]: { ...a, [taskId]: { ...a[taskId], [key]: value, ...pending,
      ...(meta?.testAnswers ? { ans: meta.testAnswers } : {}) } } };
  };
}

export function ClassRoom({ d }: { d: ClassData }) {
  const { t, lang } = useT();
  const { notice: wordSavedNotice, showWordSaved } = useWordSavedNotice();
  const router = useRouter();
  const teacher = d.role === "teacher";
  const [browse, setBrowse] = useState(false);
  const [personal, setPersonal] = useState<string>();
  const [sections, setSections] = useState<string[]>([]);
  const [savedPin, setSavedPin] = useState("");
  const lastPin = useRef({id:d.id,template:d.templateId});
  useEffect(() => {
    if (lastPin.current.id !== d.id || lastPin.current.template !== d.templateId) {
      if (teacher && lastPin.current.id === d.id && d.title) setSavedPin(d.title);
      lastPin.current = {id:d.id,template:d.templateId};
      setPersonal(undefined);
      setBrowse(false);
    }
  }, [teacher,d.id,d.templateId,d.title]);
  useEffect(() => {
    if (!savedPin) return;
    const timer = setTimeout(() => setSavedPin(""), 5000);
    return () => clearTimeout(timer);
  },[savedPin]);
  const headerRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const roomRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    const sidebar = sidebarRef.current;
    const room = roomRef.current;
    if (!header || !sidebar || !room) return;
    const measure = () => {
      room.style.setProperty("--classroom-header-height", `${header.offsetHeight}px`);
      room.style.setProperty("--classroom-sidebar-scrollbar", `${sidebar.offsetWidth - sidebar.clientWidth}px`);
      const notes = room.querySelector<HTMLElement>("[data-classroom-sticky-notes]");
      room.style.setProperty("--classroom-notes-height", `${notes?.offsetHeight ?? 0}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(sidebar);
    const notes = room.querySelector("[data-classroom-sticky-notes]");
    if (notes) observer.observe(notes);
    return () => observer.disconnect();
  }, []);
  const [tab, setTab] = useState<ClassTab>(d.initialTab ?? "lesson");
  const [rubric, setRubric] = useState<string | null>(d.rubrics[0]?.id ?? null);
  const [addHwTip, setAddHwTip] = useState(!!d.addHw); // пришли из «Домашки» по «+»: подсказать, как добавить задания
  const savedHomeworkMode = { lesson: d.id, at: d.live.hwErrAt ?? 0, errors: !!d.live.hwErr };
  const initialHomeworkMode = {
    ...savedHomeworkMode, errors: !!d.initialHomeworkErrors || (!teacher && d.initialTab !== "homework" && savedHomeworkMode.errors),
  };
  const [homeworkMode, setHomeworkMode] = useState(initialHomeworkMode);
  if (homeworkMode.lesson !== d.id) setHomeworkMode(initialHomeworkMode);
  else if (!teacher && savedHomeworkMode.at > homeworkMode.at) setHomeworkMode(savedHomeworkMode);
  const [recordingView, setRecordingView] = useState<{ lesson: string; key: string; errors: boolean }>();
  const recordingHere = !teacher && tab === "homework" && recordingView?.lesson === d.id ? recordingView : undefined;
  const hwErr = recordingHere?.errors ?? homeworkMode.errors;
  const setHwErr = (errors: boolean) => setHomeworkMode((current) => ({ ...current, errors }));
  const [back, setBack] = useState<string | null>(null); // пришли разбирать ошибки из другого урока — туда и вернуться
  useEffect(() => { const b = new URLSearchParams(location.search).get("back"); setBack(b && /^[A-Za-z0-9_-]+$/.test(b) ? b : null); }, [d.id]);
  // ответы, проверки и слова — по ученикам (в группе учитель смотрит выбранного ученика)
  const gTeacher = teacher && !!d.group;
  const own = d.student?.id ?? "_";
  // открыли урок конкретного ученика (например, из «Домашки») — сразу его ответы
  const openedSid = gTeacher ? (d.group!.members.find((m) => m.instanceId === d.id) ?? d.group!.members[0])?.sid ?? "_" : own;
  const [viewSid, setViewSid] = useState(openedSid);
  const [homeworkSelection, setHomeworkSelection] = useState<{ lesson: string; learner?: string }>();
  const historyLearner = homeworkSelection?.lesson === d.id ? homeworkSelection.learner : d.homeworkHistoryLearner;
  const initialHomeworkSid = d.initialHomeworkSid ?? openedSid;
  const homeworkMember = d.group?.members.find((member) => member.sid === historyLearner)
    ?? d.group?.members.find((member) => member.sid === initialHomeworkSid);
  const homeworkSid = homeworkMember?.sid ?? initialHomeworkSid;
  const previewMember = d.group?.members.find(member => member.sid === (tab === "homework" ? homeworkSid : viewSid)) ?? d.group?.members[0];
  const homeworkLessonId = homeworkMember?.instanceId ?? d.homeworkLessonId ?? d.id;
  const generationFor = useCallback((taskId: string, sid: string) => {
    const id = d.group?.members.find((member) => member.sid === sid)?.instanceId ?? d.homeworkLessonId ?? d.id;
    return d.discussionByLesson?.[id]?.history?.[taskId]?.length ?? 0;
  }, [d.group, d.homeworkLessonId, d.id, d.discussionByLesson]);
  const historyFrom = d.homeworkHistoryFrom ?? d.id;
  const historyHref = d.homeworkHistory?.length
    ? (historyFrom !== d.id ? homeworkHistoryLink(historyFrom, undefined, historyLearner) : "") + "#homework-assignment-history"
    : undefined;
  // Словарь группы: по умолчанию слово добавляется всем ученикам занятия, а не тому, чьи ответы открыты.
  const [dictWho, setDictWho] = useState("all");
  const reviewAssignmentFor = useCallback((sid: string) =>
    d.groupReviewAssignments?.[sid] ?? (sid === openedSid ? d.homework : undefined),
  [openedSid, d.homework, d.groupReviewAssignments]);
  const viewRef = useRef(viewSid); viewRef.current = tab === "homework" && gTeacher ? homeworkSid : viewSid;
  const [ansBy, setAnsBy] = useState<Record<string, Answers>>(() => (gTeacher ? Object.fromEntries(Object.entries(d.byStudent ?? {}).map(([k, v]) => [k, v.answers])) : { [own]: d.answers }));
  const [locks, setLocks] = useState<Record<string, string[]>>({});
  const [writingSignals, setWritingSignals] = useState<Record<string, number>>({});
  const [writingChangedAt, setWritingChangedAt] = useState<Record<string, number>>({});
  const answersRef = useRef(ansBy);
  answersRef.current = ansBy;
  const [revBy, setRevBy] = useState<Record<string, Record<string, Review>>>(() => (gTeacher ? Object.fromEntries(Object.entries(d.byStudent ?? {}).map(([k, v]) => [k, v.reviews])) : { [own]: d.reviews }));
  // Смена урока обновляет страницу, но не сбрасывает память экрана. Подхватываем сохранённые ответы,
  // иначе после возврата к прошлому уроку видна пустая проба, хотя ответы учеников на месте.
  const lessonStamp = `${d.id}:${d.templateId ?? ""}`;
  const lessonStampRef = useRef(lessonStamp);
  lessonStampRef.current = lessonStamp;
  const acknowledged = useRef(new Map<string, unknown>());
  const [conflict, setConflict] = useState(false);
  // A stale answer may still be useful as local text, but must never become
  // the answer to an edited exercise. Keep it read-only until copied.
  const [staleTaskDrafts, setStaleTaskDrafts] = useState<Record<string, string>>({});
  const rememberStaleTask = useCallback((taskId: string, key: string, value: unknown) => {
    setStaleTaskDrafts(current => ({ ...current, [taskId + ":" + key]: previousText(key, value) }));
  }, []);
  const pendingStudentText = useRef(new Map<string, {
    stamp: string; taskId: string; generation: number; taskRevision?: string; field: string; value: unknown; retryAfter: number; assigned?: boolean;
    write: (keepalive: boolean) => Promise<unknown>;
  }>());
  const [saveState, setSaveState] = useState<"saving" | "saved" | "error">();
  type LocalDraft = { taskId: string; key: string; value: unknown; storage: string; generation: number; rounds: number; taskRevision?: string; testRound?: string; closedAnswers?: AnswerWriteMeta["closedAnswers"]; gapValues?: AnswerWriteMeta["gapValues"]; gapField?: string; testAnswers?: AnswerWriteMeta["testAnswers"] };
  const [recovery, setRecovery] = useState<LocalDraft[]>([]);
  const draftPrefix = `vo:assignment:${d.me.id}:${d.homeworkLessonId ?? d.id}:${own}:`;
  const answerScopeFor = (taskId: string, sid: string): AnswerScope | undefined => {
    const task = d.tasks.find(task => task.id === taskId);
    if (!task) return;
    const assignment = teacher ? reviewAssignmentFor(sid) : d.homework;
    return {
      revision: builderRevision(task.options) ?? null,
      generation: generationFor(taskId, sid),
      assigned: !!assignment && isAssignedHomeworkTask(task, assignment),
    };
  };
  const latestAnswerScope = useRef(answerScopeFor);
  latestAnswerScope.current = answerScopeFor;
  const latestAnswerSnapshot = useRef({ d, tab });
  latestAnswerSnapshot.current = { d, tab };
  const answerRecovery = useRef(0);
  const recoveryInFlight = useRef<{ stamp: string; controller: AbortController } | undefined>(undefined);
  const [lessonSeen, setLessonSeen] = useState({ id: d.id, stamp: lessonStamp });
  if (lessonSeen.stamp !== lessonStamp) {
    if (lessonSeen.id !== d.id) { pendingStudentText.current.clear(); acknowledged.current.clear(); setSaveState(undefined); setConflict(false); }
    setLessonSeen({ id: d.id, stamp: lessonStamp });
    if (!teacher && lessonSeen.id === d.id) {
      // The pinned material changes in the background. Don't take a student
      // out of an already assigned homework (or unmount their recording).
      if (tab !== "homework") setTab("lesson");
      setRubric(d.rubrics[0]?.id ?? null);
      // A homework draft belongs to this lesson instance, task revision and
      // attempt, not the current material. Keep retrying it only when that
      // exact assignment survives the switch. Ordinary lesson drafts keep
      // their old stamp until that lesson is opened again.
      for (const draft of pendingStudentText.current.values()) {
        const scope = answerScopeFor(draft.taskId, own);
        if (draft.stamp === lessonSeen.stamp && draft.assigned && scope?.assigned &&
            scope.generation === draft.generation && scope.revision === (draft.taskRevision ?? null)) {
          draft.stamp = lessonStamp;
        }
      }
    }
    const server = gTeacher ? Object.fromEntries(Object.entries(d.byStudent ?? {}).map(([k, v]) => [k, v.answers])) : { [own]: d.answers };
    const pending = !teacher ? [...pendingStudentText.current.values()].filter((edit) => edit.stamp === lessonStamp && edit.generation === generationFor(edit.taskId, own) &&
      edit.taskRevision === builderRevision(d.tasks.find(task => task.id === edit.taskId)?.options)) : [];
    setAnsBy((local) => {
      const merged = Object.fromEntries([...new Set([...Object.keys(local), ...Object.keys(server)])].map((sid) => [sid, mergeAnswerMaps(local[sid], server[sid])]));
      for (const { taskId, field, value } of pending) {
        const answers = merged[own] ??= {};
        answers[taskId] = { ...answers[taskId], [field]: value };
      }
      return merged;
    });
    setRevBy(gTeacher ? Object.fromEntries(Object.entries(d.byStudent ?? {}).map(([k, v]) => [k, v.reviews])) : { [own]: d.reviews });
  }
  const lastSnapshot = useRef(d);
  useEffect(() => {
    const before = lastSnapshot.current;
    lastSnapshot.current = d;
    if (before === d) return;
    const members = gTeacher ? d.group!.members : [{ sid: own, instanceId: d.homeworkLessonId ?? d.id }];
    for (const { sid, instanceId } of members) {
      const incoming = gTeacher ? d.byStudent?.[sid]?.answers ?? {} : d.answers;
      const selection = reviewAssignmentFor(sid);
      if (!selection) continue;
      const changed = assignedHomeworkTasks(d.tasks, selection).filter((task) =>
        (before.discussionByLesson?.[instanceId]?.history?.[task.id]?.length ?? 0) !== generationFor(task.id, sid) ||
        (teacher && (writtenExercise(task) || submissionRequired(task.type, task.options))) ||
        (!teacher && (task.type === "record" || task.type === "speak" || d.managedWriting?.includes(task.id))) ||
        !before.tasks.some((t) => t.id === task.id && isAssignedHomeworkTask(t, before.groupReviewAssignments?.[sid] ?? before.homework))
      ).map(({ id }) => id);
      if (!changed.length) continue;
      setAnsBy((all) => {
        const restored = restoreVisibleHomework(all[sid], incoming, changed);
        if (teacher || sid !== own) return { ...all, [sid]: restored };
        const next = { ...restored };
        for (const edit of pendingStudentText.current.values()) {
          if (edit.stamp !== lessonStampRef.current || !changed.includes(edit.taskId) || edit.generation !== generationFor(edit.taskId, sid) ||
              edit.taskRevision !== builderRevision(d.tasks.find(task => task.id === edit.taskId)?.options)) continue;
          next[edit.taskId] = { ...(next[edit.taskId] ?? {}), [edit.field]: edit.value };
        }
        return { ...all, [sid]: next };
      });
      setRevBy((all) => ({ ...all, [sid]: restoreVisibleHomework(all[sid], gTeacher ? d.byStudent?.[sid]?.reviews ?? {} : d.reviews, changed) }));
    }
  }, [d, generationFor, gTeacher, own, teacher, reviewAssignmentFor]);
  useRevisionFocus(d.tasks);
  const [previousTasks, setPreviousTasks] = useState(d.tasks);
  if (lessonSeen.stamp === lessonStamp && previousTasks !== d.tasks) {
    setPreviousTasks(d.tasks);
    const previousById = new Map(previousTasks.map(task => [task.id, task]));
    const revised = d.tasks.filter(task => {
      const previous = previousById.get(task.id);
      return previous ? builderRevision(previous.options) !== builderRevision(task.options) : !!task.options.previousCardId;
    }).map(task => task.id);
    const superseded = new Set(d.tasks.flatMap(t => t.options.previousCardId && previousById.has(t.options.previousCardId)
      && !d.tasks.some(current => current.id === t.options.previousCardId) ? [t.options.previousCardId] : []));
    if (revised.length || superseded.size) {
      // Restore only the changed card from the new server snapshot. Preserve
      // any unsent old text separately, never merge it into the new prompt.
      const saved: Record<string, string> = {};
      for (const [key, draft] of pendingStudentText.current) {
        if (!superseded.has(draft.taskId) && (!revised.includes(draft.taskId) || draft.taskRevision === builderRevision(d.tasks.find(task => task.id === draft.taskId)?.options))) continue;
        saved[draft.taskId + ":" + draft.field] = previousText(draft.field, draft.value);
        pendingStudentText.current.delete(key);
      }
      if (Object.keys(saved).length) setStaleTaskDrafts(current => ({ ...current, ...saved }));
      const incomingAnswers = gTeacher ? Object.fromEntries(Object.entries(d.byStudent ?? {}).map(([sid, value]) => [sid, value.answers])) : { [own]: d.answers };
      const incomingReviews = gTeacher ? Object.fromEntries(Object.entries(d.byStudent ?? {}).map(([sid, value]) => [sid, value.reviews])) : { [own]: d.reviews };
      setAnsBy(all => Object.fromEntries([...new Set([...Object.keys(all), ...Object.keys(incomingAnswers)])].map(sid =>
        [sid, restoreVisibleHomework(all[sid] ?? {}, incomingAnswers[sid] ?? {}, revised)])));
      setRevBy(all => Object.fromEntries([...new Set([...Object.keys(all), ...Object.keys(incomingReviews)])].map(sid =>
        [sid, restoreVisibleHomework(all[sid] ?? {}, incomingReviews[sid] ?? {}, revised)])));
      if (!pendingStudentText.current.size) { setSaveState(undefined); setConflict(false); }
    }
    if (!teacher) {
      const lessonId = d.homeworkLessonId ?? d.id;
      const newlyVisible = d.tasks.filter((task) => task.section === "homework" && !previousById.has(task.id) &&
        (!d.preview || d.writingSnapshotAt > (writingChangedAt[`${lessonId}:${task.id}`] ?? 0))).map((task) => task.id);
      if (newlyVisible.length) {
        // Restore saved data before the new cards mount, keeping local edits to open tasks.
        setAnsBy((all) => ({ ...all, [own]: restoreVisibleHomework(all[own], d.answers, newlyVisible) }));
        setRevBy((all) => ({ ...all, [own]: restoreVisibleHomework(all[own], d.reviews, newlyVisible) }));
      }
    }
  }
  const answers = ansBy[viewSid] ?? {};
  const reviews = revBy[viewSid] ?? {};
  const statusesAll = d.statuses;
  const aiDrafts = gTeacher ? d.byStudent?.[viewSid]?.aiDrafts ?? {} : d.aiDrafts;
  const viewMember = d.group?.members.find((m) => m.sid === viewSid);
  const [live, setLive] = useState<LiveState>(d.live ?? {});
  const [translationPending, setTranslationPending] = useState(false);
  const [translationFailed, setTranslationFailed] = useState(false);
  const translationEnabled = live.contextTranslation !== false;
  const [hw, setHw] = useState(d.homework);
  if (lessonSeen.stamp !== lessonStamp) setHw(d.homework);
  useEffect(() => setHw(d.homework), [d.homework]);
  const [priorityEditor,setPriorityEditor]=useState<{lesson:string;again:string}>();
  const [assignmentSaving, setAssignmentPending] = useState(false);
  const [loadingAssignment, refreshAssignment] = useTransition();
  const assignmentPending = assignmentSaving || loadingAssignment;
  const [assignmentFailed, setAssignmentFailed] = useState(false);
  const [board, setBoard] = useState<BObj[][]>(d.board.length ? d.board : [[]]);
  const [page, setPage] = useState(d.live?.page ?? 0);
  const [msgs, setMsgs] = useState<Msg[]>(d.messages);
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set());
  useEffect(() => { setMsgs((items) => mergeMessages(items, d.messages, mergePersonal)); }, [d.messages]);
  const msgsRef = useRef(msgs); msgsRef.current = msgs;
  const receivedChatIds = useRef(new Set<string>());
  const [wordsBy, setWordsBy] = useState<Record<string, Word[]>>(() => (gTeacher ? Object.fromEntries(Object.entries(d.byStudent ?? {}).map(([k, v]) => [k, v.words])) : { [own]: d.words }));
  const words = wordsBy[viewSid] ?? [];
  const homeworkReviewRefresh = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // A failed Next refresh can turn into a full document navigation. Keep the
  // open exercise mounted if connectivity was lost during the debounce.
  const refreshWhenOnline = useCallback(function refresh() {
    if (navigator.onLine) router.refresh();
    else window.addEventListener("online", refresh, { once: true });
  }, [router]);
  const cancelHomeworkRefresh = useCallback(() => {
    clearTimeout(homeworkReviewRefresh.current);
    window.removeEventListener("online", refreshWhenOnline);
  }, [refreshWhenOnline]);
  useEffect(() => cancelHomeworkRefresh, [d.id, cancelHomeworkRefresh]);
  const refreshHomework = useCallback(() => {
    cancelHomeworkRefresh();
    homeworkReviewRefresh.current = setTimeout(refreshWhenOnline, 700);
  }, [cancelHomeworkRefresh, refreshWhenOnline]);
  useEffect(() => {
    if (!d.preview) return;
    const lessonId = d.homeworkLessonId ?? d.id;
    const taskIds = d.tasks.filter((task) => (writtenExercise(task) || (isRecordingTask(task) && isAssignedHomeworkTask(task, d.homework))) &&
      d.writingSnapshotAt > (writingChangedAt[`${lessonId}:${task.id}`] ?? 0)).map(({ id }) => id);
    if (taskIds.length) setAnsBy((all) => ({ ...all, [own]: restoreVisibleHomework(all[own], d.answers, taskIds) }));
  }, [d.preview, d.id, d.homeworkLessonId, d.homework, d.tasks, d.answers, d.writingSnapshotAt, own, writingChangedAt]);
  const refreshWriting = useCallback((taskId: string, studentId: string | null, changedAt: unknown, reset: boolean) => {
    if (typeof changedAt !== "number") return;
    const task = d.tasks.find((candidate) => candidate.id === taskId);
    if (task && !writtenExercise(task) && !isRecordingTask(task)) return;
    const lessonIds = gTeacher ? d.group!.members.filter(({ sid }) => !studentId || sid === studentId).map(({ instanceId }) => instanceId)
      : [d.homeworkLessonId ?? d.id];
    setWritingChangedAt((previous) => {
      const next = { ...previous };
      for (const id of lessonIds) {
        const key = `${id}:${taskId}`;
        next[key] = Math.max(previous[key] ?? 0, changedAt);
      }
      return next;
    });
    if (reset || lessonIds.some((id) => {
      const card = d.writingCards?.[id]?.[taskId];
      return card?.publication || card?.speaking4 || card?.speaking4Slots;
    })) refreshHomework();
  }, [d.group, d.homeworkLessonId, d.id, d.tasks, d.writingCards, gTeacher, refreshHomework]);
  const [delivery,setDelivery] = useState<Receipt>();
  const recordDelivery = useCallback((r?:Receipt) => {
    if (!r) return;
    setDelivery(old=>old && (old.at>r.at || (old.at===r.at &&
      (old.applied>r.applied || old.delivered>r.delivered || old.applied===r.applied && old.waiting>=r.waiting && old.delivered===r.delivered)))?old:r);
  },[]);
  const [classPresence, setClassPresence] = useState<{ lesson: string; viewers: string[] }>();
  const online = classPresence?.lesson === d.id ? classPresence.viewers : [];
  const [classPositions, setClassPositions] = useState<Record<string, ClassLocation & { lesson: string; templateId: string | null }>>({});
  const [positionRequest, setPositionRequest] = useState(0);
  const positionWrite = useRef<Promise<unknown>>(Promise.resolve());
  const [transferPending, setTransferPending] = useState(false);
  const [transferError, setTransferError] = useState(false);
  const [platformOnline, setPlatformOnline] = useState<string[]>([]);
  const [panel, setPanel] = useState<"chat" | "dict" | "timer" | null>(null);
  const { notice: chatNotice, setNotice: setChatNotice } = useChatNotice<Msg & { name: string }>();
  const chatNames = useMemo(() => ({
    [d.teacher.id]: d.teacher.name, ...d.chatNames,
    ...(d.student?.userId ? { [d.student.userId]: d.student.name } : {}),
  }), [d.teacher.id, d.teacher.name, d.chatNames, d.student?.userId, d.student?.name]);
  const chatStorageKey = d.chatGroupId ? `vibeon.group-chat.read:${d.me.id}:${d.chatGroupId}` : null;
  const [groupReadAt, setGroupReadAt] = useState<MessagePosition | null>(null);
  const groupReadRef = useRef<MessagePosition | null>(null);
  useEffect(() => {
    if (!chatStorageKey) return;
    const restore = () => {
      try {
        const saved = JSON.parse(localStorage.getItem(chatStorageKey) ?? "null");
        groupReadRef.current = saved && typeof saved.id === "string" && typeof saved.at === "string" ? saved : null;
        setGroupReadAt(groupReadRef.current);
      } catch { /* browser storage may be unavailable */ }
    };
    restore();
    const update = (event: StorageEvent) => { if (event.key === chatStorageKey) restore(); };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, [chatStorageKey]);
  const messageUnread = (message: Msg) => !message.deleted && message.by !== d.me.id &&
    (d.group ? !groupReadAt || compareMessages(message, groupReadAt) > 0 : !message.read);
  const unread = msgs.some(messageUnread);
  const markChatRead = async (ids: string[]) => {
    if (d.preview) return { ok: false };
    if (chatStorageKey) {
      const result = await rawSend("chatRead", { ids });
      if (!result.ok) return result;
      const shown = new Set(ids);
      const latest = msgsRef.current.findLast((message) => shown.has(message.id));
      if (latest && (!groupReadRef.current || compareMessages(latest, groupReadRef.current) > 0)) {
        const position = { id: latest.id, at: latest.at };
        groupReadRef.current = position;
        setGroupReadAt(position);
        try { localStorage.setItem(chatStorageKey, JSON.stringify(position)); } catch { /* current tab still keeps the mark */ }
      }
      return { ok: true };
    }
    if (!d.student?.id) return { ok: false };
    const result = await markThreadRead(d.student.id, ids);
    if (result.ok) setMsgs((items) => items.map((item) => ids.includes(item.id) ? { ...item, read: true } : item));
    return result;
  };
  const [meeting, setMeeting] = useState(d.meeting);
  useEffect(() => setMeeting(d.meeting), [d.meeting]);
  const [receipt, setReceipt] = useState<{id:string; token:string}>();
  const [practiceSignal, setPracticeSignal] = useState(0);
  const [readyId, setReadyId] = useState<string>();
  const [finished, setFinished] = useState(false);
  const [wordPickerOpen, setWordPickerOpen] = useState(false);
  const [cheers, setCheers] = useState<NewAward[]>([]); // «приятности» от учителя — праздничное окно прямо на уроке
  const [noteSelection, setNoteSid] = useState(openedSid);
  const noteSid = gTeacher && (noteSelection === "*" || d.group!.members.some(m => m.sid === noteSelection))
    ? noteSelection : openedSid;
  const [scrollTarget, setScrollTarget] = useState<{ lesson: string; taskId?: string } | null>(null);
  // групповой урок: по умолчанию ответы ученика, чей урок открыт; повторное нажатие на него — пустая проба
  const [taskView, setTaskView] = useState<Record<string, string>>({});
  const readingResume = useClassResume(d, { tab, rubric, viewer: viewSid, note: noteSid, learner: historyLearner,
    taskView: gTeacher ? taskView : undefined }, saved => {
    if (saved.target) setScrollTarget({ lesson: d.id, taskId: saved.target });
    setRubric(saved.rubric);
    setTab(saved.tab);
    if (gTeacher) {
      setViewSid(saved.viewer);
      if (saved.taskView) setTaskView(saved.taskView);
      setNoteSid(saved.note);
      if (saved.learner) setHomeworkSelection({ lesson: d.id, learner: saved.learner });
    }
  });
  const visibleRubricId = readingResume.rubric;
  const readingScope = tab === "homework"
    ? [homeworkLessonId, homeworkSid, hwErr, d.discussionByLesson?.[homeworkLessonId]?.links?.versions,
      (gTeacher ? reviewAssignmentFor(homeworkSid) : hw)?.batches?.map(batch => batch.id)]
    : [tab === "lesson" ? visibleRubricId : null];
  const readingStorageKey = readingResume.key && JSON.stringify([readingResume.key, tab, ...readingScope]);
  const clearScrollTarget = useCallback(() => setScrollTarget(null), []);
  const currentScrollLocation = locationScrollKey(lessonStamp, tab, visibleRubricId);
  const committedScrollLocation = useRef(currentScrollLocation);
  useLayoutEffect(() => { committedScrollLocation.current = currentScrollLocation; }, [currentScrollLocation]);
  useReadingPosition({
    regionRef: tab === "homework" ? mainRef : undefined,
    location: readingStorageKey ?? currentScrollLocation,
    revision: d.materialRevision,
    removedSection: tab === "lesson" && rubric !== visibleRubricId && lessonSeen.stamp === lessonStamp,
    resume: !!readingResume.resume,
    storageKey: readingStorageKey,
    rubric: tab === "lesson" ? visibleRubricId : null,
    waiting: readingResume.waiting,
    target: scrollTarget?.lesson === d.id ? scrollTarget : null,
    clearTarget: clearScrollTarget,
  });
  const [flash, setFlash] = useState<string | null>(null);
  // подсказки правильных ответов у учителя (запоминаем выбор на этом устройстве)
  const [showKeys, setShowKeys] = useState(true);
  useEffect(() => { try { if (localStorage.getItem("vibeon.keys") === "0") setShowKeys(false); } catch { /* приватный режим */ } }, []);
  const room = useMemo(() => ({
    status: (_presence:string[],_receipt?:Receipt,_invite?:string)=>{},
    report: roomReport(), revision: 0, tag: undefined as string | undefined,
    apply: (_now: number, _channel: string, _state?: RoomState) => {},
    invalidate() { this.revision++; this.tag = undefined; },
  }), [d.id, d.me.id, d.role, d.preview]);
  // общие заметки урока: у каждого ученика свои; пишут и он, и учитель
  const receiveNote = useRef<(sid: string, text: string) => void>(() => {});
  const [now, setNow] = useState(Date.now());
  const timerDeadline = live.timer?.left === undefined ? live.timer?.endsAt : undefined;
  useEffect(() => {
    if (!timerDeadline) return;
    setNow(Date.now());
    if (timerDeadline <= Date.now()) return;
    const interval = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= timerDeadline + 500) clearInterval(interval);
    }, 1000);
    return () => clearInterval(interval);
  }, [timerDeadline]);
  type TeacherWriteScope = { sid: string; taskId: string };
  const activeTeacherWrites = useRef(new Map<Promise<unknown>, TeacherWriteScope>());
  const queuedAnswers = useRef<Record<string, { teacherScope?: TeacherWriteScope; firstEditAt: number; timer: ReturnType<typeof setTimeout>; run: (keepalive?: boolean, serialize?: boolean) => Promise<unknown> }>>({});
  const answerWrites = useRef<Promise<unknown>[]>([]);
  const testAnswerWrites = useRef(new Map<string, Promise<unknown>>());
  const latestAnswerWrites = useRef(new Map<string, { job: Promise<unknown>; retryOnExit?: () => unknown }>());
  const lastKeystrokeWrite = useRef(new Map<string, number>());
  const latestKeystroke = useRef(new Map<string, symbol>());
  // таймер, чат, словарь: клик в любом месте урока вне панели — панель закрывается
  useEffect(() => {
    if (!panel) return;
    const h = (e: MouseEvent) => { const el = e.target as HTMLElement; if (!el.closest(".cls-panel") && !el.closest(".cls-rail") && !el.closest("dialog") && !el.closest("[data-keep-panel]")) setPanel(null); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [panel]);

  // «Показать ученику» (указка): ученика переносит туда, где задание, — вкладка, секция, прокрутка; задание мигает зелёным 3 раза
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashFrame = useRef<number | null>(null);
  const lastStudentNavigation = useRef({ lesson: d.id, at: navigationTime(d.live) });
  const cancelFlash = useCallback(() => {
    clearTimeout(flashTimer.current ?? undefined);
    if (flashFrame.current !== null) cancelAnimationFrame(flashFrame.current);
  }, []);
  const flashTask = useCallback((taskId: string) => {
    cancelFlash();
    setFlash(null);
    flashFrame.current = requestAnimationFrame(() => { flashFrame.current = null; setFlash(taskId); });
    flashTimer.current = setTimeout(() => setFlash(null), 3600);
  }, [cancelFlash]);
  useEffect(() => cancelFlash, [cancelFlash, lessonStamp]);
  const spotlightRecovery = useRef<{
    lesson: string; before: ClassData["live"]; useSaved: boolean; hidden?: string[]; lockBoard?: boolean; pointer?: LiveState; retried?: boolean;
    skipSaved?: boolean; verifySaved?: boolean;
  } | null>(null);
  const pinnedAt = d.live.templatePinnedAt ?? 0;
  const prepareStudentRefresh = useCallback((useSaved: boolean, reconnecting = false) => {
    // A refresh or reconnect can start while a newer command is already waiting.
    const pending = spotlightRecovery.current;
    if (pending?.lesson !== d.id) {
      spotlightRecovery.current = { lesson: d.id, before: d.live, useSaved };
    } else if (useSaved && !pending.skipSaved) {
      pending.useSaved = true;
      if (reconnecting) pending.verifySaved = true;
    }
  }, [d.id, d.live]);
  const checkPinnedLesson = usePinnedLesson(d.id, d.templateId, pinnedAt, d.materialRevision, !!d.preview, true, reason => {
    // Same-template material edits must not replay old navigation commands or
    // move the student from the card they are currently editing.
    if (!teacher) prepareStudentRefresh(reason === "pin");
    router.refresh();
  }, () => { if (!teacher) retryStudentText(); }, room);
  const chooseTab = (next: ClassTab) => {
    setScrollTarget(null);
    const recovery = spotlightRecovery.current;
    if (!teacher && recovery) {
      recovery.useSaved = false;
      recovery.skipSaved = true;
      recovery.verifySaved = false;
      recovery.pointer = undefined;
    }
    setTab(next);
  };
  const [pointBy, setPointBy] = useState<{ name: string; at: number } | null>(null); // ученик указал на задание
  const [noteFlash, setNoteFlash] = useState(false); // учитель показал на заметки урока
  const spotlightRubric = useCallback((task: CTask) =>
    task.rubricId && d.rubrics.some((r) => r.id === task.rubricId) ? task.rubricId : d.rubrics[0]?.id ?? null,
  [d.rubrics]);
  const spotlight = useCallback((taskId: string, where?: string) => {
    const task = d.tasks.find((x) => x.id === taskId);
    if (!task) return;
    // учитель указал из домашки — во «Домашку»; иначе туда, где задание лежит
    const inHw = where === "homework" || task.section === "homework";
    setTab(inHw ? "homework" : "lesson");
    if (inHw && !teacher) setHwErr(false);
    if (!inHw) {
      const rid = spotlightRubric(task);
      if (rid) setRubric(rid);
    }
    flashTask(taskId);
    setScrollTarget({ lesson: d.id, taskId });
  }, [d.id, d.tasks, flashTask, spotlightRubric, teacher]);
  // A link to a second card in the already open lesson only changes
  // the fragment. No new document or server snapshot is guaranteed.
  useEffect(() => {
    const followLink = () => {
      const task = linkedLessonTask(d);
      if (task) spotlight(task.id, "lesson");
    };
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, [d, spotlight]);
  const showStudentNavigation = useCallback((view: LiveState, assignment: ClassData["homework"]) => {
    const last = lastStudentNavigation.current;
    const at = navigationTime(view);
    const commandPin = navigationPin(view);
    if (last.lesson !== d.id || at <= Math.max(last.at, pinnedAt) || (commandPin !== undefined && commandPin !== pinnedAt)) return;
    // Use server time, not the device wall clock. Consume an expired command
    // so a slower RSC response cannot replay it after the learner resumes.
    if (expiredRoomCommand(at, serverClock.current === null ? null : Date.now() + serverClock.current)) {
      lastStudentNavigation.current = { lesson: d.id, at };
      return;
    }
    const destination = view.classNavigation;
    if (destination?.at === at) {
      if (destination.templateId !== d.templateId ||
        (destination.tab === "lesson" && destination.rubricId !== null && !d.rubrics.some((section) => section.id === destination.rubricId))) return;
      lastStudentNavigation.current = { lesson: d.id, at };
      const alreadyHere = committedScrollLocation.current === locationScrollKey(lessonStamp, destination.tab, destination.rubricId);
      // Always enqueue the latest destination. An earlier command may still be waiting for React to commit.
      setPersonal(undefined); setBrowse(false);
      setTab(destination.tab);
      if (destination.tab === "lesson") setRubric(destination.rubricId);
      cancelFlash();
      setFlash(null);
      setScrollTarget(alreadyHere ? null : { lesson: d.id });
      return;
    }
    const target = view.spotlight;
    if (!target || (target.templateId !== undefined && target.templateId !== d.templateId)) return;
    const targetTab = target.tab ?? view.tab;
    const targetRubric = target.rubricId !== undefined ? target.rubricId : view.rubricId;
    const task = d.tasks.find((candidate) => candidate.id === target.taskId);
    if (!task || task.options?.teacherOnly) return;
    if (targetTab === "homework") {
      if (!assignedHomeworkTasks([task], assignment).length) return;
    } else if (targetTab !== "lesson" || task.section !== "lesson" || task.hidden || view.hidden?.includes(task.id) ||
      (targetRubric !== undefined && targetRubric !== spotlightRubric(task))) return;
    lastStudentNavigation.current = { lesson: d.id, at };
    setPersonal(undefined); setBrowse(false);
    spotlight(task.id, targetTab);
  }, [cancelFlash, d.id, d.rubrics, d.tasks, d.templateId, lessonStamp, pinnedAt, spotlight, spotlightRubric]);
  useEffect(() => {
    if (lastStudentNavigation.current.lesson !== d.id) {
      lastStudentNavigation.current = { lesson: d.id, at: navigationTime(d.live) };
      spotlightRecovery.current = null;
      return;
    }
    const recovery = spotlightRecovery.current;
    if (teacher || recovery?.lesson !== d.id || d.live === recovery.before) return;
    if ((navigationPin(recovery.pointer) ?? 0) > pinnedAt) {
      // An intermediate snapshot can arrive while a newer pin's command is waiting.
      recovery.before = d.live;
      return;
    }
    const pointer = navigationTime(recovery.pointer) > pinnedAt ? recovery.pointer : undefined;
    if (recovery.verifySaved && !pointer) {
      // The first snapshot may have started before the connection was interrupted.
      recovery.verifySaved = false;
      recovery.before = d.live;
      router.refresh();
      return;
    }
    // A snapshot started before an incoming command may not contain the new section or assignment.
    const snapshotIsOlder = navigationTime(pointer) > navigationTime(d.live);
    if (snapshotIsOlder && !recovery.retried) {
      recovery.retried = true;
      recovery.before = d.live;
      router.refresh();
      return;
    }
    spotlightRecovery.current = null;
    const visibility = recovery.hidden ?? d.live?.hidden;
    if (recovery.hidden === undefined || recovery.lockBoard === undefined) setLive((current) => ({
      ...current,
      ...(recovery.hidden === undefined ? { hidden: visibility } : {}),
      ...(recovery.lockBoard === undefined ? { lockBoard: d.live?.lockBoard } : {}),
    }));
    const latest = pointer && navigationTime(pointer) >= navigationTime(d.live) ? pointer
      : recovery.useSaved || pointer ? d.live : undefined;
    if (!snapshotIsOlder && latest) showStudentNavigation({ ...latest, hidden: visibility }, d.homework);
  }, [d.id, d.homework, d.live, pinnedAt, router, showStudentNavigation, teacher]);

  // One transition for SSE and the POST response. The marker is synchronous,
  // so even both arriving before React renders cannot reset a new selection twice.
  const [resetTick, setResetTick] = useState<Record<string, number>>({});
  const retrySeen = useRef(new Map<string, Record<string, unknown>>());
  const retryScopeStamp = useRef(lessonStamp);
  if (retryScopeStamp.current !== lessonStamp) {
    retrySeen.current.clear();
    retryScopeStamp.current = lessonStamp;
  }
  const commitRetry = useCallback((taskId: string, sid: string, incoming: Record<string, unknown>, changedAt: unknown) => {
    const scope = latestAnswerScope.current(taskId, sid);
    if (!scope || scope.assigned || (!teacher && sid !== own)) return;
    const key = JSON.stringify([sid, taskId, scope.revision, scope.generation]);
    const handled = retrySeen.current.get(key);
    if (handled && !isNewRetry(handled, incoming) || !isNewRetry(answersRef.current[sid]?.[taskId], incoming)) return;
    retrySeen.current.set(key, incoming);
    if (!teacher) for (const [draftKey, draft] of pendingStudentText.current) {
      if (draft.stamp === lessonStamp && draft.taskId === taskId && draft.taskRevision === (scope.revision ?? undefined) &&
          draft.generation === scope.generation) pendingStudentText.current.delete(draftKey);
    }
    refreshWriting(taskId, sid, changedAt, true);
    setAnsBy(all => {
      if (!sameAnswerScope(scope, latestAnswerScope.current(taskId, sid)) || lessonStamp !== lessonStampRef.current ||
          !isNewRetry(all[sid]?.[taskId], incoming)) return all;
      return { ...all, [sid]: { ...(all[sid] ?? {}), [taskId]: teacher ? incoming : publicLearnerAnswer(incoming) } };
    });
    setRevBy(all => ({ ...all, [sid]: Object.fromEntries(Object.entries(all[sid] ?? {}).filter(([id]) => id !== taskId)) }));
    setResetTick(current => ({ ...current, [taskId]: (current[taskId] ?? 0) + 1 }));
  }, [teacher, own, lessonStamp, refreshWriting]);
  const [videoSignal, setVideoSignal] = useState("");
  const onEvent = useCallback((ev: string, x: Record<string, unknown>) => {
    if ((ev === "videoChanged" || ev === "presence") && typeof x.videoVersion === "string") setVideoSignal(x.videoVersion);
    if (ev === "videoChanged") return;
    // чей ответ: sid; ученик группы получает только свои
    const sid = (x.sid as string | undefined) ?? own;
    const mineOnly = !teacher && x.sid !== undefined && x.sid !== own;
    if (ev === "writingPublished") {
      if (x.profile === "ege37") {
        if (!teacher && !mineOnly && typeof x.lessonId === "string")
          window.dispatchEvent(new CustomEvent("ege37-refresh", { detail: x.lessonId }));
        return;
      }
      if (!mineOnly && typeof x.taskId === "string") {
        const key = JSON.stringify([sid, x.taskId]);
        setWritingSignals(prev => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
      }
      return;
    }
    if (ev === "answer") {
      const taskId = x.taskId as string, key = x.key as string;
      if ((x.by !== d.me.id || x.persisted === true || (d.preview && typeof x.writingChangedAt === "number")) && !mineOnly) {
        setAnsBy((all) => {
          const a = all[sid] ?? {}, previous = a[taskId] ?? {};
          if (typeof x.testRound === "string" && x.testRound !== testRoundToken(previous)) return all;
          const exercise = d.tasks.find(task => task.id === taskId);
          if (previous.checked === true && ((buttonTest(exercise) && key === "ans") || closedKeys(exercise)?.includes(key))) return all;
          return { ...all, [sid]: { ...a, [taskId]: { ...previous, [key]: x.value, ...(x.gapResult as object), ...(x.closedResult as object), ...(key === "checked" && x.testAnswers !== undefined ? { ans: x.testAnswers } : {}), ...(x.hwDraft === true ? { hwDraft: true } : {}) } } };
        });
      }
      if (!teacher && !mineOnly && x.by !== d.me.id && latestAnswerScope.current(taskId, own)?.assigned &&
          !answerWrites.current.length && !Object.keys(queuedAnswers.current).length &&
          ![...pendingStudentText.current.values()].some(draft => draft.stamp === lessonStamp && draft.taskId === taskId)) {
        const prefix = JSON.stringify([d.id, own, taskId, key]).slice(0, -1) + ",";
        for (const ackKey of acknowledged.current.keys()) if (ackKey.startsWith(prefix)) acknowledged.current.delete(ackKey);
      }
      if (!mineOnly && (key === "text" || key === "val" || key === "recording" || key === "rec")) {
        refreshWriting(taskId, sid, x.writingChangedAt, false);
      }
      const assignment = reviewAssignmentFor(sid);
      if (!mineOnly && tab === "homework" && assignment && !["gnotes", "corr", "corrSent", "worked"].includes(key) &&
          d.tasks.some((task) => task.id === taskId && isAssignedHomeworkTask(task, assignment))) refreshHomework();
    }
    else if (ev === "live") {
      setLive((l) => ({ ...l, ...x }));
      if (!teacher) {
        const patch = x as LiveState;
        const commandPin = navigationPin(patch);
        const waitingForPin = commandPin !== undefined && commandPin > pinnedAt;
        if (waitingForPin) prepareStudentRefresh(true);
        const recovery = spotlightRecovery.current;
        if (recovery) {
          if (patch.hidden) recovery.hidden = patch.hidden;
          if (typeof patch.lockBoard === "boolean") recovery.lockBoard = patch.lockBoard;
          if (navigationTime(patch)) {
            recovery.useSaved = false;
            if (navigationTime(patch) > navigationTime(recovery.pointer)) recovery.pointer = patch;
          }
        }
        if ("page" in x && typeof x.page === "number") setPage(x.page);
        if (!teacher && patch.hidden && live.hidden?.some(id=>!patch.hidden!.includes(id))) router.refresh();
        if (typeof patch.hwErr === "boolean") {
          const next = { lesson: d.id, at: patch.hwErrAt ?? 0, errors: patch.hwErr };
          setHomeworkMode((current) => current.lesson === d.id && next.at < current.at ? current : next);
        }
        if (waitingForPin) checkPinnedLesson();
        else if (navigationTime(patch)) showStudentNavigation({ ...patch, hidden: patch.hidden ?? live.hidden }, hw);
      }
    } else if (ev === "classPosition" && teacher && typeof x.by === "string" && x.templateId === d.templateId) {
      const location = classLocation(x);
      const by = x.by;
      if (location) setClassPositions((locations) => ({ ...locations, [by]: { ...location, lesson: d.id, templateId: d.templateId } }));
    } else if (ev === "classPositionRequest" && !teacher && !d.preview) {
      setPositionRequest((current) => current + 1);
    } else if (ev === "hw") {
      setHw((h) => ({ ...h, ...x }));
      if (teacher && tab === "homework") router.refresh();
    }
    else if (ev === "board") {
      if (x.by === d.me.id) return;
      const obj = x.obj as BObj, pg = x.page as number;
      if (x.op === "laser") { window.dispatchEvent(new CustomEvent("vibeon-laser", { detail: { ...obj, by: x.by } })); return; }
      setBoard((b) => {
        const n = b.map((p) => [...p]);
        while (n.length <= pg) n.push([]);
        if (x.op === "add") n[pg].push(obj);
        if (x.op === "update") n[pg] = n[pg].map((o) => (o.id === obj.id ? { ...o, ...obj } : o));
        if (x.op === "del") n[pg] = n[pg].filter((o) => o.id !== obj.id);
        if (x.op === "clear") n[pg] = [];
        return n;
      });
    } else if (ev === "notepoint") {
      // заметки урока: учитель указал всем или именно мне
      if (!teacher && (!x.sid || x.sid === d.student?.id)) {
        setNoteFlash(false); requestAnimationFrame(() => setNoteFlash(true));
        document.getElementById("cls-snote")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        setTimeout(() => setNoteFlash(false), 3600);
      }
    } else if (ev === "goto") {
      if (!teacher && typeof x.url === "string" && x.url.startsWith("/class/")) {
        spotlightRecovery.current = null;
        router.push(x.url);
      }
    } else if (ev === "point") {
      if (teacher && x.by !== d.me.id) { spotlight(x.taskId as string, x.where as string | undefined); setPointBy({ name: String(x.name ?? ""), at: Date.now() }); setTimeout(() => setPointBy(null), 5000); }
    } else if (ev === "chat") {
      const message = x as unknown as Msg;
      const isNew = !receivedChatIds.current.has(message.id) && !msgsRef.current.some((item) => item.id === message.id);
      if (isNew && (message.edited || message.deleted)) return;
      receivedChatIds.current.add(message.id);
      setMsgs((items) => mergeMessages(items, [message], mergePersonal));
      if (isNew && teacher && !d.preview && panel !== "chat" && message.by !== d.me.id && document.visibilityState === "visible")
        setChatNotice({ ...message, name: chatNames[message.by] ?? t("cls.student") });
      if (message.deleted) setChatNotice((current) => current?.id === message.id ? null : current);
    } else if (ev === "chatRead" && (x.reader === d.me.id || x.sender === d.me.id)) {
      const ids = new Set(x.ids as string[]);
      if (x.sender === d.me.id) setReadIds((previous) => new Set([...previous, ...ids]));
      else setMsgs((items) => items.map((item) => ids.has(item.id) ? { ...item, read: true } : item));
    }
    else if (ev === "note" || ev === "snote") {
      room.invalidate();
      if (ev === "note" && x.who === "teacher") receiveNote.current(TEACHER_NOTE, x.text as string);
      if (ev === "snote" && (teacher || x.sid === own)) receiveNote.current(x.sid as string, x.text as string);
    }
    else if (ev === "retry") {
      // «Решить заново»: ответы задания — с чистого листа, прошлые — в попытках
      const taskId = x.taskId as string, who = x.sid as string;
      if (!teacher && who !== own) return;
      const incoming = x.payload as Record<string, unknown> | undefined;
      if (!incoming) return;
      if (typeof x.taskRevision === "string" && x.taskRevision !== latestAnswerScope.current(taskId, who)?.revision) return;
      if (typeof x.generation === "number" && x.generation !== latestAnswerScope.current(taskId, who)?.generation) return;
      commitRetry(taskId, who, incoming, x.writingChangedAt);
    }
    else if (ev === "reset") {
      // учитель сбросил ответы задания: одному ученику (sid) или всем
      const taskId = x.taskId as string, who = x.sid as string | null;
      if (!teacher && who && who !== own) return;
      if (!teacher) for (const [key, draft] of pendingStudentText.current) {
        if (draft.taskId === taskId) pendingStudentText.current.delete(key);
      }
      refreshWriting(taskId, who, x.writingChangedAt, true);
      setAnsBy((all) => Object.fromEntries(Object.entries(all).map(([k, a]) => [k, who && k !== who ? a : Object.fromEntries(Object.entries(a).filter(([tk]) => tk !== taskId))])));
      setRevBy((all) => Object.fromEntries(Object.entries(all).map(([k, r]) => [k, who && k !== who ? r : Object.fromEntries(Object.entries(r).filter(([tk]) => tk !== taskId))])));
      setResetTick((r) => ({ ...r, [taskId]: (r[taskId] ?? 0) + 1 }));
    }
    else if (ev === "review" && !mineOnly) {
      setRevBy((all) => ({ ...all, [sid]: { ...(all[sid] ?? {}), [x.taskId as string]: x.review as Review } }));
      if (tab === "homework") refreshHomework();
    }
    else if (ev === "word" && !mineOnly) {
      setWordsBy((all) => {
        const words = all[sid] ?? [];
        if (x.op !== "add") return { ...all, [sid]: words.filter((word) => word.id !== x.id) };
        const saved = x.word as Word;
        const updated = words.some((word) => word.id === saved.id)
          ? words.map((word) => word.id === saved.id ? saved : word)
          : [...words, saved];
        return { ...all, [sid]: updated };
      });
    }
    else if (ev === "door" && !teacher && !d.preview) hint(x.id);
    else if (ev === "delivery" && teacher) recordDelivery(x as Receipt);
    else if (ev === "presence") setClassPresence({ lesson: d.id, viewers: x.online as string[] });
    else if (ev === "platformPresence") setPlatformOnline(x.online as string[]);
    else if (ev === "imageAnnotationsChanged") router.refresh();
    else if (ev === "reload") {
      if (!teacher && x.templateChanged === true) {
        // The open student page must show the newly pinned lesson immediately.
        // Draft text from the previous material stays in this tab and is retried on return.
        prepareStudentRefresh(true);
        router.refresh();
        checkPinnedLesson();
        return;
      }
      if (!teacher) prepareStudentRefresh(false);
      router.refresh();
    }
    else if (ev === "homeworkReady" && !teacher && x.lessonId === (d.homeworkLessonId ?? d.id) && typeof x.receipt === "string")
      setReceipt({id:d.id, token:x.receipt});
    else if (ev === "meeting") {
      if (teacher) setMeeting(x as unknown as SessionMeeting);
      else {
        if (typeof x.readyId === "string") setReadyId(x.readyId);
        else if (typeof x.endedId === "string") setReadyId(id=>id===x.endedId ? undefined : id);
        setPracticeSignal(s => s + 1);
      }
    }
    else if (ev === "finished" && teacher) setMeeting(undefined);
    else if (ev === "finished" && !teacher) {
      setFinished(true);
      if (!d.preview) router.refresh();
    }
    else if (ev === "cheer" && !teacher && !d.preview && x.sid === own) setCheers((c) => (c.some((y) => y.id === (x.award as NewAward).id) ? c : [...c, x.award as NewAward]));
  }, [room, d.id, d.me.id, d.preview, d.tasks, d.templateId, pinnedAt, tab, reviewAssignmentFor, refreshHomework, refreshWriting, teacher, router, own, showStudentNavigation, spotlight, live.hidden, hw, panel, chatNames, t, setChatNotice, checkPinnedLesson, prepareStudentRefresh, commitRetry, lessonStamp]);
  const lastChatConnection = useRef<string | null>(null);
  const reconnectCheck = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => reconnectCheck.current?.abort(), [lessonStamp]);
  const { connected, send: liveSend, reconcile, serverClock } = useLive(d.id, room.report, onEvent, () => {
    setVideoSignal("connect:"+Date.now());
    void recoverTeacherAnswers(true);
    if(!teacher && d.ege37Enabled)window.dispatchEvent(new CustomEvent("ege37-refresh",{detail:d.homeworkLessonId??d.id}));
    checkPinnedLesson();
    if (lastChatConnection.current === d.id) {
      // An RSC response from a different build can cause Next to replace
      // both documents. Keep the open editors and the independent JSON/SSE
      // recovery alive until the user accepts the existing update notice.
      reconnectCheck.current?.abort();
      const request = new AbortController();
      reconnectCheck.current = request;
      const timeout = setTimeout(() => request.abort(), 5000);
      void fetch("/api/version", { cache: "no-store", signal: request.signal })
        .then(response => response.ok ? response.json() : null)
        .then(version => {
          if (request.signal.aborted || !navigator.onLine || version?.v !== process.env.NEXT_PUBLIC_BUILD) return;
          if (!teacher) prepareStudentRefresh(true, true);
          router.refresh();
        })
        .catch(() => { /* Next connection retries. Keep the open room on network errors. */ })
        .finally(() => clearTimeout(timeout));
    } else if (d.tasks.some((task) => writtenExercise(task) || isRecordingTask(task) || (task.section === "lesson" && task.options.images?.length))
      || (!teacher && !d.preview && tab === "homework")) {
      if (!teacher) prepareStudentRefresh(false);
      router.refresh();
    }
    lastChatConnection.current = d.id;
  });
  // просмотр «как видит ученик»: ничего не отправляем — только смотрим, живые изменения приходят
  const rawSend = useMemo(() => (d.preview ? (async () => ({ ok: true })) as typeof liveSend : liveSend), [d.preview, liveSend]);
  const saveSharedNote = useCallback(async (sid: string, text: string, base: string, keepalive: boolean) => {
    const result = await rawSend(sid === TEACHER_NOTE ? "note" : "snote",
      { text, base, actorId: d.me.id, ...(gTeacher && sid !== TEACHER_NOTE ? { studentId: sid } : {}) }, keepalive);
    room.invalidate();
    return result;
  }, [rawSend, gTeacher, room, d.me.id]);
  const shared = useSharedNotes(d, connected, saveSharedNote);
  useLayoutEffect(() => {
    receiveNote.current = shared.receive;
    room.status = (presence,delivery,invite) => {
      if (presence) setClassPresence({lesson:d.id,viewers:presence});
      if (teacher) recordDelivery(delivery);
      else if (!d.preview) hint(invite);
    };
    room.apply = (now, channel, state) => {
      serverClock.current = now - Date.now();
      reconcile.current(channel);
      if (!state) return;
      let repaired = shared.receive(TEACHER_NOTE, state.teacher);
      for (const { sid, text } of state.notes) if (shared.receive(sid, text)) repaired = true;
      if (repaired) room.report.mark("repair-note");
      if (!teacher && state.navigation) {
        const before = lastStudentNavigation.current.at;
        showStudentNavigation({ ...state.navigation, hidden: live.hidden }, hw);
        const at = lastStudentNavigation.current.at;
        if (at > before && !expiredRoomCommand(at, now)) room.report.mark("repair-navigation", now - at);
      }
    };
  }, [room, shared.receive, serverClock, reconcile, teacher, showStudentNavigation, live.hidden, hw]);
  const [studentView, setStudentView] = useState(false);
  const homeworkWrites = useRef(new Set<ReturnType<typeof liveSend>>());
  const [savedHomeworkEdits, setSavedHomeworkEdits] = useState<{ lesson: string; tasks: Set<string> }>();
  // учитель в группе действует за выбранного ученика: ответы, проверка, отзыв. Словарь выбирает получателя сам.
  const queueAnswer = useCallback((key: string, delay: number, run: (keepalive: boolean) => Promise<unknown>, teacherScope?: TeacherWriteScope) => {
    const prev = queuedAnswers.current[key];
    if (prev) clearTimeout(prev.timer);
    const now = performance.now();
    const firstEditAt = prev?.firstEditAt ?? now;
    const text = delay === KEYSTROKE_IDLE_MS;
    const edit = Symbol();
    if (text) latestKeystroke.current.set(key, edit);
    const idle = liveWriteDelay(firstEditAt, now, delay, text ? KEYSTROKE_MAX_WAIT_MS : undefined);
    const earliest = text ? (lastKeystrokeWrite.current.get(key) ?? -Infinity) + KEYSTROKE_MIN_INTERVAL_MS : now;
    const fire = (keepalive = false, serialize = true) => {
      delete queuedAnswers.current[key];
      const last = text && serialize ? latestAnswerWrites.current.get(key)?.job : undefined;
      const write = (onExit = keepalive) => {
        if (text) {
          // A newer snapshot may have appeared while this one waited for the network.
          if (latestKeystroke.current.get(key) !== edit) return Promise.resolve();
          lastKeystrokeWrite.current.set(key, performance.now());
        }
        return run(onExit);
      };
      const job = last ? last.then(() => write(), () => write()) : write();
      answerWrites.current.push(job);
      if (teacherScope) activeTeacherWrites.current.set(job, teacherScope);
      latestAnswerWrites.current.set(key, { job, retryOnExit: keepalive && !last ? undefined : () => write(true) });
      void job.finally(() => {
        answerWrites.current = answerWrites.current.filter((item) => item !== job);
        activeTeacherWrites.current.delete(job);
        if (latestAnswerWrites.current.get(key)?.job === job) latestAnswerWrites.current.delete(key);
      });
      return job;
    };
    queuedAnswers.current[key] = { teacherScope, firstEditAt, timer: setTimeout(() => void fire(), Math.max(idle, earliest - now)), run: fire };
  }, []);
  const send = useCallback((type: string, data: Record<string, unknown> = {}, keepalive = false) => {
    if (!teacher && (type === "answer" || type === "hwSubmit") && new URLSearchParams(location.search).has("practice"))
      data = {...data,fromPractice:true};
    const request = rawSend(type, gTeacher ? { studentId: viewRef.current, ...data } : data, keepalive);
    if (!teacher && !keepalive && type === "answer" && typeof data.taskId === "string") {
      const taskId = data.taskId;
      void request.then((result) => {
        if (result.ok) setSavedHomeworkEdits((saved) => saved?.lesson === d.id && saved.tasks.has(taskId)
          ? saved : { lesson: d.id, tasks: new Set([...(saved?.lesson === d.id ? saved.tasks : []), taskId]) });
      }, () => {});
    }
    if (teacher && dashboardChanges.has(type)) {
      homeworkWrites.current.add(request);
      const forget = () => { homeworkWrites.current.delete(request); };
      void request.then(forget, forget);
    }
    if (type === "chat" || type === "chatEdit" || type === "chatDel") {
      void request.then((result) => {
        if (result?.ok && result.message) setMsgs((items) => mergeMessages(items, [result.message], mergePersonal));
      }, () => {});
    }
    const word = data.word;
    if (type === "word" && data.op === "add" && typeof word === "string") {
      void request.then((result) => {
        if (!result?.ok) return;
        const kind = result.status === "confirm" ? result.savedChange : result.status;
        if (kind === "added" || kind === "updated") {
          showWordSaved({ word: word.trim().replace(/\s+/g, " "), translation: result.savedTranslation ?? null, kind });
        }
      });
    }
    return request;
  }, [rawSend, gTeacher, teacher, d.id, showWordSaved]);
  const flushAnswers = useCallback(async (keepalive = false, retryActive = keepalive) => {
    const queued = queuedAnswers.current;
    const waiting = Object.values(queued);
    queuedAnswers.current = {};
    for (const item of waiting) clearTimeout(item.timer);
    const activeWrites = [...answerWrites.current, ...waiting.map((item) => item.run(keepalive, !retryActive))];
    if (retryActive) {
      for (const [key, active] of latestAnswerWrites.current) {
        if (!queued[key]) active.retryOnExit?.();
        active.retryOnExit = undefined;
      }
    }
    await Promise.allSettled(activeWrites);
  }, []);
  useEffect(() => {
    const flush = () => { void flushAnswers(true); };
    const onVisibilityChange = () => { if (document.visibilityState === "hidden") void flushAnswers(true, false); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      void flushAnswers();
    };
  }, [d.id, flushAnswers]);
  const [leaving, setLeaving] = useState<{ proceed: () => void; unsafe: boolean; audio:boolean }>();
  const [resume, setResume] = useState<StepInfo>();
  const shortOpening = useRef<ShortOpening | undefined>(undefined);
  const setShortOpening = useCallback((opening?: ShortOpening) => { shortOpening.current = opening; }, []);
  useEffect(() => {
    const clear = () => setShortOpening();
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, [setShortOpening]);
  const [filterEpoch, setFilterEpoch] = useState(0);
  const homeworkKey = filterEpoch + ":" + homeworkLessonId + ":" +
    Object.values(d.discussionByLesson?.[homeworkLessonId]?.history ?? {}).reduce((n, rows) => n + rows.length, 0);
  // A teacher's error review or a new attempt on a different task must not unmount a local recording.
  // Keep the current view until Recorder drops its existing local-only marker. Assignments still update.
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main || teacher || tab !== "homework") { setRecordingView(undefined); return; }
    const sync = () => {
      if (!main.querySelector("[data-local-audio]")) setRecordingView(undefined);
      else setRecordingView(current => current?.lesson === d.id ? current : { lesson: d.id, key: homeworkKey, errors: hwErr });
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(main, { subtree: true, attributes: true, attributeFilter: ["data-local-audio"], childList: !!recordingHere });
    return () => observer.disconnect();
  }, [teacher, tab, d.id, homeworkKey, hwErr, recordingHere]);
  useEffect(() => {
    if (!resume) return;
    const handle = window.setTimeout(() => { focusStep(resume); setResume(undefined); },450);
    return () => clearTimeout(handle);
  },[resume]);
  async function leaveHomework(proceed: () => void) {
    if (teacher || d.preview || tab !== "homework") return proceed();
    await flushAnswers();
    const audio = !!mainRef.current?.querySelector("[data-local-audio]");
    const unsafe = audio || !!pendingStudentText.current.size;
    const steps = currentSteps.current;
    const finish = () => {
      if (d.homeworkSupport?.fragments) resetFragments(homeworkLessonId);
      proceed();
    };
    if (unsafe || orderedActions(steps).some(required) && steps.some(s => s.filled || s.phase === "completed" || s.phase === "revision"))
      setLeaving({ proceed: finish, unsafe, audio });
    else finish();
  }
  async function navigateHomework(href: string) {
    if (!teacher) return leaveHomework(() => router.push(href));
    await Promise.allSettled(homeworkWrites.current);
    await flushAnswers();
    router.push(href);
  }
  async function selectHomeworkLearner(sid: string) {
    await Promise.allSettled(homeworkWrites.current);
    await flushAnswers();
    if (lessonStamp !== lessonStampRef.current) return;
    if (!sid || d.group?.members.some((member) => member.sid === sid)) {
      setHomeworkSelection({ lesson: d.id, learner: sid || undefined });
      return;
    }
    const entry = d.homeworkHistory?.find((item) => item.sid === sid);
    if (entry) void navigateHomework(homeworkHistoryLink(entry.id, historyFrom, sid));
  }
  async function recoverTeacherAnswers(onReconnect = false) {
    if (onReconnect && teacher) void flushAnswers();
    if (lessonStamp !== lessonStampRef.current) return;
    // A stalled request after a deploy must not freeze unrelated students or cards.
    // Protect only the teacher's own pending card, not the entire classroom.
    if ((!teacher && (d.preview || tab !== "lesson")) || recoveryInFlight.current?.stamp === lessonStamp ||
        (!teacher && (answerWrites.current.length || Object.keys(queuedAnswers.current).length))) return;
    recoveryInFlight.current?.controller.abort();
    const controller = new AbortController();
    const flight = { stamp: lessonStamp, controller };
    recoveryInFlight.current = flight;
    const request = ++answerRecovery.current;
    const before = answersRef.current;
    const teacherBusyCards = () => new Set([
      ...activeTeacherWrites.current.values(),
      ...Object.values(queuedAnswers.current).flatMap(item => item.teacherScope ? [item.teacherScope] : []),
    ].map(({ sid, taskId }) => JSON.stringify([sid, taskId])));
    const busyBefore = teacher ? teacherBusyCards() : new Set<string>();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(`/api/class/${d.id}/answers?templateId=${encodeURIComponent(d.templateId ?? "")}${teacher ? "" : "&scope=own"}`, {
        cache: "no-store", signal: controller.signal,
      });
      if (!response.ok) return;
      const saved = await response.json() as Record<string, Answers> | LearnerAnswerSnapshot | null;
      if (!saved || request !== answerRecovery.current || lessonStamp !== lessonStampRef.current || controller.signal.aborted) return;
      if (!teacher) {
        const snapshot = saved as LearnerAnswerSnapshot;
        const eligible = d.tasks.filter(task => task.section === "lesson" && !task.hidden && !task.options?.teacherOnly &&
          !d.managedWriting?.includes(task.id) && canRecoverLessonAnswer(task, !!answerScopeFor(task.id, own)?.assigned));
        setAnsBy(current => {
          const latest = latestAnswerSnapshot.current;
          if (lessonStamp !== lessonStampRef.current || latest.tab !== "lesson" ||
              snapshot.pinnedAt !== (latest.d.live.templatePinnedAt ?? 0) ||
              answerWrites.current.length || Object.keys(queuedAnswers.current).length) return current;
          const ids = eligible.filter(task => sameAnswerScope(snapshot.scopes[task.id], answerScopeFor(task.id, own)) &&
            sameAnswerScope(snapshot.scopes[task.id], latestAnswerScope.current(task.id, own)) &&
            !latest.d.managedWriting?.includes(task.id) &&
            ![...pendingStudentText.current.values()].some(edit => edit.stamp === lessonStamp && edit.taskId === task.id))
            .map(task => task.id);
          const old = current[own] ?? {};
          const recovered = recoverLearnerAnswerMap(old, before[own] ?? {}, snapshot.answers, ids);
          if (JSON.stringify(recovered) === JSON.stringify(old)) return current;
          // A teacher's committed correction can change the CAS baseline of an
          // assigned ordinary card. There is no pending learner write here;
          // the next edit should compare against the recovered saved value.
          for (const id of ids) if (snapshot.scopes[id]?.assigned && JSON.stringify(recovered[id]) !== JSON.stringify(old[id])) {
            const prefix = JSON.stringify([d.id, own, id]).slice(0, -1) + ",";
            for (const key of acknowledged.current.keys()) if (key.startsWith(prefix)) acknowledged.current.delete(key);
          }
          return { ...current, [own]: recovered };
        });
        return;
      }
      const taskIds = d.tasks.filter(task => onReconnect || task.section === "lesson").map(({ id }) => id);
      setAnsBy((current) => {
        const next = { ...current };
        let changed = false;
        const busyNow = teacherBusyCards();
        for (const [sid, answers] of Object.entries(saved as Record<string, Answers>)) {
          const old = current[sid] ?? {};
          const eligible = taskIds.filter(id => !busyBefore.has(JSON.stringify([sid, id])) && !busyNow.has(JSON.stringify([sid, id])));
          const recovered = recoverAnswerMap(old, before[sid] ?? {}, answers, eligible);
          if (JSON.stringify(recovered) !== JSON.stringify(old)) {
            next[sid] = recovered;
            changed = true;
          }
        }
        return changed ? next : current;
      });
    } catch { /* The next visible-tab check or reconnect retries. */ }
    finally {
      clearTimeout(timeout);
      if (recoveryInFlight.current === flight) recoveryInFlight.current = undefined;
    }
  }
  const answerRecoveryRef = useRef(recoverTeacherAnswers);
  answerRecoveryRef.current = recoverTeacherAnswers;
  useEffect(() => {
    if (d.preview || tab !== "lesson") return;
    // SSE is still the fast path. A stream can remain open while an individual
    // event is lost (or a proxy buffers it), so reconcile saved answers without
    // reloading the lesson or interrupting the teacher's local navigation.
    const check = () => { if (!document.hidden && navigator.onLine) void answerRecoveryRef.current(); };
    check();
    const timer = setInterval(check, 1_500);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      recoveryInFlight.current?.controller.abort();
      recoveryInFlight.current = undefined;
      ++answerRecovery.current;
    };
  }, [teacher, tab, d.id, d.templateId, d.preview]);
  const returnToCabinet = async () => {
    await Promise.allSettled(homeworkWrites.current);
    try {
      await refreshTeacherDashboard();
    } finally {
      router.push(d.homeHref);
    }
  };
  const onCabinetNavigate = teacher ? (event: { preventDefault: () => void }) => {
    event.preventDefault();
    void returnToCabinet().catch(() => {});
  } : tab === "homework" ? (event: { preventDefault: () => void }) => {
    event.preventDefault();
    void leaveHomework(() => router.push(d.homeHref));
  } : undefined;
  // новая секция прямо на уроке: сохраняется в урок, у всех обновляется
  const [addSec, setAddSec] = useState(false);
  const [secName, setSecName] = useState("");
  const [sectionError, setSectionError] = useState<string | null>(null);
  const addSection = async (title: string) => {
    const x = sectionTitle(title);
    if (!x || !d.templateId) return;
    if (x.length > MAX_SECTION_TITLE) {
      setSectionError(t("bld.secTitleTooLong", { max: MAX_SECTION_TITLE }));
      return;
    }
    const r = { id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now()), title: x };
    setAddSec(false);
    const result = await setRubrics(d.templateId, [...d.rubrics, r]).catch(() => null);
    if (!result?.ok) {
      setAddSec(true);
      setSectionError(result?.error ?? t("bld.secSaveFailed"));
      return;
    }
    setSecName(""); setSectionError(null);
    chooseTab("lesson"); setRubric(r.id);
    await send("reload"); router.refresh();
  };
  const confirmedWriting = (id: string) => !!d.writingCards?.[homeworkLessonId]?.[id]?.submitted ||
    d.homeworkReviewStatuses?.[homeworkSid]?.[id] === "REVIEWED" || (!teacher && statusesAll[id] === "REVIEWED");
  const needsReviewFor = (task: CTask, sid: string) => needsHomeworkReview(
    task, reviewAssignmentFor(sid), ansBy[sid]?.[task.id], d.homeworkReviewStatuses?.[sid]?.[task.id], !!revBy[sid]?.[task.id], undefined, confirmedWriting(task.id),
  );
  const difficulties = useDifficulties(d, ansBy, connected, resetTick, generationFor);
  const sidFor = (task: CTask): string | null => {
    if (!gTeacher) return viewSid;
    if (tab === "homework") return homeworkSid;
    const picked = taskView[task.id];
    if (picked === "") return null;
    return picked || viewSid;
  };
  // учитель в группе без выбранного ученика пробует задание сам — его ответы никуда не сохраняются
  const [sandbox, setSandbox] = useState<Answers>({});
  // «Сбросить ответы»: счётчик пересоздаёт задание с чистого листа
  // Both the group teacher view and individual classroom optimistically
  // render input. Restore only the same lesson, assignment and attempt.
  const reconcileResult = useCallback((result: Awaited<ReturnType<typeof liveSend>>, sid: string, taskId: string,
    key: string, value: unknown, testRound: string | undefined, scope: AnswerScope | undefined) => {
    if ((!result.recovery && !result.gapResult && !result.closedResult) || lessonStamp !== lessonStampRef.current ||
        !sameAnswerScope(scope, latestAnswerScope.current(taskId, sid))) return;
    setAnsBy(all => {
      const previous = all[sid]?.[taskId];
      if (testRoundToken(previous) !== testRound) return all;
      const recovered = result.recovery ?? { ...previous, ...result.gapResult, ...result.closedResult,
        ...(key === "val" && previous?.val !== value ? { val: previous?.val } : {}) };
      return { ...all, [sid]: { ...all[sid], [taskId]: recovered } };
    });
    if (result.recovery) {
      setWritingSignals(prev => ({ ...prev, [JSON.stringify([sid, taskId])]: Date.now() }));
      router.refresh();
    }
  }, [lessonStamp, router]);

  const setAnswerFor = useCallback((sid: string, taskId: string, key: string, value: unknown, meta?: AnswerWriteMeta) => {
    const exercise = d.tasks.find(task => task.id === taskId);
    const taskRevision = builderRevision(exercise?.options);
    const gap = typedGap(exercise) && ["val", "checked"].includes(key);
    const keys = closedKeys(exercise);
    const closed = keys && (keys.includes(key) || key === "checked");
    if (closed && answersRef.current[sid]?.[taskId]?.checked === true) return;
    const test = closed || gap || (exercise && lessonWriting(exercise) && ["text", "val"].includes(key)) ||
      buttonTest(exercise) && ["ans", "checked"].includes(key);
    const testRound = test ? testRoundToken(answersRef.current[sid]?.[taskId]) : undefined;
    const generation = generationFor(taskId, sid);
    const scope = latestAnswerScope.current(taskId, sid);
    setAnsBy(optimisticAnswer(sid, taskId, key, value, meta, gap));
    const write = async (keepalive: boolean) => {
      const result = await rawSend("answer", { taskId, key, value, studentId: sid, generation, testRound, ...meta, taskRevision }, keepalive);
      if (!result.ok && result.error === "stale task") rememberStaleTask(taskId, key, value);
      if (!keepalive) reconcileResult(result, sid, taskId, key, value, testRound, scope);
      if (test && !result.ok && result.testResult && !keepalive) {
        // A learner may have checked this test before the teacher's group-tab
        // write reached the server. Restore the verified result, not the draft.
        setAnsBy(all => {
          if (lessonStamp !== lessonStampRef.current || !sameAnswerScope(scope, latestAnswerScope.current(taskId, sid))) return all;
          const previous = all[sid]?.[taskId];
          const recovered = applyTestRecovery(previous, testRound, result.testResult);
          return recovered === previous ? all : { ...all, [sid]: { ...all[sid], [taskId]: recovered! } };
        });
        router.refresh();
      }
      return result;
    };
    queueAnswer(sid + taskId + key, 0, async (keepalive) => {
      if (!test || keepalive) return write(keepalive);
      const scope = JSON.stringify([d.id, sid, taskId, generation, testRound, taskRevision]);
      const earlier = testAnswerWrites.current.get(scope);
      const job = earlier ? earlier.then(() => write(false), () => write(false)) : write(false);
      testAnswerWrites.current.set(scope, job);
      try { return await job; }
      finally { if (testAnswerWrites.current.get(scope) === job) testAnswerWrites.current.delete(scope); }
    }, { sid, taskId });
  }, [rawSend, queueAnswer, generationFor, d.id, d.tasks, router, rememberStaleTask, lessonStamp, reconcileResult]);

  // Активное время ученика над заданиями (внимание, а не только ввод):
  //  • ученик что-то делает — ввод, нажатие, выбор, прокрутка, мышь, касание; без этого 45 с — время не идёт (ушёл);
  //  • недавно (≤ 45 с) действовал внутри задания — время этому заданию; просто читает/листает — заданию в середине экрана;
  //  • внутри задания играет видео или аудио — время ему, даже если ученик не двигается; вкладка скрыта — не считаем.
  //  Раз в 5 с копим, раз в минуту — на сервер; там делится на «урок по расписанию» и «вне урока» (домашка).
  useEffect(() => {
    if (teacher || d.preview || personal || browse) return;
    const acc: Record<string, number> = {};
    let task: string | null = null, taskAt = 0, activeAt = Date.now();
    const IDLE = 45_000;
    const taskOf = (el: Element | null) => (el?.closest?.('[id^="task-"]') as HTMLElement | null)?.id.slice(5) ?? null;
    const act = (e: Event) => { activeAt = Date.now(); const id = taskOf(e.target as Element | null); if (id) { task = id; taskAt = activeAt; } };
    const seen = () => { activeAt = Date.now(); }; // прокрутка, мышь — ученик здесь, но задание определим по экрану
    const evs = ["input", "keydown", "pointerdown", "change", "focusin"];
    const pas = ["scroll", "wheel", "mousemove", "touchmove"];
    evs.forEach((e) => document.addEventListener(e, act, true));
    pas.forEach((e) => document.addEventListener(e, seen, { capture: true, passive: true }));
    // задание в середине экрана: то, что пересекает линию на 40% высоты окна
    const centered = () => {
      const y = window.innerHeight * 0.4;
      for (const el of Array.from(document.querySelectorAll('[id^="task-"]'))) { const r = el.getBoundingClientRect(); if (r.top <= y && r.bottom >= y) return el.id.slice(5); }
      return null;
    };
    const playing = () => { for (const m of Array.from(document.querySelectorAll("video, audio")) as HTMLMediaElement[]) if (!m.paused && !m.ended) { const id = taskOf(m); if (id) return id; } return null; };
    const tick = setInterval(() => {
      if (document.hidden) return;
      const now = Date.now();
      const media = playing();
      const who = media ?? (now - activeAt < IDLE ? (task && now - taskAt < IDLE ? task : centered()) : null);
      if (who) acc[who] = (acc[who] ?? 0) + 5000;
    }, 5000);
    const flush = () => {
      const items = { ...acc }; for (const k of Object.keys(acc)) delete acc[k];
      if (Object.keys(items).length) void fetch(`/api/class/${d.id}/act`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "tick", items }), keepalive: true }).catch(() => {});
    };
    const fl = setInterval(flush, 60_000);
    window.addEventListener("pagehide", flush);
    return () => { evs.forEach((e) => document.removeEventListener(e, act, true)); pas.forEach((e) => document.removeEventListener(e, seen, true)); clearInterval(tick); clearInterval(fl); window.removeEventListener("pagehide", flush); flush(); };
  }, [teacher, d.preview, d.id, personal, browse]);

  // ответы: сразу в интерфейс, на сервер — с небольшой задержкой (набор текста)
  const setAnswer = useCallback((taskId: string, key: string, value: unknown, meta?: AnswerWriteMeta) => {
    const sid = viewRef.current;
    const exercise = d.tasks.find(task => task.id === taskId);
    const taskRevision = builderRevision(exercise?.options);
    const gap = typedGap(exercise) && ["val", "checked"].includes(key);
    const keys = closedKeys(exercise);
    const closed = keys && (keys.includes(key) || key === "checked");
    if (closed && answersRef.current[sid]?.[taskId]?.checked === true) return;
    const test = closed || gap || (exercise && lessonWriting(exercise) && ["text", "val"].includes(key)) ||
      buttonTest(exercise) && ["ans", "checked"].includes(key);
    const sorting = isFreeSort(exercise?.type) && key === "place";
    const testRound = test || sorting ? testRoundToken(answersRef.current[sid]?.[taskId]) : undefined;
    setAnsBy(optimisticAnswer(sid, taskId, key, value, meta, gap));
    const text = !teacher && (sorting || key === "val" || key === "text" || key === "cell" || key === "fix" || key === "rec" || key.startsWith("wordExample:"));
    const queueKey = teacher ? sid + taskId + key : JSON.stringify([d.id, sid, taskId, key]);
    const assigned = !teacher && !d.preview && d.tasks.some((task) => task.id === taskId && isAssignedHomeworkTask(task, d.homework));
    const generation = generationFor(taskId, sid);
    const capturedScope = latestAnswerScope.current(taskId, sid);
    const versionKey = JSON.stringify([d.id, sid, taskId, key, generation, (answersRef.current[sid]?.[taskId]?.rounds as unknown[])?.length ?? 0, taskRevision]);
    const guard = (assigned || sorting) && text && !key.startsWith("wordExample:");
    if (guard && !acknowledged.current.has(versionKey))
      acknowledged.current.set(versionKey, answersRef.current[sid]?.[taskId]?.[key] ?? null);
    // Capture at edit time. A delayed autosave must never borrow a later opening.
    const opening = assigned && tab === "homework" ? shortOpening.current : undefined;
    if (opening && taskId !== opening.target.taskId) shortOpening.current = undefined;
    const attemptWrite = async (keepalive: boolean) => {
      const expected = guard ? acknowledged.current.get(versionKey) : undefined;
      const shortExposure = opening && opening === shortOpening.current && opening.expires > Date.now()
        ? opening.id : undefined;
      const result = await send("answer", { taskId, key, value, homework: assigned, generation, expected, shortExposure, testRound, ...meta, taskRevision }, keepalive);
      if (!result.ok && result.error === "stale task") rememberStaleTask(taskId, key, value);
      if (!keepalive) reconcileResult(result, sid, taskId, key, value, testRound, capturedScope);
      if (test && !result.ok && result.testResult && !keepalive) {
        // Unlike a draft, the committed selection received from the server is
        // authoritative. Another tab or a deliberate retry may have won the race.
        setAnsBy(all => {
          if (lessonStamp !== lessonStampRef.current || !sameAnswerScope(capturedScope, latestAnswerScope.current(taskId, sid))) return all;
          const previous = all[sid]?.[taskId];
          const recovered = applyTestRecovery(previous, testRound, result.testResult);
          return recovered === previous ? all : { ...all, [sid]: { ...all[sid], [taskId]: recovered! } };
        });
        router.refresh();
      }
      if (gap && (result.gapResult || result.recovery)) {
        const valKey = JSON.stringify([d.id, sid, taskId, "val", generation, (answersRef.current[sid]?.[taskId]?.rounds as unknown[])?.length ?? 0, taskRevision]);
        acknowledged.current.set(valKey, (result.recovery ?? result.gapResult).val ?? null);
      } else if (guard && (result.ok || result.recovery)) acknowledged.current.set(versionKey, result.recovery ? result.recovery[key] ?? null : value ?? null);
      return result;
    };
    const write = async (keepalive: boolean) => {
      if ((!test && !sorting) || keepalive) return attemptWrite(keepalive);
      // A check must follow already-fired selection writes, even when requests
      // travel at different speeds. Its snapshot also makes the check atomic.
      const scope = JSON.stringify([d.id, sid, taskId, generation, testRound, taskRevision]);
      const earlier = testAnswerWrites.current.get(scope);
      const job = earlier ? earlier.then(() => attemptWrite(false), () => attemptWrite(false)) : attemptWrite(false);
      testAnswerWrites.current.set(scope, job);
      try { return await job; }
      finally { if (testAnswerWrites.current.get(scope) === job) testAnswerWrites.current.delete(scope); }
    };
    if (assigned) {
      const storage = draftPrefix + JSON.stringify([taskId, key, generation, (answersRef.current[sid]?.[taskId]?.rounds as unknown[])?.length ?? 0, ...(taskRevision ? [taskRevision] : [])]);
      const snapshot = JSON.stringify({ value, ...(test ? { testRound } : {}), ...meta });
      try { sessionStorage.setItem(storage, snapshot); } catch { /* Keep in-memory retry and exit warning. */ }
      setSaveState("saving");
      setRecovery((items) => items.filter((item) => item.storage !== storage));
      const draft = { stamp: lessonStamp, assigned: true, taskId, generation, taskRevision, field: key, value, retryAfter: 0, write: async (keepalive: boolean) => {
        if (!keepalive && opening?.ready && opening === shortOpening.current) await opening.ready;
        if (pendingStudentText.current.get(queueKey) !== draft) return;
        const result = await write(keepalive);
        if (pendingStudentText.current.get(queueKey) !== draft) return;
        if (!result.ok && !(test && (result.testResult || result.recovery))) {
          const stale = ["stale assignment","homework revision","stale field","stale task","test locked","test attempt changed"].includes(result.error ?? "");
          setConflict(stale);
          if (!draft.retryAfter && !stale) void send("hwSaveError", { taskId });
          draft.retryAfter = stale ? Infinity : performance.now() + 4000;

          setSaveState("error");
          return;
        }
        pendingStudentText.current.delete(queueKey);
        try { if (sessionStorage.getItem(storage) === snapshot) sessionStorage.removeItem(storage); } catch {}
        if (result.hwDraft) setAnsBy((all) => ({ ...all, [sid]: { ...all[sid], [taskId]: { ...all[sid]?.[taskId], hwDraft: true } } }));
        if (!pendingStudentText.current.size) setSaveState("saved");
        refreshHomework();
      } };
      pendingStudentText.current.set(queueKey, draft);
      queueAnswer(queueKey, text && !meta?.gapField ? KEYSTROKE_IDLE_MS : 0, draft.write);
      return;
    }
    if ((text || test) && !d.preview && (tab === "lesson" || key.startsWith("wordExample:"))) {
      // The teacher can switch templates before the debounce has reached the server.
      // Retain the edit in this tab, and retry it if the class returns to this template.
      const draft = { stamp: lessonStamp, taskId, generation, taskRevision, field: key, value, retryAfter: 0, write: async (keepalive: boolean) => {
        if (pendingStudentText.current.get(queueKey) !== draft) return;
        draft.retryAfter = performance.now() + 2_000;
        const result = await write(keepalive);
        if (sorting && result.error === "stale field") router.refresh();
        if ((result.ok || test && (result.testResult || result.recovery) || result.error === "stale task" || sorting && result.error === "stale field") && pendingStudentText.current.get(queueKey) === draft) pendingStudentText.current.delete(queueKey);
      } };
      pendingStudentText.current.set(queueKey, draft);
      queueAnswer(queueKey, text && !meta?.gapField ? KEYSTROKE_IDLE_MS : 0, draft.write);
    } else {
      pendingStudentText.current.delete(queueKey);
      queueAnswer(queueKey, text && !meta?.gapField ? KEYSTROKE_IDLE_MS : 0, write, teacher ? { sid, taskId } : undefined);
    }
  }, [send, queueAnswer, teacher, d.id, d.preview, lessonStamp, tab, d.tasks, d.homework, draftPrefix, generationFor, refreshHomework, router, rememberStaleTask, reconcileResult]);
  useEffect(() => {
    if (teacher || d.preview) return;
    try {
      const saved: LocalDraft[] = [];
      let detached = false;
      for (const storage of Object.keys(sessionStorage)) {
        if (!storage.startsWith(draftPrefix)) continue;
        try {
          const [taskId, key, generation, rounds, taskRevision] = JSON.parse(storage.slice(draftPrefix.length));
          const task = d.tasks.find((item) => item.id === taskId);
          if (!task || !isAssignedHomeworkTask(task, d.homework) || d.managedWriting?.includes(taskId) ||
              !Number.isSafeInteger(generation) || generation < 0 || !Number.isSafeInteger(rounds) || rounds < 0 ||
              typeof key !== "string") continue;
          const { value, testRound, testAnswers, closedAnswers, gapField, gapValues } = JSON.parse(sessionStorage.getItem(storage)!);
          const queueKey = JSON.stringify([d.id, own, taskId, key]);
          const generationNow = generationFor(taskId, own);
          const revisionChanged = taskRevision !== builderRevision(task.options);
          if (!revisionChanged && ((buttonTest(task) && ["ans", "checked"].includes(key)) || closedKeys(task)?.includes(key) || (closedKeys(task) && key === "checked")) && generation === generationNow &&
              (d.answers[taskId]?.checked === true || typeof testRound === "string" && testRound !== testRoundToken(d.answers[taskId]))) {
            sessionStorage.removeItem(storage);
            continue;
          }
          if (generation < generationNow || revisionChanged) {
            // An old request must not block editing or be retried against the new assignment.
            if (pendingStudentText.current.get(queueKey)?.generation === generation &&
                pendingStudentText.current.get(queueKey)?.taskRevision === taskRevision) {
              pendingStudentText.current.delete(queueKey);
              detached = true;
            }
            if (!previousText(key, value)) continue;
          } else {
            if (generation !== generationNow || rounds !== ((d.answers[taskId]?.rounds as unknown[])?.length ?? 0) ||
                pendingStudentText.current.has(queueKey)) continue;
            if (JSON.stringify(value) === JSON.stringify(d.answers[taskId]?.[key])) {
              sessionStorage.removeItem(storage);
              continue;
            }
          }
          saved.push({ taskId, key, value, storage, generation, rounds, testRound, testAnswers, closedAnswers, gapField, gapValues, taskRevision });
        } catch { /* Ignore only the unreadable entry. */ }
      }
      if (detached && !pendingStudentText.current.size) {
        setConflict(false);
        setSaveState(undefined);
      }
      setRecovery(saved);
    } catch { /* Storage is optional. */ }
  }, [teacher, d.preview, draftPrefix, d.tasks, d.homework, d.managedWriting, d.answers, generationFor, own, d.id]);
  useEffect(() => {
    if (teacher || d.preview) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!pendingStudentText.current.size || tab !== "homework") return;
      event.preventDefault();
      event.returnValue = true;
    };
    const timer = setInterval(() => { if (navigator.onLine && pendingStudentText.current.size) retryStudentText(); }, 5000);
    window.addEventListener("beforeunload", warn);
    return () => { clearInterval(timer); window.removeEventListener("beforeunload", warn); };
  }, [teacher, d.preview, lessonStamp, tab]);
  function retryStudentText() {
    const now = performance.now();
    for (const [key, draft] of pendingStudentText.current) {
      if (draft.stamp === lessonStamp && now >= draft.retryAfter &&
          !queuedAnswers.current[key] && !latestAnswerWrites.current.has(key)) {
        queueAnswer(key, KEYSTROKE_IDLE_MS, draft.write);
      }
    }
  }

  const patchLive = (p: LiveState) => {
    setLive((l) => ({ ...l, ...p }));
    void send("live", { patch: p, ...(p.spotlight ? { templateId: d.templateId, pinnedAt } : {}) }).then(result=>{
      if (p.spotlight) { setTransferError(!result.ok); recordDelivery(result.delivery); }
    });
  };
  const toggleTranslation = async () => {
    setTranslationPending(true);
    setTranslationFailed(false);
    const contextTranslation = !translationEnabled;
    const result = await rawSend("live", { patch: { contextTranslation } });
    if (result.ok) setLive((current) => ({ ...current, contextTranslation }));
    else setTranslationFailed(true);
    setTranslationPending(false);
  };
  const hidden = new Set(live.hidden ?? []);
  const suggestedWords = useMemo(() => {
    if (teacher || d.preview) return [];
    const hiddenTasks = new Set(live.hidden);
    const words = new Map<string, LessonWord>();
    for (const task of d.tasks) {
      if (task.type !== "wordset" || task.section === "homework" || task.hidden || hiddenTasks.has(task.id)) continue;
      const parsed = parse("wordset", task.content);
      if (parsed.kind !== "wordset") continue;
      for (const [index, item] of parsed.items.entries()) {
        if (!item.tr && !item.definition) continue;
        const key = JSON.stringify([item.word, item.tr, item.definition??"", item.ex].map((part) => part.replace(/\s+/g, " ").toLowerCase()));
        if (!words.has(key)) words.set(key, { ...item, taskId: task.id, index });
      }
    }
    return [...words.values()];
  }, [teacher, d.preview, d.tasks, live.hidden]);
  // «Выдели слова»: выделения учителя живут в состоянии урока; ученику показываются, только если учитель нажал «Показать ученику»
  // что смотрит учитель в «Выдели слова» на индивидуальном уроке (свои / ученика) — не сбрасывается при смене секции
  const [markView, setMarkView] = useState<Record<string, "mine" | "student">>({});
  const marks: MarkLayer = useMemo(() => ({
    teacher, group: !!d.group, student: d.group ? "" : d.student?.name ?? "",
    mine: Object.fromEntries(Object.entries(live.marks ?? {}).map(([k, v]) => [k, markMap(v)])), shown: live.marksShown ?? [],
    setMine: (taskId, m) => patchLive({ marks: { ...(live.marks ?? {}), [taskId]: m } }),
    toggleShown: (taskId) => { const s = live.marksShown ?? []; patchLive({ marksShown: s.includes(taskId) ? s.filter((x) => x !== taskId) : [...s, taskId] }); },
    view: markView, setView: (taskId, v) => setMarkView((x) => ({ ...x, [taskId]: v })),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [teacher, d.group, d.student?.name, live.marks, live.marksShown, markView]);
  const lessonTasks = d.tasks.filter((x) => x.section === "lesson" && !x.hidden && (teacher || !hidden.has(x.id)));
  const ri = Math.max(0, d.rubrics.findIndex((r) => r.id === visibleRubricId));
  const cur = d.rubrics[ri];
  const locationRubric = tab === "lesson" ? visibleRubricId : null;
  useEffect(() => {
    if (teacher || d.preview || !connected) return;
    let current = true;
    const report = () => {
      positionWrite.current = positionWrite.current.then(() => {
        if (current && document.visibilityState === "visible")
          return liveSend("classPosition", { location: { tab, rubricId: locationRubric }, templateId: d.templateId });
      });
    };
    report();
    document.addEventListener("visibilitychange", report);
    return () => { current = false; document.removeEventListener("visibilitychange", report); };
  }, [connected, d.id, d.preview, d.templateId, liveSend, locationRubric, positionRequest, tab, teacher]);
  const transferHere = async () => {
    setTransferPending(true);
    setTransferError(false);
    const result = await rawSend("classNavigate", { location: { tab, rubricId: locationRubric }, templateId: d.templateId, pinnedAt });
    setTransferError(!result.ok); recordDelivery(result.delivery);
    setTransferPending(false);
  };

  const previousSection = d.rubrics[ri - 1];
  const nextSection = d.rubrics[ri + 1];
  const inRubric = lessonTasks.filter((x) => x.rubricId === cur?.id || (!x.rubricId && ri === 0) || (x.rubricId && !d.rubrics.some((r) => r.id === x.rubricId) && ri === 0));
  // домашка: задания раздела «Домашка» + отправленные с урока; порядок — как переставил учитель (новые — в конце)
  // новые домашки (manual): задания раздела «Домашка» — заготовки, ученик их не видит; у ученика — только заданное учителем,
  // в том порядке, как учитель задавал (первым задал — первым в списке). Старые домашки — как раньше: раздел «Домашка» + отправленные с урока
  const selectedHomework = gTeacher && homeworkLessonId !== d.homeworkLessonId
    ? d.groupReviewAssignments?.[homeworkSid] ?? hw : hw;
  const en = lang === "en";
  const [discussionEditor, setDiscussionEditor] = useState<{lesson:string;target:DiscussionTarget}>();
  const [comparison,setComparison] = useState<{lesson:string;taskId:string;generation?:number} | undefined>(
    () => d.compare ? {lesson:d.id,...d.compare} : undefined);
  const links = d.discussionByLesson?.[homeworkLessonId]?.links;
  useEffect(() => {
    setDiscussionEditor(undefined);
    setComparison(d.compare && d.id === homeworkLessonId ? { lesson:d.id, ...d.compare } : undefined);
  }, [homeworkLessonId,d.id,d.compare?.taskId,d.compare?.generation]);
  const manual = selectedHomework.manual !== false;
  const hwBase = assignedHomeworkTasks(d.tasks, selectedHomework).filter((task) => !task.options?.teacherOnly);
  const assignedHwIds = new Set(hwBase.map((task) => task.id));
  const prepared = teacher ? d.tasks.filter((task) => task.section === "homework" && !task.homeworkOnly) : [];
  const unassignedPrepared = manual ? prepared.filter((task) => !task.hidden && !task.options?.teacherOnly && !assignedHwIds.has(task.id)).length : 0;
  const editGoal = (id: string) => {
    if (!links) return;
    setDiscussionEditor({lesson: homeworkLessonId, target: {type:"goal", taskIds:[id], initial:links.goals[id],
      generations:links.versions, goalVersions:links.goalVersions, name:homeworkMember?.name ?? d.student?.name ?? "",
      choices:hwBase.filter(t=>t.type!=="divider" && Object.hasOwn(links.versions,t.id))
        .map(t=>({id:t.id,title:t.title || t.content.split("\n")[0].slice(0,100) || t.type}))}});
  };
  const recipients: Recipient[] = (d.group?.members ?? [{name:d.student?.name??"",sid:own,instanceId:homeworkLessonId}]).flatMap(m => {
    const snapshot = d.assignmentPriorities?.[m.instanceId];
    return snapshot ? [{ ...m, snapshot, assigned: new Set(assignedHomeworkTasks(d.tasks,d.groupReviewAssignments?.[m.sid] ?? hw).map(t=>t.id)) }] : [];
  });
  const [editingPriority, setEditingPriority] = useState<{
    lesson:string; tab:string; tasks:CTask[]; members:Recipient[]; initial?:string; selected?:string;
  }>();
  useEffect(() => {
    setEditingPriority(undefined);
    setPriorityEditor(undefined);
  },[homeworkLessonId,lessonStamp,tab]);
  const openPriority = (tasks:CTask[], initial?:string, selected?:string) =>
    setEditingPriority({lesson:homeworkLessonId,tab,tasks,members:recipients,initial,selected});
  const versionsOf = (members:Recipient[]) => members.length ?
    Object.fromEntries(members.map(m=>[m.instanceId,m.snapshot.version])) : undefined;
  const priorityChoice = (task: CTask, issued: boolean) => {
    if (!d.priorityEditing || !priorityAllowed(task) || !recipients.some(r=>!r.snapshot.locked.includes(task.id))) return null;
    return <button type="button" className="small" disabled={assignmentPending} onClick={()=>openPriority(issued ? hwBase :
      task.section==="homework" ? prepared : lessonTasks,task.id,issued ? homeworkSid : undefined)}>
      {en?"Priority":"Приоритет"} · {mixedLabel(task.id,recipients,en)}
    </button>;
  };
  const finishRecipients = recipients.filter(m=>!d.cancelledMembers?.includes(m.instanceId));
  const summaries = (withPrepared:boolean, preparedOnly=false, audience=recipients) => audience.map(m=>{
    const row = d.groupReviewAssignments?.[m.sid] ?? hw;
    const items = d.tasks.filter(t=>!t.options?.teacherOnly && ((!preparedOnly && m.assigned.has(t.id)) ||
      (withPrepared && t.section==="homework" && !t.hidden && !t.homeworkOnly && !row.removedTaskIds?.includes(t.id) &&
      m.snapshot.overrides[t.id]!==false && !m.assigned.has(t.id))));
    return <p className="small m-0 mb-2" key={m.instanceId}><strong>{m.name}</strong> · {minimumLabel(items,m.snapshot.values,en)}
      {!preparedOnly && !!row.wordTraining?.length && (en?" · Word practice":" · Тренировка слов")}</p>;
  });
  const preparedCount = recipients.length ? Math.max(0,...finishRecipients.map(m=>{
    const row = d.groupReviewAssignments?.[m.sid] ?? hw;
    return row.manual === false ? 0 : prepared.filter(t=>!t.hidden && !t.options?.teacherOnly &&
      !m.assigned.has(t.id) && m.snapshot.overrides[t.id]!==false && !row.removedTaskIds?.includes(t.id)).length;
  })) : unassignedPrepared;
  const changeHomework = async (task: CTask, on: boolean, recipient?: string, includePersonal=false) => {
    if (assignmentPending) return;
    setAssignmentPending(true);
    setAssignmentFailed(false);
    try {
      const result = await send("hw", { taskId: task.id, on, recipient, includePersonal, versions:versionsOf(recipients) });
      if (result.ok && result.assignment && (!recipient || recipient === openedSid))
        setHw((current) => ({ ...current, ...result.assignment }));
      if (!result.ok) setAssignmentFailed(true);
      refreshAssignment(()=>router.refresh());
    } finally {
      setAssignmentPending(false);
    }
  };
  const removeHw = (task: CTask) => {
    if (confirm(t("cls.hwRemoveQ", { n: task.title || t("cls.thisTask") }))) void changeHomework(task, false, gTeacher ? homeworkSid : undefined);
  };
  const homeworkHouse = (task: CTask) => {
    const members = d.group?.members.map(m=>({
      ...m, personal:d.assignmentPriorities?.[m.instanceId]?.overrides[task.id] !== undefined,
      assigned:isAssignedHomeworkTask(task,d.groupReviewAssignments?.[m.sid] ?? { extraTaskIds: [] }),
    })) ?? [];
    const audience = members.filter(m=>!m.personal);
    const assigned = members.length ? audience.length>0 && audience.every(m=>m.assigned) : assignedHwIds.has(task.id);
    const exceptions = members.filter(m=>m.personal);
    const names = audience.map(m=>m.name).join(", ");
    const label = !gTeacher ? t(assigned ? "cls.fromHw" : "bld.toHw")
      : !audience.length ? en?"Individual assignments only":"Только индивидуальные назначения"
      : (assigned ? en?"Remove":"Убрать" : en?"Assign":"Задать") + " · " + names;
    if (!assigned && (task.hidden || task.options?.teacherOnly)) return null;
    return <><button type="button" className={`iconbtn ${assigned ? "bd-on" : ""}`} aria-pressed={assigned} title={label} aria-label={label}
      disabled={assignmentPending || (!!members.length && !audience.length)} onClick={() => {
        if (!assigned || !gTeacher || confirm(label + (en ? "? Answers will be kept." : "? Ответы сохранятся."))) void changeHomework(task, !assigned);
      }}><Icon name="home" size="sm" /></button>
    {!!members.length && <TaskActionMenu audience>
      <span className="small muted">{label}</span>
      {members.map(member => <button key={member.sid} type="button" disabled={assignmentPending}
        onClick={() => void changeHomework(task, !member.assigned, member.sid)}>
        {member.assigned ? en?"Remove":"Убрать" : en?"Assign":"Задать"} · {member.name}
        {member.personal && (en?" · Individual":" · Индивидуально")}
      </button>)}
      {!!exceptions.length && [true,false].map(on=><button type="button" key={String(on)} disabled={assignmentPending}
        onClick={()=>{ if(confirm((en?"Replace individual assignments for ":"Заменить индивидуальные назначения для ") +
          exceptions.map(m=>m.name).join(", ")+"?")) void changeHomework(task,on,undefined,true); }}>
        {on ? en?"Assign to all, including exceptions":"Задать всем, включая исключения" :
         en?"Remove for all, including exceptions":"Убрать у всех, включая исключения"}
      </button>)}
    </TaskActionMenu>}</>;
  };
  const preparedHouse = (task:CTask) => <div className="flex items-center flex-wrap gap-2 justify-end">
    <span className="small muted">{assignedHwIds.has(task.id) ? en?"Assigned":"Выдано" : en?"Prepared":"Подготовлено"}
      {gTeacher && !!recipients.length && " · " + recipients.filter(r=>r.assigned.has(task.id)).length + "/" + recipients.length}</span>
    {priorityChoice(task,false)}{homeworkHouse(task)}
  </div>;
  const hwOrder = selectedHomework.taskOrder ?? [];
  const hwTasks = [...hwBase].sort((a, b) => { const ia = hwOrder.indexOf(a.id), ib = hwOrder.indexOf(b.id); return (ia < 0 ? 1e6 + hwBase.indexOf(a) : ia) - (ib < 0 ? 1e6 + hwBase.indexOf(b) : ib); });
  const setHwOrder = (ids: string[]) => { setHw((h) => ({ ...h, taskOrder: ids })); void send("hwOrder", { order: ids }); };
  /** переставить задание домашки: на позицию to (или на шаг вверх/вниз) */
  const moveHw = (id: string, to: number) => {
    const ids = hwTasks.map((x) => x.id).filter((x) => x !== id);
    ids.splice(Math.max(0, Math.min(ids.length, to)), 0, id);
    setHwOrder(ids);
  };
  const [dragHw, setDragHw] = useState<string | null>(null);
  const [overHw, setOverHw] = useState<{ id: string; after: boolean } | null>(null);
  const go = (id: string) => { chooseTab("lesson"); setRubric(id); };
  // участники урока для шапки: учитель, затем ученики (в группе — все)
  const people: { id: string; name: string }[] = [
    { id: d.teacher.id, name: d.teacher.name },
    ...(d.group
      ? (teacher ? d.group.members.filter((m) => m.userId).map((m) => ({ id: m.userId!, name: m.name })) : Object.entries(d.chatNames ?? {}).map(([id, name]) => ({ id, name })))
      : d.student?.userId ? [{ id: d.student.userId, name: d.student.name }] : []),
  ];
  const viewers = people.slice(1);
  useEffect(()=>{
    setDelivery(undefined); setClassPresence(undefined); setPlatformOnline([]);
  },[lessonStamp,pinnedAt]);
  useEffect(()=>{
    if (!connected) { setClassPresence(undefined); setPlatformOnline([]); }
  },[connected]);
  const presentViewers = connected ? viewers.filter(({ id }) => online.includes(id)) : [];
  const viewerLocation = (id: string) => {
    const current = classPositions[id];
    return online.includes(id) && current?.lesson === d.id && current.templateId === d.templateId ? current : undefined;
  };
  const viewersHere = presentViewers.length > 0 && presentViewers.every(({ id }) => {
    const current = viewerLocation(id);
    return current?.tab === tab && current.rubricId === locationRubric;
  });
  const timerLeft = live.timer ? Math.max(0, live.timer.left ?? Math.round((live.timer.endsAt - now) / 1000)) : 0;
  const timerPaused = live.timer?.left !== undefined;
  const fmtT = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const [timerTask, setTimerTask] = useState<string | null>(null); // таймер к заданию: панель открыта для него
  const [catalog, setCatalog] = useState<{ index: number; target: AttachmentTarget | null } | null>(null);
  const [attachment, setAttachment] = useState<AttachmentTarget | null>(null);
  const [editing, setEditing] = useState<{
    task: CTask; index: number; homeworkLessonId?: string; attachment?: AttachmentTarget & { answers: ExerciseDraft["answers"] };
  } | null>(null);
  const [exerciseComment, setExerciseComment] = useState<{ lessonId: string; taskId: string; request: number }>();
  const [saving, setSaving] = useState(false);
  const [taskSaveError, setTaskSaveError] = useState<string | null>(null);
  const [dlg, setDlg] = useState<"class" | "hwc" | "fb" | "finish" | "pick" | "cheer" | null>(null);
  // пришли по «Сменить урок» (главная, расписание) — сразу открыть выбор урока
  useEffect(() => { if (teacher && !d.preview && new URLSearchParams(window.location.search).get("pick") === "1") setDlg("pick"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const templateId = !!d.templateId;
  const openTaskCatalog = (index: number) => setCatalog({
    index,
    target: d.templateId ? {
      lessonId: d.templateId, rubricId: cur?.id ?? null,
      position: { index, before: inRubric[index]?.id, after: inRubric[index - 1]?.id },
    } : null,
  });
  const removal = useCardRemoval(d.templateId, lang === "en", teacher && !d.preview && !studentView, () => { void send("reload"); });
  const editTemplateId = editing?.task.homeworkOnly ? editing.task.sourceTemplateId : d.templateId;
  const closeTaskEditor = () => { setEditing(null); setTaskSaveError(null); };
  const saveEditedTask = async (task: TaskData, revision?: RevisionChoice) => {
    if (!editing || saving) return;
    if (!editTemplateId || (editing.task.homeworkOnly && editing.homeworkLessonId !== homeworkLessonId)) {
      setTaskSaveError(t("cls.homeworkEditChanged"));
      return;
    }
    const target = editing.attachment;
    if (target && target.lessonId !== d.templateId) {
      setTaskSaveError(t("cls.attachmentLessonChanged"));
      return;
    }
    const taskId = editing.task.id === "new" ? null : editing.task.id;
    const nextTask = inRubric[editing.index];
    const index = d.tasks.filter((item) => item.section === "lesson" && item.rubricId === editing.task.rubricId)
      .findIndex((item) => item.id === nextTask?.id);
    setTaskSaveError(null);
    setSaving(true);
    try {
      const result = await saveTask(editTemplateId, taskId, {
        revision, homeworkLessonId: editing.homeworkLessonId,
        section: editing.task.section, rubricId: editing.task.rubricId,
        type: task.type, title: task.title, content: task.content, options: task.options,
      }, target?.position ?? (index < 0 ? undefined : index));
      if (!result.ok) {
        setTaskSaveError(result.error);
        return;
      }
    } catch {
      setTaskSaveError(t("cls.taskSaveFailed"));
      return;
    } finally {
      setSaving(false);
    }
    closeTaskEditor();
    if (!revision) await send("reload");
    router.refresh();
  };

  const retryAnswer = async (task: CTask, sid: string, who?: string) => {
    const before = answersRef.current[sid]?.[task.id];
    const isTest = buttonTest(task);
    const testRound = isTest || isFreeSort(task.type) || closedKeys(task) || typedGap(task) || lessonWriting(task) ? testRoundToken(before) : undefined;
    const scope = latestAnswerScope.current(task.id, sid);
    const result = await (teacher ? rawSend : send)("retry", { taskId: task.id, ...(who ? { studentId: who } : {}),
      testRound, taskRevision: builderRevision(task.options), generation: scope?.generation ?? 0 });
    if (lessonStamp !== lessonStampRef.current || !sameAnswerScope(scope, latestAnswerScope.current(task.id, sid))) return result;
    if (result.ok && result.retryResult) {
      if (answersRef.current[sid]?.[task.id] === before) commitRetry(task.id, sid, result.retryResult, Date.now());
    } else if (result.testResult && isTest) setAnsBy(all => {
      const current = all[sid]?.[task.id];
      if (current !== before) return all;
      const recovered = applyTestRecovery(current, testRound, result.testResult);
      return recovered === current ? all : { ...all, [sid]: { ...all[sid], [task.id]: recovered! } };
    });
    return result;
  };

  const publicationKey = (task: CTask, sid: string | null) =>
    JSON.stringify([d.id, sid, task.id, answerScopeFor(task.id, sid ?? own), testRoundToken(ansOf(task))]);

  const taskActions = (task: CTask, inHw: boolean) => {
    if (!teacher) return (
      <span className="bld-acts gap-1.5">
        <button type="button" className="iconbtn" title={t("cls.pointT")} aria-label={t("cls.pointT")} onClick={() => { void send("point", { taskId: task.id, where: inHw ? "homework" : "lesson" }); setFlash(null); requestAnimationFrame(() => setFlash(task.id)); setTimeout(() => setFlash(null), 1800); }}><Icon name="pointer" size="sm" /></button>
        <AskButton task={task} send={send} context={`${d.crumbs ?? ""} · ${cur?.title ?? ""}`} />
        {/* решить задание заново: свои ответы — с чистого листа (прошлые учитель видит в попытках) */}
        {!assignedHwIds.has(task.id) && STUDENT_KEYS(answers[task.id] as Record<string, unknown> | undefined) && !TYPES[task.type].teacherCheck && <button type="button" className="iconbtn" title={t("cls.retry")} aria-label={t("cls.retry")} onClick={async () => { if (!confirm(t("cls.retryQ"))) return;
          await flushAnswers();
          const result = await retryAnswer(task, own);
          if ((buttonTest(task) || closedKeys(task)) && !result.ok && result.error === "reviewed test") alert(en
            ? "This result has a published review. It is protected; ask your teacher for a fresh assignment."
            : "Преподаватель уже проверил эту работу. Результат сохранён; попроси выдать новое задание."); }}><Icon name="undo" size="sm" /></button>}
      </span>
    );
    const sid = sidFor(task);
    const isHidden = hidden.has(task.id);
    const showLabel = t(!inHw && isHidden ? "cls.showHidden" : "cls.show");
    const hasAnswer = gTeacher ? (sid ? !!ansBy[sid]?.[task.id] : Object.values(ansBy).some((a) => a[task.id]) || !!sandbox[task.id]) : !!answers[task.id];
    const reset = async () => {
      const who = gTeacher ? sid : null;
      const name = who ? d.group?.members.find((m) => m.sid === who)?.name : null;
      if (!confirm(gTeacher && !who ? t("cls.resetAllQ") : t("cls.resetQ", { name: name ?? d.student?.name ?? "" }))) return;
      setSandbox((sb) => Object.fromEntries(Object.entries(sb).filter(([k]) => k !== task.id)));
      if (gTeacher && !who) {
        const result = await rawSend("reset", { taskId: task.id });
        if (!result.ok && (buttonTest(task) || closedKeys(task) || typedGap(task) || lessonWriting(task))) alert(en ? "Select an individual learner to start a new attempt and preserve the checked results."
          : "Выберите конкретного ученика, чтобы начать новую попытку с сохранением результатов.");
      } else {
        await flushAnswers();
        const result = await retryAnswer(task, who ?? own, who ?? undefined);
        if (!result.ok && result.error === "reviewed test") alert(en ? "A published review is protected. Assign a new test instead."
          : "Опубликованная проверка защищена. Выдайте новое задание вместо сброса.");
      }
    };
    const hwIndex = inHw ? hwTasks.findIndex((x) => x.id === task.id) : -1;
    return (
      <div className="bld-acts">
        {!task.options?.teacherOnly && !task.archivedMaterial && !task.hidden && wholeDifficulty(task) &&
          difficulties.slot(task, sid, inHw, true)?.(0).control}
        {!task.options?.teacherOnly && <button type="button" className={`iconbtn ${flash === task.id ? "bd-on" : ""}`} title={showLabel} aria-label={showLabel} disabled={!inHw && isHidden} onClick={() => { patchLive({ spotlight: { taskId: task.id, at: Date.now() }, ...(inHw ? { tab: "homework" } : { rubricId: cur?.id ?? null, tab: "lesson" }) }); flashTask(task.id); }}><Icon name="pointer" size="sm" /></button>}
        {!inHw && <>
          {homeworkHouse(task)}
          <button type="button" className={`iconbtn ${isHidden ? "text-violet" : ""}`} title={t(isHidden ? "bld.eyeOff" : "bld.eyeOn")} aria-label={t(isHidden ? "bld.eyeOff" : "bld.eyeOn")} aria-pressed={isHidden} onClick={() => patchLive({ hidden: isHidden ? [...hidden].filter((x) => x !== task.id) : [...hidden, task.id] })}><Icon name={isHidden ? "eyeoff" : "eye"} size="sm" /></button>
        </>}
        <TaskActionMenu>
          {priorityChoice(task,inHw)}
          {inHw ? <>
            {links && task.type !== "divider" && <button type="button" onClick={()=>editGoal(task.id)}>
              <Icon name="book" size="sm"/>{en?"Link to the next lesson":"Связать со следующим уроком"}</button>}
            {!d.preview && (gTeacher ? !!homeworkMember : !!d.student) && task.type !== "divider" && <button type="button"
              onClick={() => setExerciseComment((current) => ({ lessonId: homeworkLessonId, taskId: task.id, request: (current?.request ?? 0) + 1 }))}>
              <Icon name="msg" size="sm" />Комментарий к упражнению
            </button>}
            {!d.preview && !task.archivedMaterial && (completedHomework.has(task.id) || !!locks[publicationKey(task, sid)]?.length) && <button type="button" disabled={assignmentPending} onClick={() => setPriorityEditor({lesson:homeworkLessonId,again:task.id})}><Icon name="undo" size="sm" />{lang === "ru" ? "Задать заново" : "Assign again"}</button>}
            <button type="button" disabled={hwIndex <= 0} onClick={() => moveHw(task.id, hwIndex - 1)}><span aria-hidden="true">↑</span>{t("cls.hwUp")}</button>
            <button type="button" disabled={hwIndex < 0 || hwIndex >= hwTasks.length - 1} onClick={() => moveHw(task.id, hwIndex + 1)}><span aria-hidden="true">↓</span>{t("cls.hwDown")}</button>
            <button type="button" disabled={assignmentPending} onClick={() => removeHw(task)}><Icon name="close" size="sm" />{t("cls.hwRemove")}</button>
          </> : <>
            <button type="button" data-keep-panel aria-pressed={live.timer?.taskId === task.id && timerLeft > 0} onClick={() => { setTimerTask(task.id); setPanel("timer"); }}><Icon name="clock" size="sm" />{t("cls.taskTimer")}</button>
            {!d.preview && <button type="button" aria-pressed={markedWorked(task)} onClick={() => toggleWorked(task)}><Icon name="check" size="sm" />{t(markedWorked(task) ? "cls.workedOff" : "cls.workedOn")}</button>}
          </>}
          {hasAnswer && !inHw && !assignedHwIds.has(task.id) && <button type="button" onClick={reset}><Icon name="undo" size="sm" />{t(gTeacher && !sid ? "cls.resetAll" : "cls.reset")}</button>}
          {!task.archivedMaterial && <button type="button" onClick={() => setEditing({ task, index: -1, homeworkLessonId: task.homeworkOnly ? homeworkLessonId : undefined })}><Icon name="pencil" size="sm" />{t("bld.editTask")}</button>}
          {!inHw && !task.homeworkOnly && !task.archivedMaterial && !d.preview &&
            <button type="button" disabled={saving || removal.busy} onClick={() => void removal.remove(task)}>{t("common.delete")}</button>}
        </TaskActionMenu>
      </div>
    );
  };

  // задание сделано — мягкий зелёный фон: видно, с чем уже поработали. В группе — когда сделали все ученики
  const doneBy = (task: CTask, sid: string) => {
    const a = ansBy[sid]?.[task.id];
    const assignment = reviewAssignmentFor(sid);
    // The same checked assignment may contain skipped rows. Its completion
    // must agree with Homework, without marking the skipped answers correct.
    if (((assignment && isAssignedHomeworkTask(task, assignment)) || checkedHomework(task, a)) && TYPES[task.type].checkable && canRecoverLessonAnswer(task, true))
      return revBy[sid]?.[task.id]?.ok !== false && homeworkTaskDone(task, a) === true;
    const st = progressOf(task, a);
    return !!st && st.length > 0 && summary(st).done;
  };
  const isDone = (task: CTask) => gTeacher
    ? d.group!.members.length > 0 && d.group!.members.every(m => doneBy(task, m.sid))
    : doneBy(task, viewSid);
  const timesOf = (task: CTask) => (gTeacher ? d.byStudent?.[sidFor(task) ?? ""]?.times : d.times)?.[task.id];
  const hwTime = hwTasks.reduce((a, x) => a + (timesOf(x)?.[1] ?? 0), 0);
  // Время рядом с заданием домашки (учителю): сколько внимания ученик уделил заданию вне урока.
  // «Быстро» — задание сделано, но времени заметно меньше, чем обычно у этого ученика на задания этой домашки.
  const hwMed = (() => { const xs = hwTasks.map((x) => timesOf(x)?.[1] ?? 0).filter((x) => x >= 60_000).sort((a, b) => a - b); return xs.length >= 2 ? xs[Math.floor(xs.length / 2)] : 0; })();
  const hwTimeChip = (task: CTask) => {
    if (TYPES[task.type]?.g === "tech" || ["info", "note", "divider", "vocab", "link"].includes(task.type)) return null; // служебные блоки — без времени
    const tm = timesOf(task); const ms = tm?.[1] ?? 0;
    const quick = ms > 0 && hwMed > 0 && isDone(task) && ms < hwMed * 0.3;
    const title = [ms ? t("cls.hwTimeT", { t: fmtMin(ms) }) : t("cls.hwTimeNone"), tm?.[0] && tm[0] >= 30_000 ? t("cls.hwTimeLesson", { t: fmtMin(tm[0]) }) : "", quick ? t("cls.hwQuick") : ""].filter(Boolean).join(" · ");
    return <span key="hwt" className={`hwtime ${ms ? "" : "none"} ${quick ? "quick" : ""}`} title={title} aria-label={title}><Icon name="clock" size="sm" />{ms ? (ms < 60_000 ? "<1 мин" : fmtMin(ms)) : "—"}</span>;
  };
  const STUDENT_KEYS = (a: Record<string, unknown> | undefined) => !!a && Object.keys(a).some((k) => !["gnotes", "corr", "corrSent", "rounds", "hist", "tries", "worked", "testPass", "gapRule"].includes(k));
  // с ошибками: после проверки есть неверные/пустые строки — или по пути были неверные попытки (красные точки), даже если потом исправлено
  const hasErr = (task: CTask, a: Record<string, unknown> | undefined) => { if (!STUDENT_KEYS(a)) return false; if (hadWrongTry(task, a)) return true; if (!isFinal(task, a)) return false; const st = progressOf(task, a); return !!st && st.some((x) => x === "bad" || (x === "todo" && checkedHomework(task, a))); };
  const ansOf = (task: CTask) => ((gTeacher ? ansBy[sidFor(task) ?? ""] : answers)?.[task.id]) as Record<string, unknown> | undefined;
  const batches = homeworkBatchesForTasks(selectedHomework.batches ?? [], hwTasks.map(({ id }) => id));
  const returnedHomework = new Set(hwTasks.filter(({ id }) => d.writingCards?.[homeworkLessonId]?.[id]?.returned ||
    revBy[homeworkSid]?.[id]?.ok === false).map(({ id }) => id));
  const errTasks = new Set(hwTasks.filter((task) => returnedHomework.has(task.id) || hasErr(task, ansOf(task))).map(({ id }) => id));
  const savedTaskIds = new Set([
    ...Object.keys(d.homeworkReviewStatuses?.[homeworkSid] ?? {}),
    ...(d.savedHomeworkTaskIds ?? []),
    ...(savedHomeworkEdits?.lesson === d.id ? [...savedHomeworkEdits.tasks] : []),
  ]);
  const completedHomework = new Set(hwTasks.filter((task) => savedTaskIds.has(task.id) &&
    !returnedHomework.has(task.id) && homeworkTaskDone(task, ansOf(task), confirmedWriting(task.id)) === true).map(({ id }) => id));
  const steps = tab !== "homework" ? [] : hwTasks.map(task => {
    const step = describeHomework(task, ansOf(task), confirmedWriting(task.id), returnedHomework.has(task.id));
    const batch = batches.find(b => b.taskIds.includes(task.id));
    const state = d.discussionByLesson?.[homeworkLessonId]?.priorities?.[task.id];
    return { ...step, priority: state?.priority ?? "essential" as const, version: state?.version ?? 0,
      priorityAt: state?.at, priorityDue: state?.due, editable: state?.editable, title: task.title,
      locked: d.homeworkSupport?.locked.includes(task.id), planVersion: d.homeworkSupport?.versions[task.id],
      batch: batch?.id, issued: batch?.issuedAt ? Date.parse(batch.issuedAt) : undefined,
      help: !!links?.help.includes(task.id) || !!d.discussionByLesson?.[homeworkLessonId]?.bookmarks?.includes(task.id), generation: generationFor(task.id, homeworkSid) };
  });
  const liveHomeworkHistory = (() => {
    const source = d.homeworkHistory ?? [];
    if (teacher || tab !== "homework" || !steps.length) return source;
    const progress = priorityProgress(steps).essential;
    return source.map((entry) => {
      if (entry.id !== homeworkLessonId || entry.sid !== homeworkSid) return entry;
      const remaining = progress.remaining;
      const state = remaining <= 0 ? (entry.state === "review" ? "review" : "checked") : progress.done > 0 ? "partial" : entry.state;
      return { ...entry, done: progress.done, total: progress.total || entry.total, remaining, state };
    });
  })();
  useEffect(() => {
    if (tab === "homework" && !teacher && !d.preview && hwTasks.length) void send("hwOpened");
  }, [tab, teacher, d.preview, d.id, hwTasks.length, send]);
  const currentSteps = useRef<StepInfo[]>(steps);
  useLayoutEffect(() => { currentSteps.current = steps; });
  useEffect(() => {
    if (teacher || d.preview || tab !== "homework" || !d.practiceEnabled) return;
    const url = new URL(location.href);
    const q = url.searchParams;
    if (q.get("practice") !== "help") return;
    const step = currentSteps.current.find(s => "#task-"+s.id === url.hash);
    if (!step || step.help || step.locked || step.phase === "completed" ||
      q.get("generation") !== String(step.generation) || q.get("planVersion") !== String(step.planVersion ?? 0) ||
      q.get("batch") !== step.batch) return;
    setDiscussionEditor({lesson:homeworkLessonId,target:{type:"help",taskId:step.id,count:step.count,
      generation:step.generation,item:step.missing[0]}});
  },[homeworkLessonId,teacher,d.preview,d.practiceEnabled,tab]);
  async function practiceExit() {
    await flushAnswers();
    return !pendingStudentText.current.size && !answerWrites.current.length && !Object.keys(queuedAnswers.current).length &&
      !conflict && saveState !== "error" && !recovery.length && !document.querySelector("[data-local-audio]");
  }
  // Проработанные на уроке — зелёный фон, когда заполнены все пункты, а не первый пропуск.
  // Текст, видео и обсуждение ответов не имеют: их отмечает учитель кнопкой «Проработали».
  const workedA = (a: Record<string, unknown> | undefined) => !!a && a.worked === true;
  const isWorked = (task: CTask) => gTeacher ? Object.values(ansBy).some((a) => workedA(a[task.id] as Record<string, unknown> | undefined)) : workedA(answers[task.id] as Record<string, unknown> | undefined);
  const markedWorked = (task: CTask) => gTeacher ? Object.values(ansBy).some((a) => (a[task.id] as Record<string, unknown> | undefined)?.worked === true) : (answers[task.id] as Record<string, unknown> | undefined)?.worked === true;
  const toggleWorked = (task: CTask) => {
    const v = !markedWorked(task);
    if (gTeacher) for (const m of d.group!.members) setAnswerFor(m.sid, task.id, "worked", v);
    else setAnswer(task.id, "worked", v);
  };
  const pendingHomeworkReview = new Set<string>();
  const autoCheckedHomework = new Set<string>();
  const unfinishedHomework = new Set<string>();
  if (tab === "homework") {
    for (const task of hwTasks) {
      const sid = sidFor(task);
      if (!sid) continue;
      const answer = ansOf(task);
      const done = homeworkTaskDone(task, answer, confirmedWriting(task.id));
      if (done !== null && !completedHomework.has(task.id) && steps.some(s=>s.id===task.id && required(s))) unfinishedHomework.add(task.id);
      if (teacher ? needsReviewFor(task, sid) : done && statusesAll[task.id] === "NEEDS_REVIEW" && arrowHomeworkStatus(task, answer) !== "AUTO_CHECKED") pendingHomeworkReview.add(task.id);
      const status = d.homeworkReviewStatuses?.[sid]?.[task.id];
      if (done === true && completedHomework.has(task.id) && STUDENT_KEYS(answer) && (arrowHomeworkStatus(task, answer) === "AUTO_CHECKED" ||
        countsAsAutoCheckedHomework(task.type, status, !!revBy[sid]?.[task.id], task.options))) {
        autoCheckedHomework.add(task.id);
      }
    }
  }
  function wordSetActions(sid: string | null): React.ContextType<typeof WordSetContext> {
    if (d.preview || !sid || sid === "_") return null;
    const recipient = gTeacher ? d.group!.members.find(member => member.sid === sid)?.name : undefined;
    if (gTeacher && !recipient) return null;
    return {
      lessonId: d.id, recipient, alreadySaved:d.alreadySaved, words: wordsBy[sid] ?? [],
      async save(entry, taskId, index, confirmation) {
        await flushAnswers();
        const queueKey = JSON.stringify([d.id, sid, taskId, wordExampleKey(index)]);
        if (pendingStudentText.current.has(queueKey)) return { ok: false };
        const result = await send("word", {
          op: "add", studentId: sid, word: entry.word, tr: entry.tr, ex: entry.ex, definition:entry.definition, dictionary: true,
          wordSet: { taskId, index }, confirmation,
        });
        if (result.ok && result.saved) {
          setWordsBy(all => {
            const previous = all[sid] ?? [];
            if (previous.some(item => item.id === result.saved.id)) {
              return { ...all, [sid]: previous.map(item => item.id === result.saved.id ? result.saved : item) };
            }
            return { ...all, [sid]: [...previous, result.saved] };
          });
        }
        return result;
      },
    };
  }

  // Keep suggestions local to independent homework. Never change the leading
  // teacher view, a timed activity or the synchronised error review.
  const independent = !teacher && !d.preview && tab === "homework" && !hwErr && !back &&
    !timerLeft && !(d.status === "PLANNED" && online.includes(d.teacher.id)) && d.homeworkSupport
    ? { lesson: homeworkLessonId, planning: d.homeworkSupport.planning, fragments: d.homeworkSupport.fragments }
    : undefined;
  useLayoutEffect(() => {
    const active = shortOpening.current;
    if (!active) return;
    const step = steps.find(s => s.id === active.target.taskId);
    if (!independent?.fragments || !step || !matchesOpening(active, homeworkLessonId, step, Date.now()))
      shortOpening.current = undefined;
  });
  const planExercise = independent?.planning ? (step: StepInfo, series = false) => {
    const task = hwTasks.find(t => t.id === step.id);
    return task && canPlanStep(step, task.options)
      ? <PlanHomework lessonId={homeworkLessonId} step={step} steps={steps} en={lang === "en"} series={series} />
      : null;
  } : undefined;

  const tabWordActions = wordSetActions(viewSid);
  const renderTasks = (list: CTask[], inHw = false, errOnly = false) => (
    <>
      {teacher && !inHw && <Plus onClick={() => openTaskCatalog(0)} />}
      {list.length === 0 && <div className="tk-empty"><Icon name="book" />{inHw ? t("cls.noHw") : t("bld.emptyStudent")}</div>}
      {list.map((task, i) => {
        const actions = taskActions(task, inHw);
        const sid = sidFor(task);
        const savedStatus = (gTeacher ? d.byStudent?.[sid ?? ""]?.statuses : statusesAll)?.[task.id];
        const status = inHw && autoCheckedHomework.has(task.id) && savedStatus !== "REVIEWED" ? "AUTO_CHECKED" : savedStatus;
        const reviewed = !!revBy[sid ?? ""]?.[task.id];
        const step = inHw ? steps.find(s => s.id === task.id) : undefined;
        const needsTeacher = inHw && teacher && pendingHomeworkReview.has(task.id);
        const homeworkStatus = step?.line || step?.phase === "material" || !inHw || !teacher ? null : returnedHomework.has(task.id) ? t("cls.hwHistoryRevision")
          : needsTeacher ? t("hwT.review")
          : unfinishedHomework.has(task.id) ? (status ? t("cls.st.started") : t("cls.hwTimelineNotStarted"))
          : statusLabel(status, reviewed, t);
        const homeworkTime = inHw && teacher ? hwTimeChip(task) : null;
        const [lessonMs, homeworkMs] = teacher ? timesOf(task) ?? [0, 0] : [0, 0];
        const timeParts = [
          homeworkMs >= 30_000 && `${t("cls.timeHw")} ${fmtMin(homeworkMs)}`,
          lessonMs >= 30_000 && `${t("cls.timeLesson")} ${fmtMin(lessonMs)}`,
        ].filter(Boolean);
        const footer = !teacher ? null : inHw ? (homeworkStatus || homeworkTime) && <>
          {homeworkStatus && <span className={`pill ${needsTeacher || (status === "NEEDS_REVIEW" && !reviewed) ? "orange" : "grey"}`}>{homeworkStatus}</span>}
          {homeworkTime}
        </> : timeParts.length > 0
          ? <span className="tasktime small muted"><Icon name="clock" size="sm" />{t("cls.timeTask")}: {timeParts.join(" · ")}</span>
          : null;
        const m = sid ? d.group?.members.find((member) => member.sid === sid) : undefined;
        const answer = ansOf(task);
        const speaking = isRecordingTask(task);
        const speechAnswer = speaking ? speechAnswerIdentity(answer) : null;
        const assignment = speaking && sid ? reviewAssignmentFor(sid) : undefined;
        const canReview = answer?.hwDraft || (inHw && speaking && !speechAnswer?.recording && !speechAnswer?.source) ? false : speaking
          ? !!assignment && isAssignedHomeworkTask(task, assignment) && (task.type === "record" || !!(speechAnswer?.recording || speechAnswer?.source))
          : canReviewHomeworkTask(task.type, task.options);
        const writing = inHw && !d.preview && writtenExercise(task) && writingPrompts(task).length > 0;
        const annotationKey = JSON.stringify([sid, task.id]);
        const lockKey = publicationKey(task, sid);
        const annotateDraft = (writing || (inHw && d.preview)) && !task.archivedMaterial && assignedHwIds.has(task.id) &&
          !returnedHomework.has(task.id) && !confirmedWriting(task.id) && draftWriting(task, answer);
        const managedWriting = !teacher && !d.preview && writtenExercise(task) && d.managedWriting?.includes(task.id);
        const slot = !inHw && task.type === "video" && d.templateId && !d.preview && !task.hidden && !task.options.teacherOnly && !hidden.has(task.id)
          ? videoSlot(d.templateId, pinnedAt, task.id, task.options) : null;
        const writingLessonId = m?.instanceId ?? d.homeworkLessonId ?? d.id;
        const writingCard = !gTeacher || m ? d.writingCards?.[writingLessonId]?.[task.id] : undefined;
        const publication = writingCard?.publication;
        const freshPublication = d.writingSnapshotAt > (writingChangedAt[`${writingLessonId}:${task.id}`] ?? 0);
        const speaking4 = freshPublication ? writingCard?.speaking4 : undefined;
        const speaking4Slots = freshPublication ? writingCard?.speaking4Slots : undefined;
        const publishedLetter = d.ege37Enabled && !teacher && freshPublication &&
          assignedHwIds.has(task.id) && criteriaWriting(task) && Object.entries(writingValues(task, answer)).map(([slot, original]) =>
            original.trim() ? <Ege37Review key={JSON.stringify([writingLessonId, task.id, slot, generationFor(task.id, sid ?? own), d.writingSnapshotAt])}
              teacher={false} endpoint={`/api/homework/${writingLessonId}`} taskId={task.id} slot={slot} original={original} /> : null);
        const publishedWriting = publication && freshPublication ? (
          <div className={styles.homeworkPublication} key={writingLessonId}>
            {Object.entries(publication.values).map(([key, original]) => {
              const field = publication.feedback.fields[key];
              const report = key === "text" ? undefined : publication.reports?.[key];
              const speech = speaking4Slots?.[key];
              return <div key={key}>
                {field && (original || field.text) ? <PublishedWritingFeedback original={original} field={field} highlighted={task.type === "essay" || task.type === "open"} /> :
                  original ? <p className="m-0 whitespace-pre-wrap">{original}</p> : null}
                {report && <Ege38Published report={report} />}
                {speech && <Speaking4Published report={speech} hideText />}
              </div>;
            })}
            {publication.feedback.note && (!inHw || publication.feedback.note !== writingCard?.comment) &&
              <p className="m-0 whitespace-pre-wrap">{publication.feedback.note}</p>}
            {publication.report && <Ege38Published report={publication.report} />}
          </div>
        ) : null;
        const publishedEssay = !annotateDraft && !!publishedWriting && (task.type === "essay" || task.type === "open");
        const writingHref = `/homework/${writingLessonId}?task=${encodeURIComponent(task.id)}#exercise-${task.id}`;
        const discussion = inHw && !d.preview && (!gTeacher || !!sid) ? {
          lessonId: writingLessonId, role: d.role, summaries: d.discussionByLesson?.[writingLessonId]?.summaries ?? {},
          acceptedRows: d.discussionByLesson?.[writingLessonId]?.acceptedRows, approved: d.discussionByLesson?.[writingLessonId]?.approved,
        } : null;
        const meta = d.discussionByLesson?.[writingLessonId];
        const purpose = inHw && meta?.links?.goals[task.id];
        const goal = purpose && <div className="mb-3 rounded-xl p-3 break-words" style={{background:"var(--accent-bg)"}}>
          <b className="block small">{en ? "Next lesson" : "С этого начнём следующий урок"}</b>{purpose}
        </div>;
        const tools = inHw && !d.preview && <>
          {meta?.compareIds?.includes(task.id) && <button type="button" className="btn tinted sm mt-3"
            onClick={()=>setComparison({lesson:writingLessonId, taskId:task.id, generation:step?.generation})}>
            {en ? "Compare versions" : "Сравнить версии"}</button>}
          {meta?.links?.resolved.includes(task.id) && <span className="pill green mt-2">{en?"Discussed":"Разобрали"}</span>}
          <HomeworkTools key={writingLessonId + task.id + generationFor(task.id, sid ?? own)}
          plan={step && remainingStep(step) ? planExercise?.(step) : undefined}
          task={task} teacher={teacher} managed={!!managedWriting} history={meta?.history?.[task.id]} recordings={meta?.previousRecordings?.[task.id]} answer={answer} status={status}
          help={meta?.links?.help.includes(task.id)}
          ask={!teacher && step && meta?.links ? () => setDiscussionEditor({lesson:writingLessonId,
            target:{type:"help",taskId:task.id,generation:step.generation,count:step.count}}) : undefined}
          bookmark={!!meta?.bookmarks?.includes(task.id)} act={async (type, data) => {
            await flushAnswers();
            if ([...pendingStudentText.current.values()].some((edit) => edit.taskId === task.id)) return false;
            if (type === "hwSubmit" && document.getElementById("task-" + task.id)?.querySelector("[data-local-audio]")) return false;
            const result = await send(type, data);
            if (result.ok && type === "hwSubmit") {
              setAnsBy((all) => ({ ...all, [own]: { ...all[own], [task.id]: { ...all[own]?.[task.id], hwDraft: false, ...(task.options.aiTalk ? { talkFinished: true } : {}) } } }));
              router.refresh();
            }
            return !!result.ok;
          }} /></>;
        const lessonDetails = !inHw && teacher && (gTeacher || hidden.has(task.id)) && (
          <div className={styles.lessonTaskDetails}>
            {hidden.has(task.id) && <span className="pill violet">{t("bld.notSeen")}</span>}
            {gTeacher && <StudentChips task={task} members={d.group!.members} ansBy={ansBy} sel={sid} online={online}
              onPick={(x) => setTaskView((v) => ({ ...v, [task.id]: (v[task.id] ?? viewSid) === x ? "" : x }))} />}
          </div>
        );
        const taskCard = <PlanReviewCtx.Provider value={teacher && !d.preview && (!gTeacher || m) && task.type === "speak" && task.options.answer
          ? m?.instanceId ?? (inHw ? writingLessonId : d.id) : null}>
          <PublishedSlots.Provider value={[...(locks[lockKey] ?? []), ...Object.keys(publication?.feedback.fields ?? {})
            .filter(k => publication?.feedback.fields[k]?.text && publication.values[k] === writingValues(task, answer)[k])]}>
          <WritingReviewCtx.Provider value={writing}>
          <LessonImageContext.Provider value={!inHw ? (image, className) => <LessonImage
            key={`${d.id}:${image.src}`} src={image.src} alt={image.caption ?? task.title} className={className}
            layer={d.imageAnnotations?.[task.id]?.find(({ src }) => src === image.src)}
            onEdit={!d.preview && (teacher || !live.lockBoard) ? async (edit) => {
              const result = await rawSend("imageAnnotation", { taskId: task.id, src: image.src, edit });
              return result.ok ? result.layer as ImageLayer : null;
            } : undefined} /> : null}>
          <WordSetContext.Provider value={task.type === "wordset" && !inHw ? wordSetActions(sid) : null}>
          <DifficultyContext.Provider value={!teacher || d.preview || task.hidden || task.archivedMaterial || task.options?.teacherOnly || !hasFeedbackMenu(task.type) ? null : difficulties.slot(task, sid, inHw)}>
          <VideoRoom.Provider value={slot ? {id:d.id, taskId:task.id, slot, connected, signal:videoSignal, teacher} : null}>
          <TaskCard key={`${resetTick[task.id] ?? 0}:${builderRevision(task.options) ?? ""}`} task={task} index={list.filter((x, j) => j <= i && numbered(x)).length - 1}
            body={inHw && writing && !annotateDraft && (publishedWriting || speaking4) ? materialWriting(task) || task.type === "image" ?
              <TaskBody task={{ ...task, options: { ...task.options, answer: false } }} /> : <p className="whitespace-pre-wrap">{task.content}</p> : managedWriting && !inHw ? <>
              <fieldset disabled className="min-w-0 m-0 border-0 p-0"><TaskBody task={task} /></fieldset>
              <Link className="btn plain sm" href={writingHref}>{t("cls.hwOpenReview")}</Link>
            </> : undefined}
            actions={!teacher && inHw ? actions : undefined} toolbar={teacher || !inHw ? actions : undefined}
            compactToolbar afterHeading={lessonDetails} footer={footer} />
          </VideoRoom.Provider>
          </DifficultyContext.Provider>
          </WordSetContext.Provider>
          </LessonImageContext.Provider>
          </WritingReviewCtx.Provider>
          </PublishedSlots.Provider></PlanReviewCtx.Provider>;
        const generation = generationFor(task.id, sid ?? own);
        const card0 = speaking && !teacher ? <RecordingAttemptCtx.Provider key={generation} value={{
          generation, accepted: assignedHwIds.has(task.id) && revBy[own]?.[task.id]?.ok === true,
        }}>{taskCard}</RecordingAttemptCtx.Provider> : inHw && teacher && speaking
          ? <HomeworkSpeakingCtx.Provider value="homework">{taskCard}</HomeworkSpeakingCtx.Provider>
          : taskCard;
        const hints = inHw && !["gap", "drag", "dropdown", "translate", "transform"].includes(task.type)
          ? homeworkHints(task, answer) : [];
        const card = errOnly ? <ErrCard practice={!teacher && checkedHomework(task, answer) ? { [task.id]: answer! } : undefined} key={teacher ? resetTick[task.id] : task.id} attempt={resetTick[task.id] ?? 0}>{card0}</ErrCard> : card0;
        if (managedWriting && inHw) return <HomeworkDiscussionContext.Provider value={discussion} key={task.id}>
          <div id={`task-${task.id}`} className={styles.homeworkPublishedCard}>
            {goal}
            {step && !required(step) && <span className="pill violet mr-1">{priorityLabel(step.priority!,en)}</span>}
            <b>{task.title}</b> · <Link href={writingHref}>{writingCard?.returned ? lang === "ru" ? "На доработке · исправить ответ" : "Revision requested · edit answer" :
              lang === "ru" ? "Открыть ответ и пометки" : "Open answer and feedback"}</Link>
            {!writingCard?.returned && <span className="pill ml-2">{status === "NEEDS_REVIEW" ? lang === "ru" ? "Сдано повторно" : "Resubmitted" :
              status === "AUTO_CHECKED" ? t("cls.st.auto") : lang === "ru" ? "Принято" : "Accepted"}</span>}
            {tools}
          {publishedLetter}
            {publishedWriting}
            {/* Принятая письменная работа остаётся на карточке: ученик видит свои строки и другой верный вариант. */}
            {!publishedWriting && isHomeworkArrow(task.type) ? (
              errOnly
                ? <ErrCard attempt={resetTick[task.id] ?? 0}><fieldset disabled className="min-w-0 m-0 border-0 p-0"><TaskBody task={task} /></fieldset></ErrCard>
                : <fieldset disabled className="min-w-0 m-0 border-0 p-0"><TaskBody task={task} /></fieldset>
            ) : !publishedWriting && writingPrompts(task).some(({ key }) => writingValues(task, answer)[key]?.trim()) ? (
              <div className={styles.homeworkPublication}>
                {writingPrompts(task).map(({ key }) => {
                  const line = writingValues(task, answer)[key];
                  return line.trim() ? <p key={key} className="m-0 whitespace-pre-wrap">{line}</p> : null;
                })}
              </div>
            ) : null}
            {speaking4 && <Speaking4Published report={speaking4} hideText={!!publishedWriting} />}
            {!publishedWriting && speaking4Slots && Object.entries(speaking4Slots).map(([slot, report]) =>
              <Speaking4Published key={slot} report={report} />)}
            {!teacher && writingCard?.accepted && <StudentWritingRewrite lessonId={writingLessonId} taskId={task.id} prompts={writingPrompts(task)} batchId={batches.find(batch => batch.taskIds.includes(task.id))?.id} />}
            {writingPrompts(task).map(({ key }, index) => <HomeworkThread key={key} taskId={task.id} row={key}
              label={t("tk.rowComment", { n: index + 1 })} />)}
            <HomeworkThread taskId={task.id} row={exerciseDiscussion} legacy={writingCard?.comment} label="Комментарий к упражнению" />
          </div>
        </HomeworkDiscussionContext.Provider>;
        const sendFor = (type: string, x: Record<string, unknown> = {}) => rawSend(type, { ...x, studentId: sid });
        const speechPreparation = inHw && teacher && sid && speechAnswer?.recording ? {
          recording: speechAnswer.recording,
          readable: speechAnswer.readable,
          onPrepared: (rec: PreparedSpeech) => setAnsBy((all) => {
            const answers = all[sid];
            const current = answers?.[task.id];
            if (current?.recording !== rec.recording) return all;
            const earlier = current.rec as Partial<PreparedSpeech> | null | undefined;
            const sameRecording = earlier?.recording === rec.recording;
            if (sameRecording && earlier?.transcript && earlier.transcript !== rec.transcript) return all;
            const next = sameRecording && earlier?.transcript === rec.transcript ? { ...earlier, ...rec } : rec;
            return { ...all, [sid]: { ...answers, [task.id]: { ...current, rec: next } } };
          }),
        } : undefined;
        const reviewBox = inHw && !writing && teacher && (!gTeacher || sid) && canReview && <ReviewBox
            key={JSON.stringify([sid, builderRevision(task.options), speechAnswer?.recording ?? speechAnswer?.source, speaking ? revBy[sid ?? own]?.[task.id]?.at : undefined])} lessonId={m?.instanceId ?? d.id} task={task}
            review={(revBy[sid ?? own] ?? {})[task.id]} draft={(gTeacher ? d.byStudent?.[sid ?? ""]?.aiDrafts ?? {} : aiDrafts)[task.id]}
            answered={speaking ? !!speechAnswer?.source : !!answer} speaking={speaking}
            speechSource={speechAnswer?.source ?? null} speechPreparation={speechPreparation} speechTranscript={speechAnswer?.display}
            send={speaking ? (type, data) => (gTeacher ? sendFor : send)(type, { ...data, generation, recording: speechAnswer?.recording ?? null })
              : gTeacher ? sendFor : send} />;
        const taskWithReview = speaking && reviewBox
          ? <TeacherSpeakingReviewCtx.Provider value={reviewBox}>{card}</TeacherSpeakingReviewCtx.Provider>
          : card;
        return (
        <HomeworkDiscussionContext.Provider value={discussion} key={task.id}>
        <div id={`task-${task.id}`}
          data-lesson-context={task.type !== "divider" ? task.id : undefined}
          {...(inHw && teacher ? {
            draggable: dragHw === task.id,
            onDragStart: (e: React.DragEvent) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", task.id); },
            onDragOver: (e: React.DragEvent) => { if (!dragHw || dragHw === task.id) return; e.preventDefault(); const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); const after = e.clientY > r.top + r.height / 2; if (overHw?.id !== task.id || overHw.after !== after) setOverHw({ id: task.id, after }); },
            onDrop: (e: React.DragEvent) => { e.preventDefault(); if (dragHw && overHw) { const ids = hwTasks.map((x) => x.id).filter((x) => x !== dragHw); const at = ids.indexOf(overHw.id) + (overHw.after ? 1 : 0); moveHw(dragHw, at); } setDragHw(null); setOverHw(null); },
            onDragEnd: () => { setDragHw(null); setOverHw(null); },
          } : {})}
          className={`${!inHw ? styles.lessonTask : teacher ? "hwdrag" : ""} ${dragHw === task.id ? "hwdrag-src" : ""} ${overHw?.id === task.id ? (overHw.after ? "hwdrop-after" : "hwdrop-before") : ""} ${(inHw ? completedHomework.has(task.id) : isDone(task)) && !publishedEssay ? "tk-donebg" : !inHw && isWorked(task) ? "tk-workedbg" : ""} ${live.timer?.taskId === task.id && timerLeft > 0 ? "tk-timed" : ""} ${flash === task.id ? "cls-flash" : ""} ${teacher && hidden.has(task.id) ? "tk-teacheronly" : ""} ${gTeacher && sid ? "tk-viewing" : ""}`}>
          {/* ручка: зажать и перетащить задание домашки выше или ниже */}
          {inHw && teacher && <button type="button" className="hwgrip" title={t("cls.hwDrag")} aria-label={t("cls.hwDrag")} onPointerDown={() => setDragHw(task.id)} onPointerUp={() => !overHw && setDragHw(null)}><span aria-hidden="true">⠿</span></button>}
          {live.timer?.taskId === task.id && timerLeft > 0 && <div className={`tk-timer ${timerPaused ? "paused" : ""}`} aria-live="polite"><Icon name="clock" size="sm" />{fmtT(timerLeft)}{timerPaused ? ` · ${t("cls.tPaused")}` : ""}</div>}
          {goal}
          {inHw && step?.phase === "material" && <span className="pill grey mb-2">{lang === "ru" ? "Вложение" : "Attachment"}</span>}
          {inHw && teacher && step && step.phase !== "material" && step.phase !== "blocked" && <span className={`pill ${step.priority === "recommended" ? "violet" : step.priority === "extra" ? "orange" : "green"} mb-2`}>{priorityLabel(step.priority ?? "essential", lang === "en")}</span>}
          {step && !teacher && !required(step) && <span className="pill violet mb-2">{priorityLabel(step.priority!,lang==="en")}</span>}
          {!!step?.skipped && (teacher || saveState!=="saving" && saveState!=="error") && <span className="pill orange mb-2">{skipLabel(step.skipped,lang==="en")}</span>}
          {!!step?.line && <div role="status" className="alert mb-3">{teacher ?
            (lang === "ru" ? "Проверьте задание или замените его. Строка " : "Check or replace this exercise. Line ") + step.line :
            lang === "ru" ? "Преподавателю нужно проверить задание. Можно продолжать дальше." : "Your teacher needs to check this exercise. You can continue."}</div>}
          {!teacher && step?.action === "highlight" && <div className="small mb-2">{lang === "ru" ? "Выдели хотя бы одно слово" : "Highlight at least one word"}</div>}
          {publishedEssay ? null : gTeacher ? (
            <AnswerProvider classroomChecks={!!sid} key={`${sid ?? "me"}-${resetTick[task.id] ?? 0}`} answers={sid ? ansBy[sid] ?? {} : sandbox}
              onSet={(tid, k, v, meta) => { if (!sid) setSandbox((sb) => ({ ...sb, [tid]: { ...(sb[tid] ?? {}), [k]: v } })); else setAnswerFor(sid, tid, k, v, meta); }} role="teacher">
              <MarkCtx.Provider value={{ ...marks, student: m?.name ?? "", members: d.group!.members, sid: sid ?? "", pick: (taskId, x) => setTaskView((v) => ({ ...v, [taskId]: x })) }}>{taskWithReview}</MarkCtx.Provider>
            </AnswerProvider>
          ) : inHw && !teacher && speaking
            ? <StudentSpeechReview review={reviews[task.id]} source={speechAnswer?.source ?? null}>{card}</StudentSpeechReview>
            : taskWithReview}
          {!!hints.length && <div className="mt-2 flex flex-col items-start">
            {hints.map(hint => <Solution key={hint.index} {...hint}
              number={["textorder", "crossword"].includes(task.type) ? undefined : hint.index + 1} />)}
          </div>}
          {tools}
          {publishedLetter}
          {!teacher && step?.phase === "incomplete" && step.action === "fill" && !!step.missing.length &&
            <button type="button" className="btn tinted sm mt-3" onClick={() => focusStep(step)}>
              {lang === "ru" ? "К следующему пропуску" : "Next blank"} · {step.missing[0]}/{step.count}
            </button>}
          {publishedWriting && <div className={`${styles.homeworkPublishedCard}${publishedEssay ? ` ${styles.homeworkPublishedDone}` : ""}`}>
            {publishedEssay && !!actions && <div className={styles.homeworkPublishedBar}>{actions}</div>}
            {publishedEssay && (!!task.title.trim() || !!task.content.trim()) && <div className={styles.homeworkPublishedPrompt}>
              {!!task.title.trim() && <b>{task.title}</b>}
              {!!task.content.trim() && <p className="m-0 whitespace-pre-wrap">{task.content}</p>}
            </div>}
            {inHw && !d.preview && <Link href={writingHref}>Открыть ответ и пометки</Link>}
            {publishedWriting}
            {publishedEssay && footer && <div className={styles.homeworkPublishedFoot}>{footer}</div>}
          </div>}
          {speaking4 && <Speaking4Published report={speaking4} hideText={!!publishedWriting} />}
          {!publishedWriting && speaking4Slots && Object.entries(speaking4Slots).map(([slot, report]) =>
            <Speaking4Published key={slot} report={report} />)}
          {gTeacher && sid && <div className="tk-viewing-note small muted">{t(task.type === "wordset" && !inHw ? "grp.wordRecipient" : inHw ? "grp.viewingHomework" : "grp.viewing", { name: m?.name ?? "" })}</div>}
          {inHw && teacher && !d.preview && (gTeacher ? !!homeworkMember : !!d.student) && unfinishedHomework.has(task.id) &&
            <HomeworkReminder lessonId={homeworkLessonId} taskId={task.id} />}
          {/* ученик решал заново — учителю видно, что было до сброса */}
          {teacher && <Rounds task={task} a={answer} />}
          {sid && sid !== "_" && (!gTeacher || m) && !task.options.teacherOnly &&
            (inHw ? annotateDraft || (lessonWriting(task) && !task.archivedMaterial && !confirmedWriting(task.id) && !!(d.writingHints?.[annotationKey] || writingSignals[annotationKey])) : task.section === "lesson" && !hidden.has(task.id) && lessonWriting(task)) &&
            <LessonWriting key={lockKey} readOnly={inHw && !annotateDraft} onLocked={keys => setLocks(prev => ({ ...prev, [lockKey]: keys }))} homework={inHw} lessonId={inHw ? writingLessonId : d.id} studentId={sid} taskId={task.id} teacher={teacher}
              publication={d.writingHints?.[annotationKey]} signal={writingSignals[annotationKey]} preview={d.preview}
              answerScope={answerScopeFor(task.id, sid)} values={writingValues(task, answer)} />}
          {sid && sid !== "_" && (!gTeacher || m) && lessonWriting(task) && !task.archivedMaterial &&
            !task.options.teacherOnly && (!teacher || (!inHw && !d.preview)) &&
            <AnswerProvider key={"corrections:" + lockKey} role={teacher ? "teacher" : "student"} answers={ansBy[sid] ?? {}}
              onSet={(tid, key, value) => { if (teacher) setAnswerFor(sid, tid, key, value); }}>
              <WritingCorrections tid={task.id} values={writingValues(task, answer)} teacher={teacher} />
            </AnswerProvider>}
          {teacher && criteriaWriting(task) && ((annotateDraft && writingComplete(writingValues(task, answer))) ||
            ((d.linkedCriteria || d.ege37Enabled) && writing && task.type === "image" && assignedHwIds.has(task.id) && (!gTeacher || sid) &&
             !returnedHomework.has(task.id) && !writingComplete(writingValues(task, answer)) &&
             Object.values(writingValues(task, answer)).some(value => value.trim()))) &&
            <Link className="small mt-2 inline-block" prefetch={false}
              href={`/homework/${writingLessonId}?${new URLSearchParams({ edit: task.id, historyFrom: d.homeworkHistoryFrom ?? d.id })}`}>
              Открыть проверку по критериям
            </Link>}
          {writing && !annotateDraft && teacher && !(autoCheckedHomework.has(task.id) && !writingComplete(writingValues(task, answer))) && !returnedHomework.has(task.id) && (!gTeacher || sid) && <ClassWritingActions key={writingLessonId} lessonId={writingLessonId}
            taskId={task.id} values={writingValues(task, answer)} batchId={batches.find(batch => batch.taskIds.includes(task.id))?.id}
            complete={(savedTaskIds.has(task.id) && homeworkTaskDone(task, answer, confirmedWriting(task.id)) === true) || (writing && writingComplete(writingValues(task, answer)))}
            unsubmitted={isHomeworkDraft(answer)} marked={!!writingCard?.marked || !!(revBy[sid ?? own] ?? {})[task.id]?.ok}
            historyFrom={d.homeworkHistoryFrom ?? d.id} beforeReview={flushAnswers} />}
          {inHw && <HomeworkThread taskId={task.id} row={exerciseDiscussion} legacy={writingCard?.comment}
            hideTrigger={teacher} label="Комментарий к упражнению" openRequest={exerciseComment?.lessonId === writingLessonId &&
              exerciseComment.taskId === task.id ? exerciseComment.request : 0} />}
          {!speaking && reviewBox}
          {inHw && !teacher && !speaking && reviews[task.id] && <>
              {!(isHomeworkArrow(task.type) && reviews[task.id].ok && !reviews[task.id].comment?.trim()) &&
                <TeacherReviewComment review={reviews[task.id]} />}
              {reviews[task.id].ai2 ? <div className="mt-2"><StudentCheck check={reviews[task.id].ai2!} /></div> :
                reviews[task.id].ai && <div className="mt-2"><AiCheckView check={reviews[task.id].ai!} /></div>}
            </>}
          {teacher && !inHw && <Plus onClick={() => openTaskCatalog(i + 1)} />}
        </div>
        </HomeworkDiscussionContext.Provider>
        );
      })}
    </>
  );

  const landing = useMemo(()=>({at:navigationTime(d.live)}),[lessonStamp,pinnedAt]);
  const applyInvitation = (i:Invitation) => {
    if (i.templateId!==d.templateId || i.pinnedAt!==pinnedAt || i.at < lastStudentNavigation.current.at) return;
    // A fresh page considers its initial snapshot consumed. Only the
    // student's verified pending invitation may open this exact pointer.
    if (i.at===lastStudentNavigation.current.at && landing.at===i.at) {
      landing.at=0;
      lastStudentNavigation.current.at=i.at-1;
    }
    showStudentNavigation(i.taskId && (i.tab==="lesson" || i.tab==="homework")
      ? {spotlight:{...i,taskId:i.taskId,tab:i.tab},hidden:live.hidden}
      : {classNavigation:i},hw);
  };
  const targetVisible = (i:Invitation) => {
    if (!connected || i.at!==lastStudentNavigation.current.at || i.templateId!==d.templateId || i.pinnedAt!==pinnedAt ||
        i.tab!==tab || (tab==="lesson" && i.rubricId!==locationRubric)) return false;
    if (!i.taskId) return true;
    const rect = document.getElementById("task-"+i.taskId)?.getBoundingClientRect();
    return !!rect && rect.height>0 && rect.bottom>0 && rect.top<window.innerHeight;
  };
  return (
    <AnswerProvider classroomChecks answers={answers} onSet={setAnswer} role={d.role} recordingLessonId={d.role === "student" && !d.preview ? d.id : undefined}>
     <MarkCtx.Provider value={marks}>
      <HomeworkRewardProvider enabled={!teacher && tab === "homework"}>
      {!teacher && !d.preview && <ClassInvite key={lessonStamp} en={en} lesson={d.id} safeExit={practiceExit}
        blocked={!!panel || !!dlg || !!recordingHere || conflict || !!discussionEditor || !!comparison ||
          !["","saved"].includes(shared.state(own))}
        apply={applyInvitation} visible={targetVisible}/>}
      {teacher && delivery && <DeliveryStatus key={delivery.at} receipt={delivery} en={en} offset={serverClock.current ?? 0}/>}
      <div ref={roomRef} className={`cls ${teacher ? "as-teacher" : "as-student"}`}>
        {!d.preview && tab === "homework" && comparison?.lesson === homeworkLessonId && assignedHwIds.has(comparison.taskId) &&
          <HomeworkComparison lessonId={comparison.lesson} taskId={comparison.taskId} generation={comparison.generation ?? generationFor(comparison.taskId, homeworkSid)} en={en}
            onClose={()=>setComparison(undefined)} />}
        {!d.preview && tab === "homework" && discussionEditor?.lesson === homeworkLessonId &&
          <DiscussionEditor lesson={homeworkLessonId} target={discussionEditor.target} en={en}
            flush={async()=>{
              const target = discussionEditor.target;
              await flushAnswers();
              if (lessonStampRef.current !== lessonStamp) return false;
              return target.type === "goal" || ![...pendingStudentText.current.values()].some(draft =>
                draft.stamp === lessonStamp && draft.taskId === target.taskId && draft.generation === target.generation);
            }}
            close={()=>setDiscussionEditor(undefined)} saved={()=>{ setDiscussionEditor(undefined);router.refresh(); }} />}
        {teacher && d.priorityEditing && editingPriority?.lesson===homeworkLessonId && editingPriority.tab===tab &&
          <PriorityEditor {...editingPriority} en={en} close={()=>setEditingPriority(undefined)}
            save={async(taskIds,priority,recipient,includePersonal)=>{
              const result = await rawSend("hwGroupPriority",{ taskIds,priority,recipient,includePersonal,
                versions:versionsOf(editingPriority.members) });
              refreshAssignment(()=>router.refresh());
              return !!result.ok;
            }}/>}
        {teacher && priorityEditor?.lesson===homeworkLessonId && tab==="homework" && <HomeworkPriority
          items={steps} learner={homeworkMember?.name ?? d.student?.name} en={lang==="en"} again={priorityEditor.again}
          close={()=>setPriorityEditor(undefined)}
          save={async (selection,priority)=>{
            const task=hwTasks.find(t=>t.id===selection[0]?.id);
            if(!task)return false;
            const result=await send("hwAgain",{studentId:homeworkSid,taskId:task.id,priority,
              version:selection[0].version,generation:selection[0].generation,value:ansOf(task)});
            router.refresh();
            return !!result.ok;
          }}/>}
        {leaving && <ExitHomework en={lang === "en"} audio={leaving.audio} unsafe={leaving.unsafe && (leaving.audio || !!pendingStudentText.current.size)}
          actions={orderedActions(steps).filter(required)} done={priorityProgress(steps).essential.done}
          plan={planExercise} title={step => {
            const index = hwTasks.findIndex(task => task.id === step.id);
            return hwTasks[index]?.title.trim() || (lang === "en" ? "Exercise " : "Упражнение ") + (index + 1);
          }}
          stay={s => { setLeaving(undefined); if (s) { setHwErr(false); setFilterEpoch(n => n+1); setResume(s); } }}
          retry={() => { setLeaving(undefined); retryStudentText(); }}
          leave={() => { setLeaving(undefined); leaving.proceed(); }} />}
        <WordSavedNotice notice={wordSavedNotice} />
        {teacher && <ChatNotice notice={chatNotice} onOpen={() => { setChatNotice(null); setPanel("chat"); }} />}
        {teacher && pointBy && <div className="cls-toast" role="status"><Icon name="pointer" size="sm" />{t("cls.pointedBy", { name: pointBy.name })}</div>}
        {teacher && studentView && (
          <div className="cls-preview" role="dialog" aria-label={t("cls.asStudent")}>
            <div className="cls-preview-top"><b>{t("cls.asStudent")}</b><span className="small muted grow">{t("cls.asStudentOf", { name: (d.group ? previewMember?.name : d.student?.name) ?? "" })}</span>
              <button type="button" className="btn secondary sm" onClick={() => setStudentView(false)}><Icon name="close" size="sm" />{t("common.close")}</button></div>
            <iframe title={t("cls.asStudent")} src={`/class/${d.group ? previewMember?.instanceId : d.id}?preview=student&tab=${tab}`} />
          </div>
        )}
        <div ref={headerRef} className={styles.header}>
          {d.preview && <div className="cls-previewbar"><Icon name="eye" size="sm" />{t("cls.previewBar")}</div>}
          <header className={`cls-top ${styles.top}`}>
            <Link href={d.homeHref} onNavigate={onCabinetNavigate} className="cls-logo" aria-label="VibeOn"><LogoMark size={36} /><small>Vibe<span>On</span></small></Link>
            <div className={styles.heading}>
              <div className={styles.courseHeading}>
                <div className="cls-crumb">
                  <div className={styles.courseRow}>
                    {d.templateId && <span role="img" aria-label={en ? "Pinned" : "Закреплено"}><Icon name="pin" size="sm" /></span>}
                    {!connected && !d.preview
                      ? <small role="status">{en ? "Reconnecting…" : "Восстанавливаем связь…"}</small>
                      : <small title={d.crumbs ?? undefined}>{d.crumbs ?? d.course?.title ?? t("cls.lesson")}</small>}
                    {!d.preview && <button type="button" className={styles.openCourse} aria-haspopup="dialog"
                      onClick={() => teacher ? setDlg("pick") : setBrowse(true)}>
                      {teacher ? t(templateId ? "cls.lpOther2" : "cls.pick") : en ? "Course lessons" : "Уроки курса"}
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
                    </button>}
                  </div>
                  <b title={d.title ?? undefined}>{d.title ?? t("cls.noTemplate")}</b>
                </div>
                <div className={styles.session}>
                  {personal && <small>{en ? "Current meeting" : "Связь · Текущее занятие"}</small>}
                  <div className={styles.call}>
                    {d.callLink ? (
                      <a href={d.callLink} target="_blank" rel="noreferrer" className="btn cls-call"><Icon name="phone" size="sm" /><span>{t("cls.joinCall")}</span></a>
                    ) : !teacher && <span className="btn cls-call off" title={t("cls.noCallHint")}>{t("cls.noCall")}</span>}
                    {teacher && !d.preview && <CallLinkEdit lessonId={d.id} value={d.callOwn ? d.callLink ?? "" : ""} group={!!d.group} hasLink={!!d.callLink} />}
                  </div>
                  {teacher && !d.preview && d.meeting && meeting && <MeetingControls key={d.id} meeting={meeting}
                    en={en} send={rawSend} changed={setMeeting} />}
                </div>
              </div>
              {teacher && (
                <div className={styles.tools}>
                  <button type="button" className={`btn secondary sm ${styles.tool} ${styles.previewTool}`} title={t("cls.asStudentHint")} aria-haspopup="dialog" onClick={() => setStudentView(true)}>
                    <Icon name="studentPreview" size="sm" />{t("cls.asStudent")}
                  </button>
                  <button type="button" className={`btn sm ${styles.tool} ${showKeys ? "tinted" : "secondary"}`} aria-label={t("cls.keys")} aria-pressed={showKeys} title={showKeys ? t("cls.keysHide") : t("cls.keysShow")} onClick={() => setShowKeys((v) => { try { localStorage.setItem("vibeon.keys", v ? "0" : "1"); } catch { /* приватный режим */ } return !v; })}>
                    <Icon name={showKeys ? "eye" : "eyeoff"} size="sm" />
                  </button>
                  <button type="button" className={`btn sm ${styles.tool} ${translationEnabled ? "tinted" : "secondary"}`} aria-label={t("cls.contextToggle")} aria-pressed={translationEnabled} title={t("cls.contextToggle")} disabled={translationPending} onClick={() => void toggleTranslation()}>
                    <Icon name="translate" size="sm" />
                  </button>
                </div>
              )}
            </div>
            <div className={styles.headerRight}>
              <div className={styles.classPresence}>
                {teacher && (
                  <button type="button" className={`btn secondary sm ${styles.classButton}`} aria-label={t("cls.class")} title={t("cls.class")} aria-haspopup="dialog" onClick={() => setDlg("class")}>
                    <Icon name="group" size="sm" />{t("cls.class")}
                  </button>
                )}
                <div className={styles.presence}>
                  <span className="cls-people" aria-label={t("cls.whoIn")}>
                    {people.map((person) => {
                      const self = person.id === d.me.id;
                      const inClass = connected && online.includes(person.id);
                      const onPlatform = connected && platformOnline.includes(person.id);
                      const status = inClass ? t("cls.isOnline") : !connected && !d.preview ? t("cls.offline")
                        : onPlatform ? t("cls.platformOnline") : teacher ? t("cls.platformOffline") : t("cls.isOffline");
                      const label = `${person.name}${self ? ` (${t("cls.you")})` : ""} — ${status}`;
                      return (
                        <span key={person.id} className={`cls-person ${inClass ? "on" : onPlatform ? "platform" : ""}`} data-platform={onPlatform || undefined} data-in-class={inClass} title={label} role="img" aria-label={label}>
                          {person.name.slice(0, 1).toUpperCase()}
                          {onPlatform && <span className={styles.platformDot} title={t("cls.platformOnline")} aria-hidden="true"/>}
                        </span>
                      );
                    })}
                  </span>
                </div>
              </div>
              <div className={styles.exitLanguage}>
                <Link href={d.homeHref} onNavigate={onCabinetNavigate} className={`btn tinted sm ${styles.exit}`} title={t("cls.exit")} aria-label={t("cls.exit")}><Icon name="logout" size="sm" />{en ? "Exit" : "Выйти"}</Link>
                <LangSwitch lang={lang} label={t("common.language")} />
              </div>
            </div>
          </header>
          {!teacher && !d.preview && d.practiceEnabled && <PracticePrompt key={d.id} lessonId={homeworkLessonId} lang={lang}
            readyId={readyId} steps={steps} signal={practiceSignal} receipt={receipt?.id === d.id ? receipt.token : undefined} waiting={tab==="lesson"}
            safeExit={practiceExit} blocked={!connected || !!panel || !!dlg || !!recordingHere || finished || conflict ||
              !!leaving || !!recovery.length || saveState === "saving" || saveState === "error" || !!discussionEditor ||
              !!(live.timer && (live.timer.left ?? live.timer.endsAt-Date.now()) > 0) || !!d.homeworkSupport?.locked.length} />}
          {translationFailed && dlg !== "class" && <div className={styles.translationError} role="alert">{t("cls.contextToggleError")}</div>}
        </div>

        <div className={`cls-grid ${styles.grid} ${tab === "homework" ? styles.homeworkGrid : tab === "lesson" && cur ? styles.withSectionSwitcher : ""}`}>
          <nav className="cls-rail">
            <button aria-pressed={panel === "chat"} onClick={() => { setPanel(panel === "chat" ? null : "chat"); setChatNotice(null); }}>
              <Icon name="msg" /><span>{d.group ? t("grp.chat") : t("nav.chat")}</span>
              {unread && <span className="chat-unread-dot class-chat-dot" role="img" aria-label={t("msg.unread")} />}
            </button>
            <button aria-pressed={panel === "dict"} onClick={() => setPanel(panel === "dict" ? null : "dict")}><Icon name="book" /><span>{t("cls.dict")}</span></button>
            {teacher && <button aria-pressed={panel === "timer"} onClick={() => setPanel(panel === "timer" ? null : "timer")}><Icon name="clock" /><span>{t("cls.timer")}</span></button>}
            {live.timer && timerLeft > 0 && <div className={`cls-timer ${timerPaused ? "paused" : ""}`}>{fmtT(timerLeft)}</div>}
          </nav>

          {panel && (
            <aside className={`cls-panel ${panel === "chat" ? styles.chatPanel : ""}`}>
              <button className="iconbtn dlgx" onClick={() => setPanel(null)} aria-label="close"><Icon name="close" size="sm" /></button>
              {panel === "chat" && <Chat msgs={msgs} me={d.me.id} send={send} tgLinked={d.tgLinked} names={chatNames} timeZone={d.chatTimeZone} readIds={readIds} showNames={!!d.group && Object.keys(chatNames).length >= 3} onRead={markChatRead} />}
              {panel === "dict" && (
                <ClassDictionary translateV2={d.translateV2}
                  key={d.id}
                  lessonId={d.id}
                  preview={!!d.preview}
                  canSave={gTeacher ? d.group!.members.length > 0 : !!d.student}
                  audience={gTeacher ? d.group!.members.map((m) => ({ id: m.sid, name: m.name })) : undefined}
                  who={gTeacher ? (dictWho !== "all" && d.group!.members.some((m) => m.sid === dictWho) ? dictWho : "all") : "all"}
                  onWho={setDictWho}
                  recipient={gTeacher && dictWho !== "all" ? d.group!.members.find((m) => m.sid === dictWho)?.name : undefined}
                  save={async (word, translation, confirmation) => {
                    const everyone = gTeacher && (dictWho === "all" || !d.group!.members.some((m) => m.sid === dictWho));
                    const result = await send("word", {
                      op: "add", word, tr: translation, dictionary: true,
                      ...(everyone
                        ? { everyone: true, ...(Array.isArray(confirmation) ? { confirmations: confirmation } : {}) }
                        : { ...(gTeacher ? { studentId: dictWho } : {}), ...(!Array.isArray(confirmation) && confirmation ? { confirmation } : {}) }),
                    });
                    if (result?.ok && result.status === "confirm" && Array.isArray(result.pending)) {
                      const pending = result.pending.map((item: { studentId: string; existing: { id: string; word: string; translation: string | null }; value: string }) => ({
                        ...item, name: d.group?.members.find((m) => m.sid === item.studentId)?.name ?? "",
                      }));
                      return pending.length
                        ? { ok: true as const, status: "confirm" as const, value: String(result.value ?? translation), existing: pending[0].existing, pending, savedCount: result.savedCount, everyone: true }
                        : { ok: false as const };
                    }
                    return result;
                  }}
                />
              )}
              {panel === "timer" && <Timer left={live.timer ? timerLeft : 0} paused={timerPaused} task={timerTask ? lessonTasks.concat(hwTasks).find((x) => x.id === timerTask)?.title || t("cls.thisTask") : null}
                onClearTask={() => setTimerTask(null)}
                onSet={(x) => patchLive({ timer: x === null ? null : x.paused ? { endsAt: 0, left: x.sec, ...(timerTask ? { taskId: timerTask } : {}) } : { endsAt: Date.now() + x.sec * 1000, ...(timerTask ? { taskId: timerTask } : {}) } })} />}
            </aside>
          )}

          {browse && !teacher && !d.preview && <CourseDialog pin={d.templateId} current={personal} close={()=>setBrowse(false)}
            choose={id=>{setBrowse(false);if(id!==personal)setSections([]);setPersonal(id===d.templateId?undefined:id);
              if(id===d.templateId)chooseTab("lesson");
              mainRef.current?.scrollTo(0,0)}}/>}
          <nav className={`cls-tabs ${styles.tabs}`} aria-label={t("cls.tabs")}>
            {([["lesson", "book", t("bld.lesson")], ["homework", "inbox", t("nav.homework")], ["words", "cards", teacher ? t("bld.newWords") : t("cls.myWords")], ["board", "pencil", t("cls.board")]] as const).map(([k, ic, label]) => (
              <button key={k} type="button" aria-current={tab === k ? "page" : undefined} onClick={() => {
                setPersonal(undefined);
                if (teacher && k === "homework" && tab !== k) setHwErr(false);
                if (k === tab) return;
                void leaveHomework(() => chooseTab(k));
              }}>
                <Icon name={ic} size="sm" /><span>{label}</span>{k === "homework" && hwTasks.length + hw.wordTraining.length > 0 && <span className="count">{hwTasks.length + hw.wordTraining.length}</span>}
              </button>
            ))}
          </nav>

          <main ref={mainRef} className={`cls-main ${styles.main}`} tabIndex={tab === "homework" ? 0 : undefined}>
            {savedPin && <div className="pill green" role="status">{en?"Pinned":"Закреплён"} · {savedPin}</div>}
            {personal && <Practice id={personal} key={personal} pin={d.title} sections={setSections} exit={()=>{setPersonal(undefined);chooseTab("lesson")}}/>}
            <div style={{display:personal?"none":"contents"}}>
            {!d.preview && (tab === "lesson" || tab === "homework") && (teacher || translationEnabled) && (
              <ClassContextDictionary key={JSON.stringify([d.id, d.materialRevision, tab, viewRef.current])} translateV2={d.translateV2}
                lessonId={d.id}
                canSave={gTeacher ? !!viewMember : !!d.student}
                save={(word, translation, confirmation) => send("word", { op: "add", word, tr: translation, dictionary: true, confirmation })}
              />
            )}
           <KeyCtx.Provider value={teacher && showKeys}>
            {!!Object.keys(staleTaskDrafts).length && <div role="alert" className="alert mb-3">
              <b>{lang === "ru" ? "Задание изменилось. Ответ на старую версию не сохранён." : "The exercise has changed. An answer to the old version was not saved."}</b>
              <p className="small">{lang === "ru" ? "Обновите задание. Если здесь есть несохранённый текст, его можно скопировать вручную." : "Refresh the exercise. You can manually copy any unsaved text here."}</p>
              {Object.entries(staleTaskDrafts).filter(([, text]) => !!text).map(([id, text]) =>
                <textarea key={id} className="textarea w-full" aria-label={lang === "ru" ? "Текст предыдущей версии" : "Text from the previous version"} readOnly value={text} />)}
              <button type="button" className="btn sm tinted mr-2" onClick={() => router.refresh()}>{lang === "ru" ? "Обновить задание" : "Refresh exercise"}</button>
              <button type="button" className="btn sm plain" onClick={() => setStaleTaskDrafts({})}>{lang === "ru" ? "Закрыть" : "Dismiss"}</button>
            </div>}

            {gTeacher && tab === "words" && (
              <div className="cls-who" role="group" aria-label={t("grp.answersOf")}>
                <span className="cls-who-l"><Icon name="group" size="sm" />{d.group!.title}</span>
                <span className="small muted">{t("grp.answersOf")}:</span>
                {d.group!.members.map((m) => {
                  const inClass = connected && !!m.userId && online.includes(m.userId);
                  const onPlatform = connected && !!m.userId && platformOnline.includes(m.userId);
                  const status = !connected ? t("cls.offline") : inClass ? t("cls.isOnline") : onPlatform ? t("cls.platformOnline") : t("cls.platformOffline");
                  return (
                    <button key={m.sid} type="button" aria-pressed={viewSid === m.sid} onClick={() => setViewSid(m.sid)} title={status} aria-label={`${m.name} — ${status}`}>
                      {m.name}{!inClass && onPlatform && <span aria-hidden="true" style={{color:"var(--accent)"}}> ●</span>}{inClass && <span className={styles.inlineFlame} aria-hidden="true"><Icon name="flame" size="sm" /></span>}
                    </button>
                  );
                })}
              </div>
            )}
            {tab === "homework" && !teacher && !d.preview && recovery.map(item => {
              // Check again during render, before the next effect can refresh the storage snapshot.
              const task = d.tasks.find(t => t.id === item.taskId);
              if (!item.storage.startsWith(draftPrefix) || !task || !isAssignedHomeworkTask(task, d.homework) ||
                  d.managedWriting?.includes(item.taskId)) return null;
              const generation = generationFor(item.taskId, own);
              const discard = () => {
                try { sessionStorage.removeItem(item.storage); } catch { return; }
                setRecovery(items => items.filter(x => x !== item));
              };
              const oldRevision = item.taskRevision !== builderRevision(task.options);
              if (item.generation < generation || oldRevision) {
                const text = previousText(item.key, item.value);
                const label = oldRevision ? (lang === "ru" ? "Черновик прежней версии задания" : "Draft from the previous exercise version") :
                  lang === "ru" ? "Черновик предыдущей попытки" : "Draft from a previous attempt";
                return text && <details key={item.storage} className="alert mb-3">
                  <summary className="cursor-pointer break-words">{label} · {task.title}</summary>
                  <p className="small">{lang === "ru" ? "Текст остался в этой вкладке. Его можно скопировать вручную. В новую попытку он не перенесён." :
                    "This text is only in this tab. You can copy it manually. It was not added to your new attempt."}</p>
                  <textarea className="textarea w-full" aria-label={label} readOnly value={text} />
                  <button type="button" className="btn sm plain" onClick={discard}>{lang === "ru" ? "Удалить черновик" : "Delete draft"}</button>
                </details>;
              }
              if (item.generation !== generation || item.rounds !== ((d.answers[item.taskId]?.rounds as unknown[])?.length ?? 0)) return null;
              if (((buttonTest(task) && ["ans", "checked"].includes(item.key)) || closedKeys(task)?.includes(item.key) || (closedKeys(task) && item.key === "checked")) && (d.answers[item.taskId]?.checked === true ||
                typeof item.testRound === "string" && item.testRound !== testRoundToken(d.answers[item.taskId]))) return null;
              return <div key={item.storage} className="alert mb-3">
                {lang === "ru" ? "В этой вкладке остались несохранённые ответы." : "This tab contains unsaved answers."}
                <div className="flex flex-wrap gap-2 items-center">
                  <b>{task.title}</b>
                  <span className="small break-all">{previousText(item.key, item.value) || (typeof item.value === "string" ? item.value : "")}</span>
                  <button className="btn sm tinted" onClick={() => setAnswer(item.taskId, item.key, item.value, { testAnswers: item.testAnswers, closedAnswers: item.closedAnswers, gapField: item.gapField, gapValues: item.gapValues })}>{lang === "ru" ? "Восстановить" : "Restore"}</button>
                  <button className="btn sm plain" onClick={discard}>{lang === "ru" ? "Оставить сохранённое" : "Keep saved answer"}</button>
                </div>
              </div>;
            })}
            {tab === "homework" && !teacher && saveState && <div role="status" className={saveState === "error" ? "alert mb-3 sticky top-0 z-10" : "small muted mb-2"}>
              {conflict && saveState === "error" ? <>
                {lang === "ru" ? "В другой вкладке есть более свежий ответ. Сохрани свою копию перед обновлением." : "A newer answer exists. Copy your changes before reloading."}
                <button className="btn sm tinted" onClick={() => location.reload()}>{lang==="ru"?"Обновить":"Reload"}</button></> : saveState === "error" ? <>{lang === "ru" ? "Ответ ещё не сохранён. Проверьте соединение." : "Answer not saved. Check your connection."}
                <button className="btn sm tinted" onClick={() => { for (const draft of pendingStudentText.current.values()) draft.retryAfter = 0; retryStudentText(); }}>{lang === "ru" ? "Повторить" : "Retry"}</button></>
                : saveState === "saving" ? lang === "ru" ? "Сохраняем…" : "Saving…" : lang === "ru" ? "Сохранено" : "Saved"}
            </div>}
            {tab === "homework" && !teacher && !d.preview && <HomeworkCommentToast lessonId={homeworkLessonId} latest={d.discussionByLesson?.[homeworkLessonId]?.latest} />}
            {teacher && addHwTip && tab === "lesson" && (
              <div className="alert ok mb-4 flex items-start justify-between gap-3">
                <span><b className="block">{t("cls.addHwTitle")}</b>{t("cls.addHwText")}</span>
                <button type="button" className="iconbtn" aria-label={t("fs.hide")} onClick={() => setAddHwTip(false)}><Icon name="close" size="sm" /></button>
              </div>
            )}
            {tab === "lesson" && templateId && d.carriedFrom && <p className="carrynote"><Icon name="undo" size="sm" />{t("cls.carried", { d: d.carriedFrom })}</p>}
            {tab === "lesson" && (
              !templateId ? (
                <div className="tk-empty">
                  <Icon name="book" />{teacher ? t("cls.pickLesson") : t("cls.waitLesson")}
                  {teacher && <button className="btn primary sm mt-2" onClick={() => setDlg("pick")}>{t("cls.pick")}</button>}
                </div>
              ) : (
                <>
                  <div className="mb-4 flex items-start gap-3">
                    <span className="pill grey">{ri + 1}/{Math.max(1, d.rubrics.length)}</span>
                    <h1 className="bld-sec-title">{cur?.title ?? t("bld.lesson")}</h1>
                  </div>
                  {renderTasks(inRubric)}
                  {!!d.archivedHistory?.[viewSid]?.length && <details className="mt-4 mb-4">
                    <summary className="small muted cursor-pointer">{en ? "Removed material · saved answers / previous versions" : "Удалённый материал · сохранённые ответы / прошлые версии"} ({d.archivedHistory[viewSid].length})</summary>
                    {d.archivedHistory[viewSid].map(({ task, answer, review, writing }) => <div key={task.id} className="mt-3">
                      <AnswerProvider answers={{ [task.id]: answer }} onSet={() => {}} role={teacher ? "teacher" : "student"}>
                        <fieldset disabled className="border-0 p-0 min-w-0"><TaskCard task={task} index={-1} /></fieldset>
                      </AnswerProvider>
                      {writing.map((fields, index) => <div key={index} className="mt-3">
                        <strong>{en ? "Published annotations · read only" : "Опубликованные пометки · только чтение"}</strong>
                        {fields.map((field, i) => <PublishedWritingFeedback key={i} original={field.text} field={field} />)}
                      </div>)}
                      {teacher && <Rounds task={{ ...task, section: "lesson", rubricId: null, hidden: false }} a={answer} />}
                      {review && <p className="small whitespace-pre-wrap">{review.ok ? (en ? "Accepted" : "Принято") : (en ? "Needs revision" : "На доработку")}{review.comment ? ` · ${review.comment}` : ""}</p>}
                    </div>)}
                  </details>}
                  <div className={`bld-foot ${styles.sectionFoot}`}>
                    <button type="button" className="btn secondary" disabled={!previousSection} aria-label={t("cls.previousSection")} onClick={() => previousSection && go(previousSection.id)}><Icon name="chevl" size="sm" />{previousSection?.title ?? ""}</button>
                    <span />
                    <button type="button" className="btn secondary" disabled={!nextSection} aria-label={t("cls.nextSection")} onClick={() => nextSection && go(nextSection.id)}>{nextSection?.title ?? ""}<Icon name="right" size="sm" /></button>
                  </div>
                </>
              )
            )}
            {teacher && assignmentFailed && <p role="alert" className="alert bad">{t("cls.hwAssignmentError")}</p>}
            {tab === "homework" && (
              <Homework key={recordingHere?.key ?? homeworkKey} localAudio={!!recordingHere} teacher={teacher} hwTime={hwTime}
                steps={steps} independent={independent} onOpening={setShortOpening} plan={planExercise} saving={saveState === "saving" || saveState === "error"}
                myLessons={()=>void navigateHomework("/student/lessons")}
                priorityControls={isPrep => {
                  const choices = isPrep ? prepared : hwBase;
                  return d.priorityEditing && recipients.length && choices.some(t=>priorityAllowed(t) && recipients.some(m=>!m.snapshot.locked.includes(t.id))) ?
                    <div className="mb-3">
                      <button className="btn sm tinted mb-2" disabled={assignmentPending} onClick={()=>openPriority(choices,undefined,isPrep?undefined:homeworkSid)}>
                        {en?"Exercise priorities":"Приоритет упражнений"}</button>
                    </div> : null;
                }}
                learnerName={gTeacher ? homeworkMember?.name : undefined}
                historyHref={historyHref} unfinished={unfinishedHomework} batches={batches} completed={completedHomework} returned={returnedHomework}
                timeZone={d.chatTimeZone} lessonId={teacher && !d.preview && (gTeacher ? !!homeworkMember : !!d.student) ? homeworkLessonId : undefined}
                history={liveHomeworkHistory} currentLesson={homeworkLessonId} currentStudent={homeworkSid}
                historyFrom={teacher ? historyFrom : undefined} preview={d.preview} navigateHomework={(href) => { void navigateHomework(href); }}
                lessonTitle={d.title ?? ""} teacherChecked={hwTasks.some((task) => statusesAll[task.id] === "REVIEWED" || returnedHomework.has(task.id) || autoCheckedHomework.has(task.id))}
                finishReview={teacher && !d.preview && (!gTeacher || !!homeworkMember)
                  ? (batchId) => {
                    const ids = batches.find((batch) => batch.id === batchId)?.taskIds ?? [];
                    if (ids.some((id) => unfinishedHomework.has(id))) return null;
                    return ids.some(id => completedHomework.has(id))
                      ? <FinishHomeworkReview lessonId={homeworkLessonId} batchId={batchId} flush={flushAnswers} /> : null;
                  } : undefined}
                pendingReview={pendingHomeworkReview} autoChecked={autoCheckedHomework} errOnly={hwErr} setErrOnly={(v) => { setHwErr(v); if (teacher) patchLive({ hwErr: v }); }}
                selfId={d.id} goPrev={(url, together) => { if (teacher && together) void send("goto", { url }); void navigateHomework(url); }} back={back} onBack={() => { const url = `/class/${back}`; if (teacher && d.initialHomeworkErrors) { patchLive({ hwErr: false }); void send("goto", { url }); } void navigateHomework(url); }} tasks={hwTasks} errTasks={errTasks} prevHw={d.prevHw ?? null} prepared={prepared} renderHouse={preparedHouse} removed={teacher && !manual ? (hw.removedTaskIds ?? []).length : 0} onRestore={() => { void send("hwRestore", {}).then(()=>router.refresh()); }} training={selectedHomework.wordTraining} comment={selectedHomework.teacherComment} render={renderTasks}
                cards={[...d.lessonWords.map((w) => ({ word: w.word, tr: w.tr, ex: w.ex, definition:w.definition })), ...words.filter((w) => !d.lessonWords.some((l) => l.word.toLowerCase() === w.word.toLowerCase())).map((w) => ({ word: w.word, tr: w.translation ?? "", ex: w.example ?? "", definition:w.definition??"" }))].filter((w) => w.tr || w.definition || w.ex)} />
            )}
            {tab === "words" && (
              wordPickerOpen && tabWordActions && suggestedWords.length > 0 ? (
                <LessonWordPicker words={suggestedWords} close={() => setWordPickerOpen(false)}
                  save={(word, confirmation) => tabWordActions.save(word, word.taskId, word.index, confirmation)} />
              ) : (
                <>
                  {d.canChooseLessonWords && suggestedWords.length > 0 && (
                    <button type="button" className="btn secondary mb-3" onClick={() => setWordPickerOpen(true)}>{t("cls.chooseLessonWords")}</button>
                  )}
                  <WordSetContext.Provider value={tabWordActions}>
                    <Words key={viewSid} teacher={teacher} lessonWords={d.lessonWords} words={words} training={hw.wordTraining} send={send} setHw={setHw} />
                  </WordSetContext.Provider>
                </>
              )
            )}
            {tab === "board" && (
              <Board pages={board} setPages={setBoard} page={page} setPage={setPage} role={d.role} me={d.me.id} locked={!!live.lockBoard} follow={!!live.follow}
                send={(type, data) => send(type, data)} onLive={(p) => patchLive(p as LiveState)} />
            )}
            {teacher && viewers.length > 0 && (presentViewers.length > 0 || d.status==="PLANNED") && (tab !== "lesson" || templateId) && (
              <div className={styles.transferBar}>
                {transferError && <p className="small text-bad m-0" role="alert">{t("cls.transferFailed")}</p>}
                <button type="button" className={`btn sm ${viewersHere ? "secondary" : "primary"}`}
                  disabled={transferPending}
                  aria-label={t("cls.transfer")}
                  title={t("cls.transfer")}
                  onClick={() => void transferHere()}>
                  <Icon name="users" size="sm" />
                  Here
                </button>
              </div>
            )}
           </KeyCtx.Provider>
            </div>
          </main>

          <aside ref={sidebarRef} className={styles.sidebar}>
            <div className={styles.stickyNotes} data-classroom-sticky-notes>
              {personal && <small>{en?"Class notes · Read only":"Заметки занятия · Только чтение"} · {d.title}</small>}
              <fieldset disabled={!!personal} style={{display:"contents"}}>
              <SharedNotes
                key={noteSid}
                value={shared.value(noteSid)}
                state={shared.state(noteSid)}
                onChange={v => shared.change(noteSid, v)}
                who={gTeacher ? <div className="flex flex-wrap gap-1">
                  {/* «Все» — заметки всех учеников друг под другом; имя — заметка одного ученика, её можно править */}
                  <button type="button" className={`pchip ${noteSid === "*" ? "on" : ""}`} aria-pressed={noteSid === "*"} onClick={() => setNoteSid("*")}>{t("cls.snoteAll")}</button>
                  {d.group!.members.map((m) => <button key={m.sid} type="button" className={`pchip ${noteSid === m.sid ? "on" : ""}`} aria-pressed={noteSid === m.sid} onClick={() => setNoteSid(m.sid)}>{m.name.split(" ")[0]}</button>)}</div> : null}
                all={gTeacher && noteSid === "*" ? d.group!.members.map((m) => ({ sid: m.sid, name: m.name, text: shared.value(m.sid) })) : undefined}
                onPick={(sid) => setNoteSid(sid)}
                flash={noteFlash}
                point={teacher ? {
                  // в группе: выбран ученик — показываем только ему, «Все» — всем; на индивидуальном — ученику
                  label: gTeacher && noteSid !== "*" ? t("cls.snotePointOne", { name: d.group!.members.find((m) => m.sid === noteSid)?.name.split(" ")[0] ?? "" }) : gTeacher ? t("cls.snotePointAll") : t("cls.snotePoint"),
                  go: () => { void rawSend("notepoint", gTeacher && noteSid !== "*" ? { studentId: noteSid } : {}); },
                } : undefined}
                hint={teacher ? (d.group ? t("cls.snoteHintGroup") : t("cls.snoteHintTeacher", { name: d.student?.name ?? "" })) : t("cls.snoteHint")}
              />
              </fieldset>
            </div>
            {teacher && !d.preview && difficulties.list(flag => {
              if (gTeacher) setTaskView(v => ({ ...v, [flag.task]: flag.sid }));
              const hw = d.tasks.find(task => task.id === flag.task)?.section === "homework";
              if (hw && gTeacher) setHomeworkSelection({ lesson: d.id, learner: flag.sid });
              spotlight(flag.task, hw ? "homework" : "lesson");
              requestAnimationFrame(() => requestAnimationFrame(() => {
                const target = document.getElementById("task-" + flag.task)
                  ?.querySelector<HTMLButtonElement>(`[data-difficulty="${flag.index}"]${flag.option === undefined ? "" : `[data-option="${flag.option}"]`}`)
                  ?? document.getElementById("task-" + flag.task)?.querySelector<HTMLButtonElement>("[data-difficulty]");
                target?.scrollIntoView({ block: "center" });
                target?.focus({ preventScroll: true });
              }));
            })}
            {teacher && !d.preview && <LessonDiscussion key={d.id} lesson={d.id} en={en}/>}
            {personal ? <section className={styles.sideCard}>
              <b>{en?"Independent work":"Самостоятельная работа"}</b>
              {sections.map((name,i)=><button key={i} className="btn tinted sm w-full" onClick={()=>document.getElementById("self-section-"+i)?.scrollIntoView()}>{name||t("cls.lesson")}</button>)}
            </section> : tab === "homework" ? <HomeworkTimeline
              history={liveHomeworkHistory} members={d.homeworkHistoryMembers} learner={historyLearner}
              selectLearner={selectHomeworkLearner} currentLesson={homeworkLessonId} currentStudent={homeworkSid}
              historyFrom={teacher ? historyFrom : undefined} preview={d.preview} studentProgress={!teacher} navigate={(href) => { void navigateHomework(href); }} />
            : (cur || (teacher && templateId)) && (
              <section className={`${styles.sideCard} ${styles.sections}`} aria-label={t("bld.sections")}>
                <div className={styles.sectionHeading}>
                  <h2>{t("bld.sections")}</h2>
                  {teacher && templateId && (
                    <button type="button" className="iconbtn" aria-label={t("bld.addRubric")} title={t("bld.addRubric")} aria-expanded={addSec} onClick={() => setAddSec((open) => !open)}>
                      <Icon name="plus" size="sm" />
                    </button>
                  )}
                </div>
                {teacher && templateId && addSec && (
                  <div className="bs-new mb-2">
                    <FittingTextarea className="input w-full" autoFocus value={secName} placeholder={t("bld.secName")} aria-label={t("bld.secName")}
                      onChange={(e) => { setSecName(e.target.value); setSectionError(null); }}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addSection(secName); } if (e.key === "Escape") setAddSec(false); }} />
                    {sectionError && <div className="alert" role="alert">{sectionError}</div>}
                    <div className="flex flex-wrap gap-1.5">{RUBRICS.filter((x) => !d.rubrics.some((r) => r.title.toLowerCase() === x.toLowerCase())).map((x) => <button key={x} type="button" className="pchip" onClick={() => void addSection(x)}>{x}</button>)}</div>
                    <div className="flex gap-2"><button type="button" className="btn primary sm" disabled={!secName.trim()} onClick={() => void addSection(secName)}>{t("bld.secAdd")}</button><button type="button" className="btn plain sm" onClick={() => setAddSec(false)}>{t("common.cancel")}</button></div>
                  </div>
                )}
                {cur && (
                  <nav className={styles.sectionList} aria-label={t("bld.sections")}>
                    {d.rubrics.map((r, i) => {
                      const current = tab === "lesson" && r.id === cur.id;
                      return (
                        <button key={r.id} type="button" className={`bld-sec ${current ? "on" : ""}`} aria-current={current ? "location" : undefined} onClick={() => go(r.id)}>
                          <span className="grow">{r.title}</span>{teacher && viewers.some(({ id }) => { const position = viewerLocation(id); return position?.tab === "lesson" && position.rubricId === r.id; }) && <i className="dot" style={{ background: "var(--accent)" }} title={t("cls.studentHere")} />}
                          <small>{lessonTasks.filter((x) => x.rubricId === r.id || (!x.rubricId && i === 0)).length}</small>
                        </button>
                      );
                    })}
                  </nav>
                )}
              </section>
            )}
            {teacher && (
              <section className={`${styles.sideCard} ${styles.sideActions}`} aria-label={t("cls.actions")}>
                <NoteBox title={t("cls.teacherNote")} value={shared.value(TEACHER_NOTE)} state={shared.state(TEACHER_NOTE)}
                  onChange={v => shared.change(TEACHER_NOTE, v)} onSave={shared.commit} />
                <button type="button" className="btn secondary w-full" onClick={() => setDlg("hwc")}><Icon name="inbox" size="sm" />{t("cls.hwComment")}{hw.teacherComment ? " (1)" : ""}</button>
                <button type="button" className="btn secondary w-full" onClick={() => setDlg("fb")}><Icon name="msg" size="sm" />{t("cls.feedback")}</button>
                <button type="button" className="btn secondary w-full cls-cheer" onClick={() => setDlg("cheer")}><span aria-hidden="true">💛</span>{t("chr.btn")}</button>
                <button type="button" className="btn primary w-full" onClick={() => setDlg("finish")}><Icon name="check" size="sm" />{t("cls.finish")}</button>
              </section>
            )}
            {!teacher && !personal && shared.value(TEACHER_NOTE) && <div className="alert" style={{ background: "var(--warn-bg)", color: "var(--warn-text)" }}><b className="block small">{t("cls.fromTeacher")}</b>{shared.value(TEACHER_NOTE)}</div>}
            {!teacher && !personal && tab !== "homework" && hw.teacherComment && <div className="alert mt-3" style={{ background: "var(--accent-bg)", color: "var(--accent-text)" }}><b className="block small">{t("cls.hwComment")}</b>{hw.teacherComment}</div>}
          </aside>
          {!personal && tab === "lesson" && cur && (
            <nav className={styles.sectionSwitcher} aria-label={t("bld.sections")}>
              <button type="button" className="btn secondary" disabled={!previousSection} aria-label={t("cls.previousSection")} onClick={() => previousSection && go(previousSection.id)}>
                <Icon name="chevl" size="sm" />
              </button>
              <SectionPicker className={styles.sectionSelect} sections={d.rubrics} active={cur.id} onPick={go} />
              <button type="button" className="btn secondary" disabled={!nextSection} aria-label={t("cls.nextSection")} onClick={() => nextSection && go(nextSection.id)}>
                <Icon name="right" size="sm" />
              </button>
            </nav>
          )}
        </div>

        {catalog && <Catalog fav={[]} onClose={() => setCatalog(null)}
          onImport={catalog.target ? () => { setAttachment(catalog.target); setCatalog(null); } : undefined}
          onPick={(ty: TaskType) => {
            setCatalog(null);
            setEditing({ index: catalog.index, task: { id: "new", ...emptyTaskFields(ty), section: "lesson", rubricId: cur?.id ?? null, hidden: false } });
          }}
        />}
        {attachment && <ExerciseAttachment lessonId={attachment.lessonId} onClose={() => setAttachment(null)} onPick={(draft) => {
          setEditing({
            index: attachment.position.index, attachment: { ...attachment, answers: draft.answers },
            task: {
              id: "new", type: draft.type, title: draft.title, content: draft.content, options: draft.options ?? {},
              section: "lesson", rubricId: attachment.rubricId, hidden: false,
            },
          });
          setAttachment(null);
        }} />}
        {removal.notice}
        {editing && <TaskEditor lessonId={editing.attachment?.lessonId ?? editTemplateId ?? ""} initial={editing.task}
          earlierHomework={editing.task.homeworkOnly}
          attachmentAnswers={editing.attachment?.answers} pending={saving} error={taskSaveError}
          onClose={closeTaskEditor} onSave={saveEditedTask}
        />}
        <ClassDialogs which={dlg === "cheer" ? null : dlg} close={() => setDlg(null)} d={d} hwComment={hw.teacherComment} hwInfo={{ given: hwTasks.length, prepared: preparedCount,
          summary:include=>summaries(include,false,finishRecipients), versions:versionsOf(finishRecipients), preparedIds:prepared.filter(t=>!t.hidden && !t.options?.teacherOnly).map(t=>t.id) }} send={send} beforePick={flushAnswers} onFinished={() => { void returnToCabinet().catch(() => {}); }} onCheer={() => setDlg("cheer")}
          contextTranslation={{ enabled: translationEnabled, pending: translationPending, failed: translationFailed, toggle: toggleTranslation }} />
        {dlg === "cheer" && (
          <LessonCheer catalog={d.cheers ?? []} onClose={() => setDlg(null)} onGiven={(awardId) => rawSend("cheer", { awardId })}
            to={d.group ? d.group.members.map((m) => ({ sid: m.sid, name: m.name, gender: m.gender ?? null, inClass: !!m.userId && online.includes(m.userId) }))
              : d.student ? [{ sid: d.student.id, name: [d.student.name, d.student.lastName].filter(Boolean).join(" "), gender: d.student.gender ?? null, inClass: !!d.student.userId && online.includes(d.student.userId) }] : []} />
        )}
        {cheers.length > 0 && <CelebrateAwards key={cheers.map((c) => c.id).join()} items={cheers} inClass />}
        {finished && (
          <Dialog open onClose={() => setFinished(false)} title={t("cls.over")}>
            <p className="muted mt-0">{hwTasks.length + hw.wordTraining.length > 0 ? t("cls.overHw") : t("cls.overNoHw")}</p>
            {d.completionNext && (
              <div className="mb-4">
                <LessonCountdown startsAt={d.completionNext.startsAt} initialNow={d.completionNext.initialNow} variant="student" />
                <time className="small muted" dateTime={new Date(d.completionNext.startsAt).toISOString()}>{d.completionNext.when}</time>
              </div>
            )}
            <div className="actions">
              {suggestedWords.length > 0 && <button type="button" className="btn secondary" onClick={() => {
                setFinished(false);
                chooseTab("words");
                setWordPickerOpen(true);
              }}>{t("cls.chooseLessonWords")}</button>}
              <button className="btn secondary" onClick={() => { setFinished(false); chooseTab("homework"); }}>{t("nav.homework")}</button>
              <Link className="btn primary" href={d.homeHref} prefetch={false}>{t("cls.toCabinet")}</Link>
            </div>
          </Dialog>
        )}
      </div>
      </HomeworkRewardProvider>
     </MarkCtx.Provider>
    </AnswerProvider>
  );
}

function statusLabel(s: string | undefined, reviewed: boolean, t: ReturnType<typeof useT>["t"]) {
  if (reviewed || s === "REVIEWED") return t("cls.st.reviewed");
  if (s === "NEEDS_REVIEW") return t("cls.st.needs");
  if (s === "AUTO_CHECKED") return t("cls.st.auto");
  if (s === "SUBMITTED") return t("cls.st.started");
  return null;
}

function TaskActionMenu({ children, audience }: { children: React.ReactNode; audience?: boolean }) {
  const { t, lang } = useT();
  const label = audience ? lang === "ru" ? "Кому задать" : "Choose recipients" : t("cls.moreTaskActions");
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const fit = () => {
      if (!trigger.current || !panel.current) return;
      const rect = trigger.current.getBoundingClientRect();
      const main = trigger.current.closest("main.cls-main");
      const bounds = main && getComputedStyle(main).overflowY === "auto" ? main.getBoundingClientRect() : undefined;
      const below = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight) - rect.bottom - 12;
      const above = rect.top - Math.max(0, bounds?.top ?? 0) - 12;
      const openAbove = below < panel.current.scrollHeight && above > below;
      panel.current.dataset.above = String(openAbove);
      panel.current.style.maxBlockSize = `${Math.max(0, openAbove ? above : below)}px`;
    };
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    fit();
    window.addEventListener("resize", fit);
    window.addEventListener("scroll", fit, true);
    document.addEventListener("pointerdown", closeOutside);
    return () => {
      window.removeEventListener("resize", fit);
      window.removeEventListener("scroll", fit, true);
      document.removeEventListener("pointerdown", closeOutside);
    };
  }, [open]);

  const closeWithFocus = () => { trigger.current?.focus(); setOpen(false); };
  return (
    <div ref={root} className={styles.taskActionMenu}
      onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={(event) => { if (open && event.key === "Escape") { event.stopPropagation(); closeWithFocus(); } }}>
      <button ref={trigger} type="button" className="iconbtn" data-keep-panel
        aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen((shown) => !shown)}>
        <span aria-hidden="true">{audience ? "▾" : "⋯"}</span>
      </button>
      {open && <div ref={panel} className={styles.taskActionList} role="group" aria-label={label}
        onClick={(event) => { if ((event.target as Element).closest("button")) closeWithFocus(); }}>
        {children}
      </div>}
    </div>
  );
}

function Plus({ onClick }: { onClick: () => void }) {
  return <div className="bplus"><button type="button" onClick={onClick} aria-label="+">+</button></div>;
}

function AskButton({ task, send, context }: { task: TaskData; send: (type: string, d: Record<string, unknown>) => Promise<{ ok: boolean }>; context: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [ai, setAi] = useState<{ id: string; answer: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(false);
  const sendLock = useRef(false);
  const request = useRef<{ text: string; id: string } | null>(null);
  const long = text.trim().length > 2000;
  const reset = () => { setAi(null); setSent(false); setErr(null); setSendError(false); setText(""); request.current = null; };
  const ask = async () => {
    setBusy(true); setErr(null);
    const r = await askAi(text, `${context} · ${task.title}`, task.id).catch(() => ({ ok: false as const, error: t("ai.err.fail") }));
    setBusy(false);
    if (r.ok) setAi({ id: r.id, answer: r.answer }); else setErr(r.error);
  };
  const toTeacher = async () => {
    if (!text.trim() || long || sendLock.current) return;
    if (request.current?.text !== text) request.current = { text, id: crypto.randomUUID() };
    sendLock.current = true;
    setSending(true);
    setSendError(false);
    try {
      const result = await send("question", { taskId: task.id, text, context: `${context} · ${task.title}`, qid: ai?.id, requestId: request.current.id });
      if (result.ok) setSent(true);
      else setSendError(true);
    } catch {
      setSendError(true);
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  };
  return (
    <>
      <button className={`btn secondary sm ${styles.taskAsk}`} aria-label={t("cls.unclear")} title={t("cls.unclear")} onClick={() => { setOpen(true); reset(); }}>
        <Icon name="qmark" size="sm" /><span className={styles.taskAskLabel}>{t("cls.unclear")}</span>
      </button>
      <Dialog open={open} onClose={() => { if (!sending) setOpen(false); }} title={t("cls.unclear")}>
        {sendError && <p className="alert" role="alert">{t("msg.err")}</p>}
        {sent ? <p className="alert ok">{t("cls.askSent")}</p> : ai ? (
          <>
            <div className="aianswer"><span className="tk-aiico"><Icon name="spark" size="sm" /></span><div><b className="small">{t("ai.says")}</b><p className="m-0 mt-1">{ai.answer}</p></div></div>
            <div className="actions">
              <button className="btn secondary" disabled={sending} onClick={toTeacher}>{t("cls.askTeacher")}</button>
              <button className="btn primary" disabled={sending} onClick={() => setOpen(false)}>{t("ai.clear")}</button>
            </div>
          </>
        ) : (
          <>
            <div className="field"><label htmlFor={`q-${task.id}`}>{t("cls.describe")}</label><textarea id={`q-${task.id}`} className="textarea" value={text} readOnly={sending || busy} onChange={(e) => setText(e.target.value)} autoFocus /></div>
            <p className="hint">{t("cls.aiFirst")}</p>
            {err && <div className="alert">{err}</div>}
            {long && <p className="alert" role="alert">{t("msg.limit", { n: 2000 })}</p>}
            <div className="actions">
              {err && <button className="btn secondary" disabled={!text.trim() || long || sending || busy} onClick={toTeacher}>{t("cls.askTeacher")}</button>}
              <button className="btn primary" disabled={!text.trim() || long || busy || sending} onClick={ask}><Icon name="spark" size="sm" />{busy ? t("ai.thinking") : t("ai.ask")}</button>
            </div>
          </>
        )}
      </Dialog>
    </>
  );
}

function speechAnswerIdentity(answer: Record<string, unknown> | undefined) {
  const recording = typeof answer?.recording === "string" && answer.recording.trim() ? answer.recording : null;
  const rec = answer?.rec as { recording?: unknown; transcript?: unknown; readable?: unknown; speech?: { text?: unknown } } | null | undefined;
  const transcript = typeof rec?.transcript === "string" && rec.transcript.trim() ? rec.transcript : null;
  const validRecording = answer?.recording == null || !!recording;
  const source = transcript && validRecording && recording === (rec?.recording ?? null) ? JSON.stringify([recording, transcript]) : null;
  const formatted = rec?.readable ?? rec?.speech?.text;
  const readable = !!source && !!transcript && typeof formatted === "string" && readableSpeechText(transcript, formatted) === formatted;
  const display = source && transcript ? { text: readableSpeechText(transcript, formatted), raw: transcript } : undefined;
  return { recording, source, readable, display };
}

function useSpeechPublication(review: Review | undefined, source: string | null) {
  const fingerprint = review?.speechSource;
  const [verified, setVerified] = useState<{ source: string; fingerprint: string | null } | null>(null);
  useEffect(() => {
    if (!source || !fingerprint) return;
    let active = true;
    const save = (hash: string | null) => { if (active) setVerified({ source, fingerprint: hash }); };
    if (!globalThis.crypto?.subtle) save(null);
    else void crypto.subtle.digest("SHA-256", new TextEncoder().encode(source)).then((hash) => {
      save(Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(""));
    }, () => save(null));
    return () => { active = false; };
  }, [source, fingerprint]);
  if (!review?.ai && !review?.ai2) return "current";
  if (!fingerprint) return "legacy";
  if (!source) return "previous";
  if (verified?.source !== source) return "pending";
  if (verified.fingerprint === null) return "unverified";
  return fingerprint === verified.fingerprint ? "current" : "previous";
}

function TeacherReviewComment({ review }: { review: Review }) {
  const { t } = useT();
  return <div className={`alert mt-2 ${review.ok ? "ok" : ""}`}>{review.ok ? "✓ " : ""}{t("cls.teacherSays")}: {review.comment || (review.ok ? t("cls.reviewedOk") : "—")}</div>;
}

function StudentSpeechReview({ review, source, children }: { review?: Review; source: string | null; children: React.ReactNode }) {
  const state = useSpeechPublication(review, source);
  return <>
    <HomeworkSpeakingCtx.Provider value={state === "current" && !!review?.ai2?.source?.trim() ? "published" : "homework"}>
      {children}
    </HomeworkSpeakingCtx.Provider>
    {review && <PublishedSpeechReview review={review} state={state} />}
  </>;
}

function PublishedSpeechReview({ review, state }: { review: Review; state: ReturnType<typeof useSpeechPublication> }) {
  const { t } = useT();
  if (state === "pending") return null;
  const content = <>
    {review.comment?.trim() && review.comment.trim() !== review.ai2?.summary.comment_to_student?.trim() &&
      <TeacherReviewComment review={review} />}
    {review.ai2 && <div className="mt-2"><StudentCheck check={review.ai2} speaking /></div>}
    {!review.ai2 && review.ai?.summary?.trim() && <p className="mt-2 mb-0">{review.ai.summary}</p>}
  </>;
  if (state === "current") return content;
  return <details className="mt-2">
    <summary className="small">{t(state === "previous" ? "air.speechPrevious" : state === "legacy" ? "air.speechLegacy" : "air.speechUnverified")}</summary>
    {content}
  </details>;
}

function ReviewBox({ lessonId, task, review, draft, answered, speaking, speechSource, speechPreparation, speechTranscript, send }: {
  lessonId: string; task: TaskData; review?: Review; draft?: AiCheck; answered: boolean; speaking: boolean;
  speechSource: string | null; speechPreparation?: SpeechPreparation; speechTranscript?: { text: string; raw: string };
  send: (type: string, d: Record<string, unknown>) => Promise<unknown>;
}) {
  const { t } = useT();
  const speechPublication = useSpeechPublication(speaking ? review : undefined, speechSource);
  const [commentEdit, setCommentEdit] = useState<string | null>(null);
  const c = commentEdit ?? (speechPublication === "current" ? review?.comment ?? "" : "");
  // эссе, открытый ответ, запись — новая проверка ИИ (2 шага, правки по тексту, сравнение моделей); остальное — как раньше
  const v2 = materialWriting(task) || task.type === "essay" || task.type === "open" || speaking || (task.type === "image" && task.options.answer === true);
  const [selection, setSelection] = useState<{ source: string | null; pick: AiPick } | null>(null);
  const setPick = useCallback((pick: AiPick) => setSelection({ source: speechSource, pick }), [speechSource]);
  const pick = selection?.source === speechSource ? selection.pick : null;
  const waitingForSpeech = speaking && (selection?.source !== speechSource || !!pick?.pending);
  const [ai, setAi] = useState<AiCheck | null>(review?.ai ?? draft ?? null);
  const [useAi, setUseAi] = useState(!!review?.ai || !!draft);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = useCallback(async () => {
    setBusy(true); setErr(null);
    const r = await checkAnswer(lessonId, task.id).catch(() => ({ ok: false as const, error: t("ai.err.fail") }));
    setBusy(false);
    if (r.ok) { setAi(r.check); setUseAi(true); } else setErr(r.error);
  }, [lessonId, task.id, t]);
  // «Предпроверка ИИ» в опциях задания: черновик готовится сам, как только есть ответ
  const auto = useRef(false);
  useEffect(() => { if (!v2 && task.options.aipre && answered && !ai && !review && !auto.current) { auto.current = true; void run(); } }, [v2, task.options.aipre, answered, ai, review, run]);
  const payload = () => (v2 ? (pick?.id ? { aiReviewId: pick.id, ai2: pick.final } : {}) : useAi && ai ? { ai } : {});
  const publish = async (ok: boolean) => {
    if (waitingForSpeech) return;
    const data = { taskId: task.id, taskRevision: builderRevision(task.options), ok, comment: c, ...payload() };
    if (!speaking) {
      void send("review", data).then((result) => {
        if ((result as { ok?: boolean; error?: string } | undefined)?.error === "stale task")
          setErr(t("cls.homeworkEditChanged"));
      });
      return;
    }
    setPublishing(true); setErr(null);
    try {
      const result = await send("review", data) as { ok?: boolean; error?: string } | undefined;
      if (!result?.ok) setErr(t(result?.error === "stale recording" ? "air.speechRecordingChanged"
        : result?.error === "stale review" ? "air.speechReviewChanged" : result?.error === "stale task" ? "cls.homeworkEditChanged" : "air.speechPublishFailed"));
    } catch { setErr(t("air.speechPublishFailed")); }
    finally { setPublishing(false); }
  };
  return (
    <div className="flex flex-col gap-2">
      {v2 && <AiReviewPanel key={speechSource} lessonId={lessonId} taskId={task.id} answered={answered}
        speaking={speaking} speechPreparation={speechPreparation} speechTranscript={speechTranscript} onPick={setPick} />}
      {speaking && review && speechPublication !== "current" && <PublishedSpeechReview review={review} state={speechPublication} />}
      {!v2 && ai && useAi && <AiCheckView check={ai} edit onChange={setAi} />}
      {err && <div className="alert" role="alert">{err}</div>}
      <div className="cls-review">
        <input className="input" value={c} onChange={(e) => setCommentEdit(e.target.value)} placeholder={t("cls.reviewPh")} aria-label={t("cls.reviewPh")} />
        {!v2 && <button className="btn tinted sm" disabled={busy} onClick={run}><Icon name="spark" size="sm" />{busy ? t("ai.checking") : ai ? t("ai.recheck") : t("ai.check")}</button>}
        {!v2 && ai && <button className="btn plain sm" onClick={() => setUseAi(!useAi)}>{useAi ? t("ai.hide") : t("ai.showDraft")}</button>}
        <button className="btn secondary sm" disabled={publishing || waitingForSpeech} onClick={() => publish(false)}>{t(speaking ? "air.speechSendRevision" : "cls.needsWork")}</button>
        <button className="btn primary sm" disabled={publishing || waitingForSpeech} onClick={() => publish(true)}>✓ {t("cls.okShow")}</button>
        {review && speechPublication === "current" && <span className="small text-ok">✓ {t("cls.st.reviewed")}</span>}
      </div>
    </div>
  );
}

function Homework({ localAudio, myLessons, priorityControls, steps, saving, independent, onOpening, plan, teacher, tasks, pendingReview, autoChecked, unfinished, training, comment, render, cards, removed = 0, onRestore, prepared, renderHouse, errTasks, hwTime = 0, errOnly, setErrOnly, back, onBack, historyHref, finishReview, batches, completed, returned, timeZone, learnerName, history = [], currentLesson, currentStudent, historyFrom, preview, navigateHomework, lessonTitle = "", teacherChecked = false, lessonId }: {
  localAudio: boolean; myLessons:()=>void; priorityControls:(prepared:boolean)=>React.ReactNode; steps: StepInfo[]; saving: boolean;
  independent?: { lesson: string; planning: boolean; fragments: boolean };
  onOpening: (opening?: ShortOpening) => void;
  plan?: (step: StepInfo, series: boolean) => React.ReactNode;
  hwTime?: number; errOnly: boolean; setErrOnly: (v: boolean) => void; goPrev: (url: string, together: boolean) => void; back: string | null; selfId: string; onBack: () => void;
  removed?: number; onRestore?: () => void; prepared: CTask[]; renderHouse: (task: CTask) => React.ReactNode;
  historyHref?: string;
  learnerName?: string;
  finishReview?: (batchId: string) => React.ReactNode;
  batches: HomeworkBatch[]; completed: Set<string>; returned: Set<string>; timeZone?: string;
  history?: HomeworkHistoryEntry[]; currentLesson?: string; currentStudent?: string; historyFrom?: string; preview?: boolean;
  navigateHomework?: (href: string) => void; lessonTitle?: string; teacherChecked?: boolean; lessonId?: string;
  errTasks: Set<string>; prevHw: ClassData["prevHw"] | null;
  teacher: boolean; tasks: CTask[]; pendingReview: Set<string>; autoChecked: Set<string>; unfinished: Set<string>; training: string[]; comment: string | null;
  render: (list: CTask[], inHw?: boolean, errOnly?: boolean) => React.ReactNode; cards: { word: string; tr: string; ex: string; definition?: string }[];
}) {
  const { t, lang } = useT();
  const [train, setTrain] = useState(false);
  const [section, setSection] = useState<"prepared" | "assigned">("assigned");
  // Homework is keyed by lesson and unmounts on tab exit. Only group by completion
  // on entry: an answer acknowledgement may arrive between pointerdown and click.
  const [completedOnOpen] = useState(completed);
  const [reviewIds, setReviewIds] = useState<Set<string> | null>(null);
  const showPrepared = teacher && section === "prepared";
  // разбор ошибок: задания с ошибками; засчитанная строка остаётся, точный ключ без ошибки скрыт
  const say = (w: string) => { const u = new SpeechSynthesisUtterance(w); u.lang = "en-GB"; u.rate = 0.9; speechSynthesis.cancel(); speechSynthesis.speak(u); };
  const [f, setF] = useState<"all" | "auto" | "needs" | "unfinished" | "optional" | "ready" | "revision" | "completed">("all");
  const [retained, setRetained] = useState<string[]>([]);
  const actions = orderedActions(steps);
  const en = lang === "en";
  const attachmentIds = new Set(steps.filter((step) => step.phase === "material").map((step) => step.id));
  const exerciseTasks = tasks.filter((task) => !attachmentIds.has(task.id));
  const remainingIds = exerciseTasks.filter((task) => unfinished.has(task.id) || returned.has(task.id)).map((task) => task.id);
  const studentRemainingIds = exerciseTasks.filter((task) => !completed.has(task.id) || returned.has(task.id)).map(({id}) => id);
  const studentCompletedIds = exerciseTasks.filter((task) => completed.has(task.id) && !returned.has(task.id)).map(({id}) => id);
  const filters = (teacher ? [
    ["all", en ? "All" : "Все", exerciseTasks.map(t => t.id)],
    ["unfinished", en ? "Remaining" : "Осталось", remainingIds],
    ["ready", en ? "Ready to submit" : "Готовы к отправке", actions.filter(s => s.action === "submit").map(s => s.id)],
    ["revision", en ? "Needs revision" : "На доработке", [...returned]],
    ["optional", en ? "Optional" : "По желанию", steps.filter(s=>!required(s)).map(s=>s.id)],
    ["completed", en ? "Completed" : "Выполненные", [...completed]],
  ] : [
    ["all", t("cls.all"), exerciseTasks.map(task => task.id)],
    ["unfinished", t("cls.hwRemaining"), studentRemainingIds],
    ["completed", t("cls.hwCompletedFilter"), studentCompletedIds],
  ]) as readonly (readonly [typeof f, string, string[]])[];
  const [audioWarning, setAudioWarning] = useState(false);
  useEffect(() => { if (!localAudio) setAudioWarning(false); }, [localAudio]);
  function wouldHideRecording(visible: readonly string[]) {
    const blocked = !teacher && tasks.some(({ id }) => !visible.includes(id) &&
      document.getElementById("task-" + id)?.querySelector("[data-local-audio]"));
    setAudioWarning(blocked);
    return blocked;
  }
  const showAll = () => { setAudioWarning(false); setF("all"); setErrOnly(false); };
  const go = (step: StepInfo, item?: number) => {
    onOpening();
    showAll();
    requestAnimationFrame(() => focusStep(step, item));
  };
  // При ручном запуске автопроверки учитываем только подтверждённые ответы.
  const auto = tasks.filter((x) => autoChecked.has(x.id));
  const needs = tasks.filter((x) => pendingReview.has(x.id));
  const list0 = !teacher && f !== "all" && !errOnly ? tasks.filter(t => retained.includes(t.id)) : f === "auto" ? auto : f === "needs" ? needs : f === "unfinished" ? tasks.filter((x) => unfinished.has(x.id)) : tasks;
  const filterErrors = errOnly && (!teacher || f === "all");
  // Keep the student's retry visible even when clearing answers clears the last error.
  // Always intersect with the current assignment so revoked tasks disappear immediately.
  if (filterErrors && !teacher && !reviewIds) setReviewIds(errTasks);
  if (!filterErrors && reviewIds) setReviewIds(null);
  const list = filterErrors ? list0.filter((x) => (reviewIds ?? errTasks).has(x.id)) : list0;
  const batchDateFormat = new Intl.DateTimeFormat(lang === "ru" ? "ru-RU" : "en-GB", {
    day: "numeric", month: "long", timeZone,
  });
  const currentHistory = history.find((entry) => entry.id === currentLesson && (!currentStudent || entry.sid === currentStudent))
    ?? history.find((entry) => entry.id === currentLesson);
  const moveCompleted = !teacher && !filterErrors;
  const inCompletedSection = (id: string) => completedOnOpen.has(id);
  const previous = moveCompleted ? list.filter(({ id }) => inCompletedSection(id)) : [];
  const reopened = previous.some(({ id }) => !completed.has(id));
  const renderBatches = (done: boolean) => batches.map((batch) => {
    const assigned = new Set(batch.taskIds);
    const batchTasks = list.filter(({ id }) => assigned.has(id) && (!moveCompleted || inCompletedSection(id) === done));
    if (!batchTasks.length) return null;
    const exerciseIds = batch.taskIds.filter((id) => !attachmentIds.has(id));
    const complete = exerciseIds.some((id) => completed.has(id)) &&
      !exerciseIds.some((id) => returned.has(id) || unfinished.has(id) || pendingReview.has(id));
    const nextInBatch = !done && plan && f === "all" && actions.find(s => s.batch === batch.id);
    const batchCounted = exerciseIds.filter((id) => completed.has(id) || unfinished.has(id) || returned.has(id));
    const batchDone = batchCounted.filter((id) => completed.has(id)).length;
    const batchRemaining = batchCounted.filter((id) => unfinished.has(id) || returned.has(id)).length;
    const batchReview = exerciseIds.some((id) => pendingReview.has(id));
    const batchRevision = exerciseIds.some((id) => returned.has(id));
    const batchTone = batchRevision ? "orange" : batchReview ? "orange" : batchRemaining ? "blue" : "green";
    const batchStatus = batchRevision ? t("cls.hwHistoryRevision") : batchReview ? t("hwT.review") : batchRemaining ? t(batchDone ? "cls.hwTimelineInProgress" : "cls.hwTimelineNotStarted") : t("cls.hwTimelineDone");
    const olderBatch = batches[0]?.id !== batch.id;
    return <section key={batch.id} className={styles.homeworkBatch}>
      {(olderBatch || batches.length > 1 || homeworkMaterialTitle(tasks.filter(task => assigned.has(task.id)), lessonTitle) !== lessonTitle) && <HomeworkPlaque
        date={batch.issuedAt ? t("cls.hwBatchFrom", { d: batchDateFormat.format(new Date(batch.issuedAt)) }) : t("cls.hwBatchEarlier")}
        title={homeworkMaterialTitle(tasks.filter(task => assigned.has(task.id)), currentHistory?.title ?? lessonTitle)}
        status={batchStatus}
        tone={batchTone}
        done={batchDone}
        total={batchCounted.length}
        remaining={batchRemaining}
        action={teacher && lessonId && batchRemaining > 0
          ? <HomeworkReminder lessonId={lessonId} batchId={batch.id} compact /> : undefined}
      />}
      {!olderBatch && nextInBatch && plan?.(nextInBatch, true)}
      <div><div className={styles.homeworkTasks}>{render(batchTasks, true, filterErrors)}</div></div>
      {f === "all" && !filterErrors && (!batch.closed || !complete) && finishReview?.(batch.id)}
    </section>;
  });
  const teacherRemaining = currentHistory?.remaining ?? remainingIds.length;
  const teacherPlaque = teacher && (currentHistory || exerciseTasks.length > 0) ? <HomeworkPlaque
    date={currentHistory?.longDate ?? currentHistory?.date ?? (batches[0]?.issuedAt ? t("cls.hwBatchFrom", { d: batchDateFormat.format(new Date(batches[0].issuedAt)) }) : t("cls.hwBatchEarlier"))}
    title={currentHistory?.title || lessonTitle || t("nav.homework")}
    status={currentHistory ? homeworkHistoryStatusText(currentHistory, t, lang) : teacherRemaining ? t("cls.hwTimelineInProgress") : t("cls.hwTimelineDone")}
    tone={currentHistory ? homeworkHistoryTone(currentHistory) : teacherRemaining ? "blue" : "green"}
    done={currentHistory?.done ?? exerciseTasks.filter((task) => completed.has(task.id)).length}
    total={currentHistory?.total ?? exerciseTasks.length}
    remaining={teacherRemaining}
    action={lessonId && teacherRemaining > 0 ? <HomeworkReminder lessonId={lessonId} compact /> : undefined}
  /> : null;
  return (
    <>
      <header className={styles.homeworkHeading}>
        <h1>{t("nav.homework")}</h1>
        {learnerName && <p className="small muted m-0 flex items-center gap-2">
          <Icon name="user" size="sm" />{t("cls.hwTimelineViewing", { name: learnerName })}
        </p>}
      </header>
      {teacher && (
        <nav className={`seg mb-5 ${styles.homeworkAssignmentTabs}`} aria-label={t("nav.homework")}>
          <button type="button" aria-pressed={!showPrepared} onClick={() => { setSection("assigned"); setF("all"); }}>{t("cls.hwAssignedTab")}</button>
          <button type="button" aria-pressed={showPrepared} onClick={() => setSection("prepared")}>{t("cls.prepTitle")}</button>
        </nav>
      )}
      {teacher && priorityControls(showPrepared)}
      {showPrepared ? <Prepared list={prepared} renderHouse={renderHouse} /> : <>
      {teacherPlaque && <div className="mb-5">{teacherPlaque}</div>}
      {teacher && tasks.length > 0 && (
        <div className={`seg mb-5 ${styles.homeworkFilters}`} role="group" aria-label={t("cls.hwFilters")}>
          <button type="button" aria-pressed={f === "all" && !errOnly} onClick={() => { setF("all"); setErrOnly(false); }}>{t("cls.all")} · {exerciseTasks.length}</button>
          <button type="button" aria-pressed={f === "auto"} onClick={() => setF("auto")}>{t("cls.auto")} · {auto.length}</button>
          <button type="button" aria-pressed={f === "needs"} onClick={() => setF("needs")}>{t("cls.needs")} · {needs.length}</button>
          <button type="button" aria-pressed={f === "unfinished"} onClick={() => setF("unfinished")}>{t("cls.hwUnfinished")} · {unfinished.size}</button>
        </div>
      )}
      {!teacher && (currentHistory || history.length > 0) && (currentLesson && currentStudent && navigateHomework ? <StudentHomeworkSummary
          entry={currentHistory} history={history} currentLesson={currentLesson} currentStudent={currentStudent}
          historyFrom={historyFrom} preview={preview} navigate={navigateHomework} /> : currentHistory && <HomeworkPlaque
          date={currentHistory.longDate ?? currentHistory.date} title={currentHistory.title}
          status={homeworkHistoryStatusText(currentHistory, t, lang)} tone={homeworkHistoryTone(currentHistory)}
          done={currentHistory.done} total={currentHistory.total} remaining={currentHistory.remaining} />)}
      {!teacher && tasks.length > 0 && <>
        <HomeworkNext plan={plan} myLessons={myLessons} steps={steps} actions={actions} en={en} saving={saving} pending={pendingReview.size} go={go} hideProgress />
        {independent?.fragments && <ShortHomework key={independent.lesson} lesson={independent.lesson}
          steps={steps} rules={fragmentRules(steps, tasks)} en={en} disabled={saving} planning={independent.planning}
          go={go} onOpening={onOpening} onAll={showAll} />}
        <div className={`seg mb-5 ${styles.homeworkFilters} ${styles.studentHomeworkFilters}`} role="group" aria-label={t("cls.hwFilters")}>
          {filters.map(([key,label,ids]) => <button key={key} type="button" aria-pressed={!errOnly && f === key} onClick={() => {
              if (wouldHideRecording(ids)) return;
              onOpening(); setF(key); setRetained([...ids]); setErrOnly(false);
            }}>{label} · {ids.length}</button>)}
        </div>
      </>}
      {localAudio && audioWarning && <p role="alert" className="alert mb-3">{en ?
        "Save your recording first. Switching views would discard the local audio." :
        "Сначала сохрани запись. При переключении несохранённое аудио исчезнет."}</p>}
      {/* сколько ученик активно делал домашку (вне урока по расписанию) — по заданиям видно под каждым */}
      {teacher && hwTime >= 60_000 && <p className="small muted mt-0 mb-4 flex items-center gap-1"><Icon name="clock" size="sm" />{t("cls.hwTime", { t: fmtMin(hwTime) })}</p>}
      {!teacher && comment && <div className="alert mb-4" style={{ background: "var(--accent-bg)", color: "var(--accent-text)" }}>{comment}</div>}
      {/* пришли из урока разбирать ошибки этой домашки — вернуться (учитель возвращает и ученика) */}
      {back && <button type="button" className="btn plain sm mb-3 -ml-2" onClick={onBack}><Icon name="chevl" size="sm" />{t("cls.errBack")}</button>}
      {/* «Разобрать ошибки»: только задания с ошибками; у ученика на уроке — то же самое */}
      {(tasks.length > 0 || errOnly) && (teacher || teacherChecked || errOnly) && (
        <div className={`errbar mb-4 ${filterErrors ? "on" : ""} ${!filterErrors && errTasks.size === 0 ? "none" : ""}`}>
          <span className="si"><Icon name={filterErrors ? "target" : errTasks.size ? "alert" : "check"} size="sm" /></span>
          <span className="grow min-w-0">
            <b className="block">{filterErrors ? t("cls.errMode") : errTasks.size ? t("cls.errFound", { n: errTasks.size }) : actions.length ? en ? "No mistakes in checked answers yet" : "В проверенных ответах ошибок пока нет" : t("cls.errZero")}</b>
            <span className="small muted">{filterErrors ? t(teacher ? "cls.errModeHint" : "cls.errPracticeHint", { n: list.length }) + (teacher ? ` ${t("cls.errSynced")}` : "") : errTasks.size ? t("cls.errFoundHint") : t("cls.errZeroHint")}</span>
          </span>
          {filterErrors
            ? <button type="button" className="btn secondary sm" onClick={() => { setF("all"); setErrOnly(false); }}>{t("cls.errAll")}</button>
            : <button type="button" className={`btn ${errTasks.size ? "primary" : "secondary"} sm`} disabled={!errTasks.size} onClick={() => { if (!wouldHideRecording([])) { setF("all"); setErrOnly(true); } }}><Icon name="target" size="sm" />{t("cls.prevHwGo")}{errTasks.size ? ` · ${errTasks.size}` : ""}</button>}
        </div>
      )}
      {/* слова этого урока — одна тренировка, запускается прямо здесь (и у учителя, и у ученика) */}
      {training.length > 0 && f === "all" && (
        <div className="tk mb-4 flex items-center gap-3">
          <span className="si statt" style={{ background: "var(--accent-bg)", padding: 10 }}><Icon name="cards" /></span>
          <div className="grow"><b className="block">{t("cls.trainLesson")}</b><span className="small muted">{cards.length ? t("cls.trainLessonSub", { n: cards.length }) : t("cls.noWords")}</span></div>
          <button type="button" className="btn primary sm" disabled={!cards.length} onClick={() => setTrain(true)}>{t("cls.start")}</button>
        </div>
      )}
      {train && <WordTrainer cards={cards} say={say} onClose={() => setTrain(false)} />}
      {!list.length
        ? f !== "all" || filterErrors
          ? <div className="tk-empty"><Icon name="check" />{!teacher && !filterErrors ? en ? "No exercises in this filter" : "В этом разделе пока нет упражнений" : t(filterErrors ? "cls.errNone" : f === "unfinished" ? "cls.hwUnfinishedEmpty" : f === "needs" ? "cls.hwNeedsEmpty" : "cls.hwAutoEmpty")}</div>
          : training.length ? null : <div className={styles.homeworkTasks}>{render([], true)}</div>
        : <div className={styles.homeworkBatches}>
            {renderBatches(false)}
            {previous.length > 0 && <section className={styles.completedHomework}>
              <h2><Icon name="check" size="sm" />{t(reopened ? "cls.hwPreviouslyDone" : "cls.hwTimelineDone")}</h2>
              {renderBatches(true)}
            </section>}
          </div>}
      {historyHref && <div className="mt-4">
        <Link className="btn secondary sm" href={historyHref}>
          <Icon name="chevl" size="sm" />{t("cls.hwHistoryBack")}
        </Link>
      </div>}
      {removed > 0 && f === "all" && <button type="button" className="btn plain sm mt-3" onClick={onRestore}><Icon name="undo" size="sm" />{t("cls.hwRestore", { n: removed })}</button>}
      </>}
    </>
  );
}

/** Минуты: «4 мин», «1 ч 05 мин». */
const fmtMin = (ms: number) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч ${String(m % 60).padStart(2, "0")} мин`; };

/** Задание в режиме «только ошибки»: верные строки скрыты; кнопка — показать задание целиком. */
function ErrCard({ children, attempt, practice }: { children: React.ReactNode; attempt: number; practice?: Answers }) {
  const [copy, setCopy] = useState(practice);
  const { t } = useT();
  // A full retry clears even the previously correct answers, unlike "reset mistakes".
  const [view, setView] = useState({ attempt, all: false });
  const all = view.attempt !== attempt || view.all;
  return (
    <>
      <ErrOnlyCtx.Provider value={!all}>{copy && practice
        ? <AnswerProvider role="student" answers={copy} onSet={(id, key, value) =>
          setCopy(prev => ({ ...prev, [id]: { ...prev?.[id], [key]: value } }))}>{children}</AnswerProvider>
        : children}</ErrOnlyCtx.Provider>
      <button type="button" className="btn plain sm errall" onClick={() => setView({ attempt, all: !all })}><Icon name={all ? "eyeoff" : "eye"} size="sm" />{all ? t("cls.errOnlyTask") : t("cls.errShowAll")}</button>
    </>
  );
}

/** Попытки до «Решить заново»: сколько раз, с каким результатом; каждую можно открыть — как было. */
function Rounds({ task, a }: { task: CTask; a: Record<string, unknown> | undefined }) {
  const { t, lang } = useT();
  const [open, setOpen] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const id = useId();
  const count = useRef<HTMLButtonElement>(null);
  const expanded = pinned || (hovered && !dismissed);
  const rounds = (a?.rounds as { at: string; by: string; p: Record<string, unknown>; result?: ReturnType<typeof progressOf> }[] | undefined) ?? [];
  if (!rounds.length) return null;
  const score = (p: Record<string, unknown>, saved?: ReturnType<typeof progressOf>) => { const st = saved ?? progressOf(task, p); if (!st?.length) return null; const sm = summary(st); return isFinal(task, p) ? `${sm.ok}/${sm.total}` : t("cls.roundAnswered", { n: st.filter((x) => x !== "todo").length, total: st.length }); };
  const when = (iso: string) => new Date(iso).toLocaleString(lang === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="rounds" onPointerEnter={(event) => {
      if (event.pointerType === "mouse") setHovered(true);
    }} onPointerLeave={() => { setHovered(false); setDismissed(false); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && expanded) {
          setPinned(false); setDismissed(true); setOpen(null); count.current?.focus();
        }
      }}>
      <button ref={count} type="button" className="btn plain sm rounds-count" aria-expanded={expanded} aria-controls={id} onClick={() => {
        setPinned(!pinned); setDismissed(pinned);
        if (pinned) setOpen(null);
      }}>
        <Icon name="undo" size="sm" />{t("cls.rounds", { n: rounds.length })}
      </button>
      <div id={id} hidden={!expanded}>
        <div className="rounds-list">{rounds.map((r, i) => {
          const result = score(r.p, r.result);
          return <span key={i} className="rounds-row">
            <button type="button" className={`pill ${open === i ? "blue" : "grey"}`} aria-expanded={open === i}
              onClick={() => { setPinned(true); setOpen(open === i ? null : i); }}>
              {t("cls.roundN", { n: i + 1 })}{result ? ` · ${result}` : ""} · {when(r.at)}{r.by === "teacher" ? ` · ${t("cls.roundByT")}` : ""}
            </button>
          </span>;
        })}</div>
        {open !== null && rounds[open] && (
          <div className="rounds-prev">
            <AnswerProvider answers={{ [task.id]: rounds[open].p }} onSet={() => {}} role="teacher"><TaskCard task={task} index={-1} /></AnswerProvider>
          </div>
        )}
      </div>
    </div>
  );
}

function Prepared({ list, renderHouse }: { list: CTask[]; renderHouse: (task: CTask) => React.ReactNode }) {
  const { t } = useT();
  // Попытки в предпросмотре принадлежат только локальной форме преподавателя.
  const [local, setLocal] = useState<Answers>({});
  if (!list.length) return <div className="tk-empty"><Icon name="book" />{t("cls.hwNoPrepared")}</div>;
  return (
    <AnswerProvider answers={local} onSet={(id, key, value) => setLocal((answers) => ({ ...answers, [id]: { ...answers[id], [key]: value } }))} role="guest">
      {list.map((task, i) => <TaskCard key={task.id} task={task} index={list.slice(0, i + 1).filter(numbered).length - 1} actions={renderHouse(task)} />)}
    </AnswerProvider>
  );
}

/** Тренировка слов урока прямо в классе: карточка — слово, нажать — перевод и пример; «Знаю» / «Ещё раз» (вернётся в конец). */
function WordTrainer({ cards, say, onClose }: { cards: { word: string; tr: string; ex: string; definition?: string }[]; say: (w: string) => void; onClose: () => void }) {
  const { t } = useT();
  const [queue, setQueue] = useState(() => [...cards].sort(() => Math.random() - 0.5));
  const [flip, setFlip] = useState(false);
  const [known, setKnown] = useState(0);
  const cur = queue[0];
  const next = (ok: boolean) => { setFlip(false); setQueue((q) => (ok ? q.slice(1) : [...q.slice(1), q[0]])); if (ok) setKnown((k) => k + 1); };
  return (
    <Dialog open onClose={onClose} title={t("cls.trainNew")}>
      {cur ? (
        <>
          <div className="small muted mb-2">{t("cls.trainLeft", { n: queue.length, k: known })}</div>
          <button type="button" className="wcard" onClick={() => setFlip((f) => !f)} aria-label={t("cls.trainFlip")}>
            <b>{cur.word}</b>
            {flip ? <>{cur.definition && <span className="block whitespace-pre-wrap">{cur.definition}</span>}<span className="wtr">{cur.tr}</span>{cur.ex && <i className="small block whitespace-pre-wrap">{cur.ex}</i>}</> : <span className="small muted">{t("cls.trainFlip")}</span>}
          </button>
          <div className="mt-3 flex items-center gap-2">
            <button type="button" className="iconbtn" style={{ background: "var(--fill)" }} onClick={() => say(cur.word)} aria-label={t("tk.listen")}><Icon name="sound" size="sm" /></button>
            <span className="grow" />
            <button type="button" className="btn secondary" onClick={() => next(false)}>{t("cls.trainAgain")}</button>
            <button type="button" className="btn primary" onClick={() => next(true)}>{t("cls.trainKnow")}</button>
          </div>
        </>
      ) : (
        <div className="text-center"><p className="text-[18px]"><b>{t("cls.trainDone", { n: known })}</b></p><button type="button" className="btn primary" onClick={onClose}>{t("common.close")}</button></div>
      )}
    </Dialog>
  );
}

function Words({ teacher, lessonWords, words, training, send, setHw }: {
  teacher: boolean; lessonWords: LessonWord[]; words: Word[]; training: string[];
  send: (type: string, d: Record<string, unknown>) => Promise<unknown>; setHw: (fn: (h: ClassData["homework"]) => ClassData["homework"]) => void;
}) {
  const { t } = useT();
  const [accent, setAccent] = useState<"en-GB" | "en-US">("en-GB");
  const [q, setQ] = useState("");
  const say = (w: string) => { const u = new SpeechSynthesisUtterance(w); u.lang = accent; u.rate = 0.9; speechSynthesis.cancel(); speechSynthesis.speak(u); };
  const levels = [t("cls.lv0"), t("cls.lv1"), t("cls.lv2"), t("cls.lv3"), t("cls.lv4")];
  const personal = words.filter((w) => !lessonWords.some((l) => l.word.toLowerCase() === w.word.toLowerCase())).map((w) => ({ key: w.id, word: w.word, tr: w.translation ?? "", ex: w.example ?? "", definition:w.definition??"", saved: w }));
  const toggle = (kind: "new" | "review") => { const on = !training.includes(kind); setHw((h) => ({ ...h, wordTraining: on ? [...h.wordTraining, kind] : h.wordTraining.filter((x) => x !== kind) })); send("training", { kind, on }); };
  const [train, setTrain] = useState(false);
  const cards = [...lessonWords, ...personal].filter((w) => w.tr || w.definition || w.ex);
  const actions = useContext(WordSetContext);
  const unsaved = lessonWords.filter(entry => !savedEntry(words, entry) && !actions?.alreadySaved?.[entry.taskId+":"+entry.index]);
  const bold = (ex: string, w: string) => ex.split(new RegExp(`(${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "i")).map((p, i) => (p.toLowerCase() === w.toLowerCase() ? <b key={i}>{p}</b> : p));
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h1 className="grow">{teacher ? t("bld.newWords") : t("cls.myWords")}</h1>
        <div className="seg"><button aria-pressed={accent === "en-GB"} onClick={() => setAccent("en-GB")}>British</button><button aria-pressed={accent === "en-US"} onClick={() => setAccent("en-US")}>American</button></div>
        {/* тренировка — сразу здесь, у учителя и у ученика; «в домашку» — отдельной кнопкой */}
        <button className="btn sm primary" disabled={!cards.length} onClick={() => setTrain(true)}><Icon name="cards" size="sm" />{t("cls.trainNew")}</button>
        {teacher && <button className={`btn sm ${training.includes("new") ? "tinted" : "secondary"}`} aria-pressed={training.includes("new")} title={t("cls.trainToHw")} onClick={() => toggle("new")}><Icon name="home" size="sm" />{training.includes("new") ? t("cls.trainInHw") : t("cls.trainToHw")}</button>}
      </div>
      {actions && <LessonWordPicker words={unsaved} teacher={teacher}
        save={(entry, confirmation) => actions.save(entry, entry.taskId, entry.index, confirmation)} />}
      {train && <WordTrainer cards={cards.map((w) => ({ word: w.word, tr: w.tr, ex: w.ex, definition:w.definition }))} say={say} onClose={() => setTrain(false)} />}
      <p className="muted mt-0">{teacher ? t("cls.wordsLead") : t("cls.wordsLeadS")}</p>
      <form className="mb-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); const [w, tr = "", ex = ""] = q.split(/\s+[—–-]\s+/); if (w.trim()) send("word", { op: "add", word: w.trim(), tr, ex }); setQ(""); }}>
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("cls.addWordPh")} aria-label={t("cls.addWordPh")} />
        <button className="btn primary" disabled={!q.trim()}>{t("cls.addWord")}</button>
      </form>
      {!lessonWords.length && !personal.length && <p className="hint">{t("cls.noWords")}</p>}
      <div className="list" style={{ background: "transparent" }}>
        <ul className="tk-words">
          {lessonWords.map(entry => {
            const saved = savedEntry(words, entry);
            return <WordSetCard key={JSON.stringify([entry.taskId, entry.index, entry.word, entry.tr])}
              entry={entry} taskId={entry.taskId} index={entry.index} speak={say}>
              {saved && <div className="flex items-center justify-between">
                <span className="small muted">{levels[saved.level]}</span>
                {teacher && <button className="iconbtn" aria-label={t("common.delete")} onClick={() => send("word", { op: "del", wid: saved.id })}>✕</button>}
              </div>}
            </WordSetCard>;
          })}
        </ul>
        {personal.map((w) => (
          <div key={w.key} className="row" style={{ alignItems: "flex-start" }}>
            <button className="iconbtn" style={{ background: "var(--fill)" }} onClick={() => say(w.word)} aria-label={t("tk.listen")}><Icon name="sound" size="sm" /></button>
            <div className="grow"><b className="block">{w.word}</b><span className="block whitespace-pre-wrap">{w.definition}</span><span className="small muted">{w.tr}</span>{w.ex && <div className="small mt-1 whitespace-pre-wrap"><i>{bold(w.ex, w.word)}</i></div>}</div>
            <div className="text-right">
              <div className="flex justify-end gap-1">{[0, 1, 2, 3].map((i) => <i key={i} className="lvl" style={{ background: (w.saved?.level ?? 0) > i ? "var(--accent)" : "var(--fill)" }} />)}</div>
              <span className="small muted">{levels[w.saved?.level ?? 0]}</span>
            </div>
            <span className="iconbtn wsaved" title={t("cls.wordInDict")} aria-label={t("cls.wordInDict")}><Icon name="check" size="sm" /></span>
            {teacher && w.saved && <button className="iconbtn" aria-label={t("common.delete")} onClick={() => send("word", { op: "del", wid: w.saved!.id })}>✕</button>}
          </div>
        ))}
      </div>
    </>
  );
}

/** Ссылка на созвон из урока: сохраняется в анкету ученика (или в настройки группы) — и сразу действует во всех его уроках. */


function CallLinkEdit({ lessonId, value, group, hasLink }: { lessonId: string; value: string; group: boolean; hasLink: boolean }) {
  const { t } = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(value);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErr(null);
    const r = await setCallLink(lessonId, v).catch(() => ({ ok: false as const, error: "Error" }));
    setBusy(false);
    if (!r.ok) { setErr(r.error); return; }
    setOpen(false); router.refresh();
  };
  const label = hasLink ? t("cls.linkEdit") : t("cls.linkAdd");
  return <>
    <button type="button" className="btn tinted sm" aria-haspopup="dialog" title={label} aria-label={label}
      onClick={() => { setV(value); setErr(null); setOpen(true); }}><Icon name="link" size="sm" />{!hasLink && label}</button>
    {open && <Dialog open title={label} locked={busy} onClose={() => setOpen(false)}>
    <div className="mt-2 flex flex-col gap-2">
      <input className="input" autoFocus inputMode="url" value={v} placeholder="https://telemost.yandex.ru/…" aria-label={t("prof.callLink")} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !busy) void save(); }} />
      <span className="hint">{group ? t("cls.linkHintGroup") : t("cls.linkHint")}</span>
      {err && <div className="alert">{err}</div>}
      <div className="flex gap-2"><button type="button" className="btn primary sm" disabled={busy} onClick={() => void save()}>{t("common.save")}</button><button type="button" className="btn plain sm" onClick={() => setOpen(false)}>{t("common.cancel")}</button></div>
    </div>
    </Dialog>}
  </>;
}

/** Чат урока / группы: подписи кто пишет; у сообщения — «Ответить» (с цитатой), свои — «Изменить» и «Удалить». */
function Chat({ msgs, me, send, names, tgLinked, timeZone, readIds, showNames, onRead }: {
  msgs: Msg[]; me: string; send: (type: string, d: Record<string, unknown>) => Promise<{ ok: boolean }>;
  names: Record<string, string>; tgLinked?: boolean | null; timeZone: string; readIds: Set<string>; showNames: boolean;
  onRead: (ids: string[]) => Promise<{ ok: boolean; changed?: number }>;
}) {
  const { t } = useT();
  const list = useRef<HTMLDivElement>(null);
  useVisibleReads(list, msgs, onRead, () => {});
  const [v, setV] = useState("");
  const [reply, setReply] = useState<Msg | null>(null);
  const [editing, setEditing] = useState<Msg | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const menuBubble = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuBubble.current?.contains(event.target)) setMenu(null);
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (menuBubble.current?.contains(document.activeElement)) menuBubble.current.focus({ preventScroll: true });
      setMenu(null);
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [menu]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const submitting = useRef(false);
  const draft = useRef<{ text: string; replyTo?: string; id: string } | null>(null);
  const long = v.trim().length > MESSAGE_LIMIT;
  const followLatest = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const node = list.current;
    if (node && followLatest.current) node.scrollTop = node.scrollHeight;
  }, [msgs]);
  const byId = new Map(msgs.map((m) => [m.id, m]));
  const perform = async (type: string, data: Record<string, unknown>, onSuccess?: () => void) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setErr(false);
    try {
      const result = await send(type, data);
      if (result.ok) onSuccess?.();
      else setErr(true);
    } catch {
      setErr(true);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const submit = () => {
    const text = v.trim();
    if (!text || long || submitting.current) return;
    const replyTo = reply?.id;
    if (draft.current?.text !== text || draft.current.replyTo !== replyTo) draft.current = { text, replyTo, id: crypto.randomUUID() };
    void perform(editing ? "chatEdit" : "chat", editing ? { id: editing.id, text } : { text, replyTo, requestId: draft.current.id }, () => {
      draft.current = null;
      setV(""); setReply(null); setEditing(null);
    });
  };
  const quote = (id: string) => {
    const message = byId.get(id);
    return message?.deleted ? t("cls.msgDeleted") : message?.text ?? "";
  };
  return (
    <div className="flex h-full flex-col">
      <h3 className="mb-2">{t("nav.chat")}</h3>
      <div className="cls-chat" ref={list} onScroll={(event) => {
        const node = event.currentTarget;
        followLatest.current = node.scrollHeight - node.clientHeight - node.scrollTop < 48;
      }}>
        {msgs.length === 0 && <p className="hint">{t("cls.chatEmpty")}</p>}
        {msgs.map((m) => (
          <div key={m.id} ref={menu === m.id ? menuBubble : undefined}
            data-unread-id={!m.deleted && m.by !== me ? m.id : undefined}
            className={`bubble ${m.by === me ? "me" : ""} ${m.deleted ? "del" : ""}`}
            tabIndex={m.deleted ? undefined : 0}
            onClick={() => !busy && !m.deleted && setMenu(menu === m.id ? null : m.id)}
            onKeyDown={(event) => {
              if (busy || m.deleted || event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
              event.preventDefault();
              setMenu(menu === m.id ? null : m.id);
            }}>
            {showNames && m.by !== me && names[m.by] && <small>{names[m.by]}</small>}
            {m.replyTo && <span className="bq">{showNames && byId.get(m.replyTo)?.by !== me && <b>{names[byId.get(m.replyTo)?.by ?? ""]}</b>}{quote(m.replyTo)}</span>}
            {m.deleted ? <i>{t("cls.msgDeleted")}</i> : m.text}
            {!m.deleted && <TgAskInMsg text={m.text} mine={m.by === me} linked={tgLinked} />}
            <ChatMessageMeta message={m} mine={m.by === me} timeZone={timeZone} read={readIds.has(m.id)} />
            {menu === m.id && !m.deleted && (
              <span className="bmenu" onClick={(e) => e.stopPropagation()}>
                <button type="button" aria-label={t("cls.msgReply")} title={t("cls.msgReply")} onClick={() => { setReply(m); setEditing(null); setMenu(null); input.current?.focus({ preventScroll: true }); }}><Icon name="undo" size="sm" /></button>
                {m.by === me && <button type="button" aria-label={t("cls.msgEdit")} title={t("cls.msgEdit")} onClick={() => { setEditing(m); setReply(null); setV(m.text); setMenu(null); input.current?.focus({ preventScroll: true }); }}><Icon name="pencil" size="sm" /></button>}
                {m.by === me && <button type="button" className="bad" aria-label={t("common.delete")} title={t("common.delete")} onClick={() => { if (confirm(t("cls.msgDelQ"))) void perform("chatDel", { id: m.id }, () => { if (editing?.id === m.id) { setEditing(null); setV(""); } }); setMenu(null); }}><Icon name="close" size="sm" /></button>}
              </span>
            )}
          </div>
        ))}
      </div>
      {(reply || editing) && (
        <div className="chat-ctx">
          <span className="grow truncate"><b>{editing ? t("cls.msgEditing") : showNames && reply!.by !== me ? t("cls.msgReplyTo", { name: names[reply!.by] ?? "" }) : t("cls.msgReply")}</b> {quote((editing ?? reply)!.id)}</span>
          <button type="button" className="iconbtn" disabled={busy} aria-label={t("common.cancel")} onClick={() => { setReply(null); if (editing) setV(""); setEditing(null); }}><Icon name="close" size="sm" /></button>
        </div>
      )}
      <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <input ref={input} className="input" value={v} readOnly={busy} aria-invalid={long || undefined} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (!busy && e.key === "Escape") { setReply(null); setEditing(null); } }} placeholder={t("cls.message")} aria-label={t("cls.message")} />
        <button className="btn primary sm" disabled={busy || long || !v.trim()} aria-label={editing ? t("common.save") : t("cls.send")}><Icon name={editing ? "check" : "send"} size="sm" /></button>
      </form>
      {long && <p role="alert" className="small text-bad">{t("msg.limit", { n: MESSAGE_LIMIT })}</p>}
      {err && <p role="alert" className="small text-bad">{t("msg.err")}</p>}
    </div>
  );
}

/** Таймер: время выставляется заранее (пресеты, +15 с, +1 мин), запускается отдельно; пауза, продолжить, сбросить.
 *  task — таймер к конкретному заданию: ученики видят отсчёт прямо у задания. */
function Timer({ left, paused, task, onSet, onClearTask }: { left: number; paused: boolean; task: string | null; onSet: (x: { sec: number; paused?: boolean } | null) => void; onClearTask: () => void }) {
  const { t } = useT();
  const [min, setMin] = useState(1);
  const [sec, setSec] = useState(0);
  const num = (v: string, max: number) => Math.max(0, Math.min(max, Number(v.replace(/\D/g, "")) || 0));
  const set = left > 0; // таймер уже идёт или стоит на паузе
  const total = min * 60 + sec;
  const add = (d: number) => { if (set) onSet({ sec: left + d, paused }); else { const v = Math.min(99 * 60, total + d); setMin(Math.floor(v / 60)); setSec(v % 60); } };
  return (
    <div className="ctimer">
      <h3 className="mb-2">{t("cls.timer")}</h3>
      {task && <div className="ctimer-task"><Icon name="clock" size="sm" /><span className="grow truncate">{t("cls.timerFor", { task })}</span><button type="button" className="iconbtn" aria-label={t("common.cancel")} onClick={onClearTask}><Icon name="close" size="sm" /></button></div>}
      <div className={`ctimer-big ${set ? "on" : ""}`} aria-live="polite">
        {set ? <span>{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span> : (
          <>
            <input inputMode="numeric" value={String(min).padStart(2, "0")} onChange={(e) => setMin(num(e.target.value.slice(-2), 99))} aria-label={t("cls.tMin")} />
            <span>:</span>
            <input inputMode="numeric" value={String(sec).padStart(2, "0")} onChange={(e) => setSec(num(e.target.value.slice(-2), 59))} aria-label={t("cls.tSec")} />
          </>
        )}
      </div>
      {!set && <div className="ctimer-presets">{[1, 2, 3, 5, 10, 15].map((m) => <button key={m} type="button" className={`pchip ${total === m * 60 ? "on" : ""}`} onClick={() => { setMin(m); setSec(0); }}>{m} {t("dash.min")}</button>)}</div>}
      <div className="ctimer-add">
        <button type="button" className="btn secondary sm" onClick={() => add(15)}>+15 {t("cls.tSecShort")}</button>
        <button type="button" className="btn secondary sm" onClick={() => add(60)}>+1 {t("dash.min")}</button>
        {!set && total > 0 && <button type="button" className="btn plain sm" onClick={() => { setMin(0); setSec(0); }}>{t("cls.tZero")}</button>}
      </div>
      {!set ? (
        <button className="btn primary w-full mt-3" disabled={total <= 0} onClick={() => onSet({ sec: total })}>{t("cls.tStart")}</button>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-2">
          {paused ? <button className="btn primary" onClick={() => onSet({ sec: left })}>{t("cls.tResume")}</button> : <button className="btn secondary" onClick={() => onSet({ sec: left, paused: true })}>{t("cls.tPause")}</button>}
          <button className="btn secondary" onClick={() => onSet(null)}>{t("cls.tReset")}</button>
        </div>
      )}
      <p className="hint mt-3 mb-0">{task ? t("cls.timerTaskHint") : t("cls.timerHint")}</p>
    </div>
  );
}

/** Заметки урока ученика: пишут и ученик, и учитель, сохраняется на ходу и сразу видно у другого. */
function SharedNotes({ value, onChange, state, who, hint, all, onPick, flash, point }: { value: string; onChange: (v: string) => void; state: NoteState; who: React.ReactNode; hint: string; all?: { sid: string; name: string; text: string }[]; onPick?: (sid: string) => void; flash?: boolean; point?: { label: string; go: () => void } }) {
  const [sent, setSent] = useState(false);
  const { t, lang } = useT();
  return (
    <div id="cls-snote" className={`cls-snote ${flash ? "cls-flash" : ""}`}>
      <div className="flex items-center justify-between gap-2"><b className="small">{t("cls.snote")}</b>
        <span className="flex items-center gap-1.5"><span className="small muted" role="status">{state === "saving" ? "…" : state === "saved" ? "✓" : state === "error" ? "!" : ""}</span>
          {point && <button type="button" className={`iconbtn ${sent ? "bd-on" : ""}`} title={point.label} aria-label={point.label} onClick={() => { point.go(); setSent(true); setTimeout(() => setSent(false), 1500); }}><Icon name="pointer" size="sm" /></button>}</span></div>
      {who}
      {state === "conflict" && <span role="alert" className="small">{lang === "ru"
        ? "Заметка изменилась у другого участника. В поле ваш черновик. Отредактируйте его, чтобы сохранить."
        : "Another participant changed the note. This is your draft. Edit it to save."}</span>}
      {all ? (
        <div className="snall">
          {all.map((x) => (
            <button key={x.sid} type="button" className="snall-item" title={t("cls.snoteEdit")} onClick={() => onPick?.(x.sid)}>
              <b>{x.name}</b><span className={x.text.trim() ? "" : "muted"}>{x.text.trim() || t("cls.snoteEmpty")}</span>
            </button>
          ))}
        </div>
      ) : (
        <textarea className="textarea" rows={5} maxLength={6000} value={value} placeholder={t("cls.snotePh")} aria-label={t("cls.snote")}
          onChange={(e) => onChange(e.target.value)} />
      )}
      <span className="small muted" role="status">{state === "error" ? t("cls.snoteSaveFailed") : hint}</span>
    </div>
  );
}

function NoteBox({ title, value, state, onChange, onSave }: {
  title: string; value: string; state: NoteState; onChange: (v: string) => void; onSave: () => void;
}) {
  const { t, lang } = useT();
  return (
    <div className="bld-out">
      <div className="cardtitle">{title}</div>
      <textarea className="textarea" maxLength={4000} value={value} onChange={e => onChange(e.target.value)} onBlur={onSave} aria-label={title} />
      <span className="small muted" role="status">{state === "error" ? t("cls.snoteSaveFailed") :
        state === "conflict" ? (lang === "ru" ? "Заметка изменилась. В поле ваш черновик. Отредактируйте его, чтобы сохранить." :
          "The note changed. This is your draft. Edit it to save.") : state === "saving" ? "…" : state === "saved" ? "✓" : ""}</span>
    </div>
  );
}

function ClassDialogs({ which, close, d, hwComment, hwInfo, send, beforePick, onFinished, onCheer, contextTranslation }: {
  which: string | null;
  close: () => void;
  d: ClassData;
  hwComment: string | null;
  hwInfo: { given: number; prepared: number; preparedIds:string[]; summary:(prepared:boolean)=>React.ReactNode; versions?:Record<string,string> };
  send: (type: string, x?: Record<string, unknown>) => Promise<{ ok: boolean }>;
  beforePick?: () => Promise<void>;
  onFinished: () => void;
  onCheer: () => void;
  contextTranslation: { enabled: boolean; pending: boolean; failed: boolean; toggle: () => Promise<void> };
}) {
  const { t, lang } = useT();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [fbTo, setFbTo] = useState<string | null>(null);
  const [preparedPreview, setPreparedPreview] = useState<string>();
  const previewVersion = JSON.stringify([d.id, d.templateId, [...hwInfo.preparedIds].sort(), Object.entries(hwInfo.versions ?? {}).sort()]);
  const givePrep = preparedPreview !== undefined;
  const previewChanged = givePrep && preparedPreview !== previewVersion;
  const [finishError, setFinishError] = useState(false);
  useEffect(() => { setText(which === "hwc" ? hwComment ?? "" : ""); setDone(false); setFbTo(null); }, [which, hwComment]);
  useEffect(() => { setPreparedPreview(undefined); setFinishError(false); }, [which]);
  const s = d.student;
  const goal = useMemo(() => d.goal, [d.goal]);
  if (!which) return null;
  if (which === "class")
    return (
      <Dialog open onClose={close} title={d.group?.title ?? t("cls.class")}>
        <h3>{t("cls.about")}</h3>
        <dl className="kv">
          {d.group ? <><dt>{t("cls.whoIn")}</dt><dd>{d.group.members.map((m) => m.name).join(", ")}</dd></>
            : <><dt>{t("cls.student")}</dt><dd>{s ? [s.name, s.lastName].filter(Boolean).join(" ") : "—"}</dd></>}
          <dt>{t("prof.course")}</dt><dd>{d.course?.title ?? s?.course ?? "—"}</dd>
          <dt>{t("cls.lesson")}</dt><dd>{d.title ?? "—"}</dd>
          <dt>{t("prof.level")}</dt><dd>{s?.level ?? "—"}{goal ? ` → ${goal}` : ""}</dd>
          <dt>{t("today.time")}</dt><dd>{d.when} · {d.durationMin} {t("dash.min")}</dd>
        </dl>
        {s && <div className="actions"><Link className="btn secondary" href={`/teacher/students/${s.id}`} target="_blank">{t("sch.openProfile")}</Link></div>}
        <h3>{t("cls.settings")}</h3>
        <label className="setting">
          <span>{t("cls.contextToggle")}</span>
          <span className="switch"><input type="checkbox" checked={contextTranslation.enabled} disabled={contextTranslation.pending} onChange={() => void contextTranslation.toggle()} /><span /></span>
        </label>
        {contextTranslation.failed && <p className="small text-bad" role="alert">{t("cls.contextToggleError")}</p>}
      </Dialog>
    );
  if (which === "pick") return <LessonPicker d={d} send={send} close={close} beforePick={beforePick} />;
  if (which === "finish")
    return (
      <Dialog open onClose={close} title={t("cls.finishQ")}>
        <p className="muted mt-0">{t("cls.finishHint")}</p>
        {/* домашка: что задано — уходит ученику; заготовки — только если отметить */}
        <p className="small mt-0 mb-3">{hwInfo.given > 0 ? t("cls.finishGiven", { n: hwInfo.given }) : t("cls.finishNone")}</p>
        {hwInfo.summary(givePrep)}
        {previewChanged && <div role="alert" className="alert mb-3">
          <p>{lang === "ru" ? "Состав домашнего задания изменился. Проверьте обновлённую сводку перед завершением урока." :
            "The assignment changed. Check the updated summary before finishing the lesson."}</p>
          <button type="button" className="btn sm tinted" disabled={busy}
            onClick={()=>{setPreparedPreview(hwInfo.prepared ? previewVersion : undefined);setFinishError(false);}}>
            {lang === "ru" ? "Подтвердить новую сводку" : "Confirm updated summary"}
          </button>
        </div>}
        {hwInfo.prepared > 0 && (
          <label className="setting mb-3">
            <span><span>{t("cls.finishPrep", { n: hwInfo.prepared })}</span><br /><span className="small muted">{hwInfo.given > 0 ? t("cls.finishPrepAfter") : t("cls.finishPrepHint")}</span></span>
            <span className="switch"><input type="checkbox" checked={givePrep} onChange={(e) => setPreparedPreview(e.target.checked ? previewVersion : undefined)} /><span /></span>
          </label>
        )}
        <button type="button" className="chrnudge" onClick={onCheer}><span aria-hidden="true">💛</span><span className="grow"><b>{t("chr.btn")}</b><br /><span className="small muted">{t("chr.nudge")}</span></span><Icon name="right" size="sm" /></button>
        {finishError && <p className="alert mt-3" role="alert">{t("cls.finishError")}</p>}
        <div className="actions"><button className="btn secondary" onClick={close}>{t("common.cancel")}</button>
          <button className="btn primary" disabled={busy || previewChanged} onClick={async () => {
            if (previewChanged) return;
            setBusy(true);
            setFinishError(false);
            const result = await send("finish", givePrep ? { prepared: true, versions:hwInfo.versions, templateId:d.templateId, preparedIds:hwInfo.preparedIds } : {});
            setBusy(false);
            if (!result.ok) {
              setFinishError(true);
              return;
            }
            close();
            onFinished();
          }}>{t("cls.finish")}</button></div>
      </Dialog>
    );
  const isHw = which === "hwc";
  const members = d.group?.members ?? [];
  return (
    <Dialog open onClose={close} title={isHw ? t("cls.hwComment") : t("cls.feedback")}>
      {done ? <p className="alert ok">✓ {isHw ? t("common.saved") : t("cls.fbSent")}{!isHw && fbTo ? ` — ${members.find((m) => m.sid === fbTo)?.name ?? ""}` : ""}</p> : (
        <>
          {/* групповой урок: кому фидбэк */}
          {!isHw && members.length > 0 && (
            <div className="field mb-3"><span className="flabel">{t("grp.fbTo")}</span>
              <div className="flex flex-wrap gap-1.5">{members.map((m) => <button key={m.sid} type="button" className={`pchip ${fbTo === m.sid ? "on" : ""}`} aria-pressed={fbTo === m.sid} onClick={() => setFbTo(m.sid)}>{m.name}</button>)}</div>
            </div>
          )}
          <textarea className="textarea" value={text} onChange={(e) => setText(e.target.value)} placeholder={isHw ? t("cls.hwCommentPh") : t("cls.feedbackPh")} autoFocus aria-label={isHw ? t("cls.hwComment") : t("cls.feedback")} />
          <p className="hint">{isHw ? t("cls.hwCommentHint") : t("cls.feedbackHint")}</p>
          <div className="actions"><button className="btn secondary" onClick={close}>{t("common.cancel")}</button>
            <button className="btn primary" disabled={busy || (!isHw && (!text.trim() || (members.length > 0 && !fbTo)))} onClick={async () => { setBusy(true); await send(isHw ? "hwComment" : "feedback", fbTo && !isHw ? { text, studentId: fbTo } : { text }); setBusy(false); setDone(true); }}>{isHw ? t("common.save") : t("cls.send")}</button></div>
        </>
      )}
    </Dialog>
  );
}

/** Ученики группы у инструментов задания: имя, мини-дорожка (зелёное — верно, красное — ошибка, серое — ещё нет). */
function StudentChips({ task, members, ansBy, sel, online, onPick }: { task: CTask; members: NonNullable<ClassData["group"]>["members"]; ansBy: Record<string, Answers>; sel: string | null; online: string[]; onPick: (sid: string) => void }) {
  const { t } = useT();
  const rows = members.map((m) => ({ m, steps: progressOf(task, ansBy[m.sid]?.[task.id] as Record<string, unknown> | undefined) }));
  if (task.type === "wordset" || isFreeSort(task.type)) return (
    <span className="schips" role="group" aria-label={t("grp.answersOf")}>
      {members.map(member => <button key={member.sid} type="button" className={`schip ${sel === member.sid ? "on" : ""}`}
        aria-pressed={sel === member.sid} onClick={() => { if (sel !== member.sid) onPick(member.sid); }}>{member.name}</button>)}
    </span>
  );
  if (rows.every((r) => r.steps === null)) return null; // у задания нет ответов (текст, картинка…)
  return (
    <span className="schips" role="group" aria-label={t("grp.answersOf")}>
      {rows.map(({ m, steps }) => {
        const st = summary(steps ?? []);
        return (
          <button key={m.sid} type="button" className={`schip ${sel === m.sid ? "on" : ""}`} aria-pressed={sel === m.sid} onClick={() => onPick(m.sid)}
            title={`${m.name}${m.userId && online.includes(m.userId) ? ` · ${t("grp.inClass")}` : ""}: ${t("grp.trackTip", { ok: st.ok, bad: st.bad, total: st.total })}${sel === m.sid ? ` · ${t("grp.unpick")}` : ` · ${t("grp.pickHint")}`}`}>
            <span className="schip-n">{m.name.split(" ")[0]}{st.done && st.bad === 0 && isFinal(task, ansBy[m.sid]?.[task.id] as Record<string, unknown> | undefined) ? " ✓" : ""}</span>
            <span className="schip-bar">{(steps ?? []).map((x: Step, i) => <i key={i} className={x} />)}</span>
          </button>
        );
      })}
    </span>
  );
}


function DeliveryStatus({ receipt: r, en, offset }: { receipt: Receipt; en: boolean; offset: number }) {
  const [hidden, setHidden] = useState<Receipt>();
  const [expired, setExpired] = useState(false);
  const complete = r.applied === r.total;
  useEffect(() => {
    if (complete) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, r.at + 60_000 - Date.now() - offset));
    return () => clearTimeout(timer);
  }, [complete, r.at, offset]);
  useEffect(() => {
    const timer = setTimeout(() => setHidden(r), complete ? 3000 : 10000);
    return () => clearTimeout(timer);
  }, [r, complete]);
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (!expired) return;
    const timer = setTimeout(() => setClosed(true), 10000);
    return () => clearTimeout(timer);
  }, [expired]);
  if (expired && !complete) return closed ? null : (
    <div role="status" className={styles.delivery}>
      {en ? "Timed out. Opening not confirmed" : "Время ожидания истекло. Открытие не подтверждено"} · {r.total - r.applied}/{r.total}
    </div>
  );
  if (hidden === r) return null;
  return (
    <div role="status" className={styles.delivery}>
      {en ? "Received" : "Получено"} {r.delivered}/{r.total} · {en ? "Opened" : "Открыто"} {r.applied}/{r.total}
      {r.waiting > 0 && (en ? " · Waiting for confirmation" : " · Ждём подтверждения")}
    </div>
  );
}
