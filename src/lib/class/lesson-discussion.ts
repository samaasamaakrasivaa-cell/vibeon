import type { WritingWork } from "../homework-writing";

/** Only this projection leaves the server for a teacher's private agenda. */
export type LessonTopic = {
  id: string;
  lessonId: string;
  taskId: string;
  title: string;
  source: string;
  studentId: string;
  student: string;
  date: string;
  reason: "goal" | "help";
  text: string;
  item?: number;
};

export type LessonContext = {
  prompt: string;
  answer: string;
  comment?: string;
  audio?: string;
  generation: number;
};

export type LessonDiscussion = {
  goals: Record<string, string>;
  goalVersions: Record<string, number>;
  versions: Record<string, number>;
  help: string[];
  resolved: string[];
};

export type LessonScope = { teacherId: string | null; studentId: string | null; groupId: string | null };
export type SavedTopic = LessonScope & {
  id: string;
  request: string;
  taskId: string;
  courseId: string;
  source: string;
  title: string;
  reason: "goal" | "help";
  item?: number;
  text: string;
  generation: number;
  batch?: string;
  resolved?: boolean;
  resolvedAt?: number;
  replaced?: boolean;
  context?: Omit<LessonContext, "audio"> & { file?: string; row: string };
};

export type TopicWork = WritingWork & { lessonDiscussionV1?: SavedTopic[] };

export function sameLessonScope(topic: LessonScope, owner: LessonScope) {
  return topic.studentId === owner.studentId && topic.teacherId === owner.teacherId && topic.groupId === owner.groupId;
}

// A private bookmark and a request are independent. Closing one topic must
// not clear the pupil's own bookmark or a different question.
export function hasLessonHelp(work: TopicWork, taskId: string) {
  return !!work.lessonDiscussionV1?.some(topic => topic.taskId === taskId && topic.reason === "help" &&
    !topic.resolved && topic.generation === (work.history?.[taskId]?.length ?? 0));
}

export function lessonLinks(work: TopicWork, visible: Set<string>, owner?: LessonScope): LessonDiscussion {
  const versions = Object.fromEntries([...visible].map(id => [id, work.history?.[id]?.length ?? 0]));
  const goals: Record<string, string> = {};
  const goalVersions: Record<string,number> = {};
  const help = new Set<string>();
  const resolved = new Set<string>();
  for (const topic of work.lessonDiscussionV1 ?? []) {
    const id = topic.taskId;
    if (!visible.has(id) || versions[id] !== topic.generation ||
        (owner && !sameLessonScope(topic, owner))) continue;
    if (topic.reason === "goal") {
      // Replaced entries also count. Equal wording after two changes is still a new version.
      goalVersions[id] = (goalVersions[id] ?? 0) + 1;
      if (!topic.replaced) goals[id] = topic.text;
    }
    else (topic.resolved ? resolved : help).add(id);
  }
  return { goals, goalVersions, versions, help: [...help], resolved: [...resolved].filter(id => !help.has(id)) };
}
