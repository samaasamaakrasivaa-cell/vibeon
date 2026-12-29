import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { getSessionUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { publishHomeworkChange } from "@/lib/homework-events";
import { publish as signal } from "@/lib/live/bus";
import { rateLimit } from "@/lib/rate-limit";
import { boundedBody } from "@/lib/homework-condition-body";
import { loadWritingHomework, writingEgeConditionScope } from "@/lib/homework-writing-server";
import { criteriaSlot, writingValues } from "@/lib/homework-writing";
import { ege38Source } from "@/lib/homework-writing-publication";
import { conditionCards, linkedSource, sourceDetails, hasVerifiedFiles } from "@/lib/ege-condition-server";
import {
  unresolved37,
  signs37,
  assess37,
  profile,
  prompt37,
  language37,
  facts37,
  scope37,
} from "@/lib/ege37";
import { propose37 } from "@/lib/ege37-server";

type Context = { params: Promise<{ id: string }> };
const reply = (status: number, value: unknown = { ok: false }) =>
  Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
const json = (x: unknown) => JSON.parse(JSON.stringify(x)) as Prisma.InputJsonValue;
const idField = z.string().min(1).max(100);
const selection = z.object({ taskId: idField, slot: idField, batchId: idField.optional() });
const command = selection.extend({
  attempt: idField,
  previous: idField.nullable(),
  action: z.enum(["language", "assess", "manual", "save", "publish"]),
  language: language37.optional(),
  prompt: prompt37.optional(),
  facts: facts37.optional(),
  confirmed: z.literal(true),
});
type User = NonNullable<Awaited<ReturnType<typeof getSessionUser>>>;
async function context(
  client: Prisma.TransactionClient,
  id: string,
  user: User,
  input: z.infer<typeof selection>,
  publishedOnly = false,
) {
  const data = await loadWritingHomework(client, id, user, input);
  const task = data?.tasks.find((t) => t.id === input.taskId);
  const answer = data?.answerById.get(input.taskId);
  if (
    !data ||
    !task ||
    !answer ||
    !criteriaSlot(task, input.slot) ||
    !data.lesson.student ||
    !data.lesson.teacherId ||
    task.hidden ||
    (task.options as { teacherOnly?: boolean } | null)?.teacherOnly
  )
    return;
  const source = ege38Source(data.work, task, answer, input.slot);
  if (!source) return;
  const attempt = createHash("sha256")
    .update(JSON.stringify([profile, source, task.templateId, task.options]))
    .digest("hex");
  const where = {
    teacherId: data.lesson.teacherId,
    studentId: data.lesson.student.id,
    lessonInstanceId: id,
    taskId: task.id,
    taskType: "ege37",
    exam: profile,
    compareGroup: attempt,
  };
  const latest = await client.aiReview.findFirst({
    where: { ...where, ...(publishedOnly || user.role === "STUDENT" ? { status: "published" } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return { data, where, attempt, latest, original: writingValues(task, answer.payload)[input.slot] };
}
export async function GET(req: Request, { params }: Context) {
  if (process.env.EGE_WRITING_37 !== "1") return reply(404);
  const user = await getSessionUser();
  const parsed = selection.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!user || !parsed.success) return reply(403);
  const publishedOnly = user.role === "STUDENT" || new URL(req.url).searchParams.get("view") === "published";
  const ctx = await context(db, (await params).id, user, parsed.data, publishedOnly);
  if (!ctx) return reply(404);
  const { latest, attempt, data } = ctx;
  if (publishedOnly) return reply(200, { report: latest?.final });
  const scope = await writingEgeConditionScope(db, data, parsed.data.taskId, parsed.data.slot);
  if (!scope) return reply(404);
  const cards = await conditionCards(db, scope);
  const saved = z.object({ language: language37, prompt: prompt37.optional() }).safeParse(latest?.draft);
  const prior = saved.data?.prompt;
  const attached = prior && (await sourceDetails(db, scope, prior.sourceId));
  const stale =
    !!prior && (!attached || !hasVerifiedFiles(attached) || attached.sourceRevision !== prior.sourceRevision);
  return reply(200, {
    attempt,
    previous: latest?.id ?? null,
    stale,
    draft: stale ? { language: saved.data?.language } : latest?.draft,
    cards,
    linked: stale ? undefined : linkedSource({ ...scope, letter: true }, cards),
  });
}
export async function POST(req: Request, { params }: Context) {
  if (process.env.EGE_WRITING_37 !== "1") return reply(404);
  const user = await getSessionUser();
  if (user?.role !== "TEACHER") return reply(403);
  const parsed = command.safeParse(await boundedBody(req, 180000));
  if (!parsed.success) return reply(400);
  const input = parsed.data,
    { action, slot, taskId } = input,
    { id } = await params;
  if (!(await rateLimit("ege37:" + action + ":" + user.id, action === "assess" ? 10 : 45))) return reply(429);
  const load = async (client: Prisma.TransactionClient) => {
    const ctx = await context(client, id, user, input);
    if (!ctx || ctx.attempt !== input.attempt || (ctx.latest?.id ?? null) !== input.previous) return;
    const last = z.object({ language: language37, prompt: prompt37.optional() }).safeParse(ctx.latest?.draft);
    const language = action === "language" ? input.language : last.data?.language;
    if (!language || language.field.text !== ctx.original) return;
    const scope = await writingEgeConditionScope(client, ctx.data, taskId, slot);
    if (!scope) return;
    const prompt =
      action === "assess" || action === "manual"
        ? input.prompt
        : action === "language"
          ? undefined
          : last.data?.prompt;
    if (action !== "language") {
      if (!prompt) return;
      const source = await sourceDetails(client, scope, prompt.sourceId);
      if (!source || !hasVerifiedFiles(source) || source.sourceRevision !== prompt.sourceRevision) return;
    }
    return { ...ctx, language, prompt };
  };
  const current = await load(db);
  if (!current) return reply(409);
  const { language, prompt, latest } = current;
  let facts = input.facts,
    model = latest?.model ?? "teacher";
  if (action === "assess" && prompt) {
    const student = current.data.lesson.student!;
    try {
      ({ model, facts } = await propose37(
        user.id,
        [user.name, user.lastName, student.name, student.lastName],
        language,
        prompt,
      ));
    } catch {
      return reply(502);
    }
  }
  if (action === "manual") {
    model = "teacher";
    facts = undefined;
  }
  const publish = action === "publish";
  if (publish && (!input.language || JSON.stringify(input.language) !== JSON.stringify(language)))
    return reply(409);
  const draft = { language, prompt, facts: prompt ? facts : undefined };
  let score: ReturnType<typeof assess37> | undefined;
  try {
    if (prompt && action !== "manual") score = assess37(language, facts);
  } catch {
    return reply(422);
  }
  if (publish && score?.reason !== "SHORT" && (!facts || unresolved37(facts, score).length))
    return reply(422);
  const accessible = facts && {
    aspects: facts.aspects.map((a, i) => ({
      sign: signs37(facts!)[i],
      quote: a.quote,
      why: a.why,
      fix: a.fix,
    })),
    questions: facts.questions.map((q, i) => ({
      quote: q.quote,
      accepted: score && "counted" in score ? score.counted[i] : false,
      why: q.why,
      fix: q.fix,
      languageFix: q.languageFix,
    })),
    organisation: facts.organisation.map((o) => ({ quote: o.quote, why: o.why, fix: o.fix })),
  };
  const final = publish
    ? {
        score,
        facts:
          score?.reason === "SHORT"
            ? undefined
            : score?.reason === "COMM_ZERO" && accessible
              ? { ...accessible, organisation: [] }
              : accessible,
        field: language.field,
      }
    : undefined;
  const response = await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "LessonInstance" WHERE id = ${id} FOR UPDATE`;
      const ctx = await load(tx);
      if (!ctx) return reply(409);
      const row = await tx.aiReview.create({
        data: {
          ...ctx.where,
          model,
          status: publish ? "published" : "draft",
          input: json({ slot, previous: input.previous, version: "1.0", scope: scope37(language) }),
          draft: json(draft),
          ...(publish ? { final: json(final), approvedAt: new Date() } : {}),
        },
      });
      return reply(200, { previous: row.id, draft, report: final });
    },
    { isolationLevel: "Serializable" },
  );
  if (publish && response.ok) {
    // A failed wake-up must not turn a committed publication into a retry.
    const learner = current.data.lesson.student?.user?.id;
    if (learner) signal(`ege37:${id}:${learner}`, "change", {});
    await publishHomeworkChange(id, false, { sid: current.where.studentId, taskId }).catch(() => undefined);
  }
  return response;
}
