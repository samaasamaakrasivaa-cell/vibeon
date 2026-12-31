import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { writingValues, type WritingField } from "../homework-writing";
import { builderRevision } from "../tasks/builder-revision";
import { testRoundToken } from "../tasks/test-result";

type Scope = { lessonInstanceId: string; studentId: string; taskId: string };
type Task = { type: string; content: string; options: unknown };
type Row = { id?: string; attempts?: number; payload: unknown };
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

// Keep the original source hash readable. New publications also bind the
// attempt independently of empty slots, so completing B cannot unlock A.
export async function writingLock(tx: Prisma.TransactionClient, teacherId: string,
  scope: Scope, task: Task, row: Row | null, assigned: boolean, generation: number, revisions: number) {
  const values = writingValues(task, row?.payload);
  const revision = builderRevision(task.options) ?? null;
  const answerScope = { revision, generation: assigned ? generation : 0, assigned };
  const round = testRoundToken(row?.payload as Record<string, unknown>);
  const attempt = digest([scope, revision, generation, round, revisions]);
  const source = digest([scope, answerScope, generation, row?.id, row?.attempts, values]);
  const last = await tx.aiReview.findFirst({
    where: { ...scope, teacherId, taskType: "lesson_writing", status: "published" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, input: true, final: true },
  });
  const input = last?.input as { source?: string; attempt?: string } | undefined;
  const version = digest([source, attempt, last?.id]);
  const saved = last?.final as Record<string, WritingField> | null;
  // Legacy publications were bound to the full values object. Verify their
  // exact original hash even after an originally blank neighbour is filled.
  const original = Object.fromEntries(Object.keys(values).map(k => [k, saved?.[k]?.text]));
  const originalSource = digest([scope, answerScope, generation, row?.id, row?.attempts, original]);
  const matches = input?.attempt ? input.attempt === attempt :
    input?.source === source || input?.source === originalSource;
  const fields = matches && saved ? Object.fromEntries(Object.entries(saved)
    .filter(([key, field]) => field.text === values[key])) : null;
  const locked = Object.keys(fields ?? {}).filter(key => values[key]?.trim());
  return { values, version, fields: locked.length ? fields : null, locked, source, attempt, id: last?.id };
}
