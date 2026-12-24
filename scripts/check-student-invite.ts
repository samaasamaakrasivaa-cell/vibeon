import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { PrismaClient } from "@prisma/client";

const url = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) &&
  url.pathname === "/student_invite_test", "Use a disposable local invitation database");
assert.equal(process.env.BILLING_SCHEDULER, "off");
assert.equal(process.env.AI_PROVIDER, "mock");
assert.ok(!process.env.TELEGRAM_BOT_TOKEN && !process.env.SMTP_HOST);
const db = new PrismaClient();
let afterInviteRead: ((token: string) => Promise<void>) | undefined;
let failNotification = false;
let sessionUsers: string[] = [];
let mails: string[] = [];
const wrappedDb = db.$extends({ query: {
  invite: { async findUnique({ args, query }) {
    const row = await query(args);
    if (args.where.token) await afterInviteRead?.(args.where.token);
    return row;
  } },
  notification: { async create({ args, query }) {
    if (failNotification && args.data.kind === "student_joined") throw new Error("Synthetic notification failure");
    return query(args);
  } },
} });

class Redirect extends Error {}
const load = createRequire(import.meta.url);
let actor: { id: string };
for (const [module, exports] of [
  ["../src/lib/db", { db: wrappedDb }],
  ["../src/lib/auth/session", { requireUser: async () => actor, createSession: async (id: string) => { sessionUsers.push(id); } }],
  ["../src/lib/i18n/server", { getT: async () => ({ t: (key: string) => key, lang: "ru" }) }],
  ["../src/lib/mail", { mailVerify: async (email: string) => { mails.push(email); } }],
  ["next/headers", { headers: async () => new Headers() }],
  ["next/navigation", { redirect(to: string) { throw new Redirect(to); } }],
] as const) {
  load.cache[load.resolve(module)] = { exports } as NodeModule;
}

const { inviteFormAction, renewInviteAction, accessLinkAction } = load("../src/lib/auth/actions") as typeof import("../src/lib/auth/actions");
const { getValidInvite } = load("../src/lib/invite") as typeof import("../src/lib/invite");
const { verifyPassword } = load("../src/lib/auth/password") as typeof import("../src/lib/auth/password");
const marker = randomUUID();
const email = (label: string) => `${marker}-${label}@example.invalid`;
const teacher = () => db.user.create({ data: { email: email(randomUUID()), name: "Synthetic teacher", role: "TEACHER", teacherProfile: { create: {} } } });
const form = (email: string) => {
  const values = { first: "Learner", last: "Synthetic", email, phone: "+70000000000",
    password: "Synthetic-Audit-Password", password2: "Synthetic-Audit-Password", consent: "on" };
  const f = new FormData();
  for (const [k,v] of Object.entries(values)) f.set(k,v);
  return f;
};
const submit = async (token: string, address: string) => {
  try {
    return (await inviteFormAction(token, undefined, form(address)))?.error;
  } catch (e) {
    if (e instanceof Redirect) {
      assert.equal(e.message, "/student/welcome");
      return "registered";
    }
    throw e;
  }
};
const makeInvite = (teacherId: string, studentId: string, expiresAt = new Date(Date.now() + 3600e3)) =>
  db.invite.create({ data: { token: randomUUID(), teacherId, studentId, channel: "LINK", expiresAt } });
async function fixture(teacherId: string) {
  const student = await db.student.create({ data: { teacherId, name: "Original card", price: 1800 } });
  const invite = await makeInvite(teacherId, student.id);
  return { student, invite };
}
async function race(tokens: string[], emails: string[]) {
  // Both actions must have read the invitation before either is allowed to write.
  let entered = 0;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  afterInviteRead = async (token) => {
    if (!tokens.includes(token)) return;
    if (++entered === tokens.length) release();
    await barrier;
  };
  try { return await Promise.all(tokens.map((token, i) => submit(token, emails[i]))); }
  finally { afterInviteRead = undefined; }
}
async function checkRace(teacherId: string, separateTokens: boolean) {
  const {student, invite} = await fixture(teacherId);
  const other = separateTokens ? await makeInvite(teacherId, student.id) : invite;
  const addresses = [email(randomUUID()), email(randomUUID())];
  const sessionBefore = sessionUsers.length;
  const mailBefore = mails.length;
  const results = await race([invite.token, other.token], addresses);
  assert.deepEqual(results.sort(), ["inv.bad.text", "registered"]);
  const users = await db.user.findMany({ where: { email: { in: addresses } } });
  assert.equal(users.length, 1);
  const winner = users[0]!;
  assert.ok(winner.passwordHash && await verifyPassword("Synthetic-Audit-Password", winner.passwordHash));
  const card = await db.student.findUniqueOrThrow({ where: { id: student.id } });
  assert.equal(card.userId, winner.id);
  assert.equal(card.status, "ACTIVE");
  assert.equal(card.price, 1800);
  assert.equal(await db.invite.count({ where: { studentId: student.id, usedAt: { not: null } } }), 1);
  assert.equal(await db.notification.count({ where: {
    userId: teacherId, kind: "student_joined", link: `/teacher/students/${student.id}`,
  } }), 1);
  assert.equal(await db.authToken.count({ where: { userId: winner.id, type: "VERIFY_EMAIL" } }), 1);
  assert.deepEqual(sessionUsers.slice(sessionBefore), [winner.id]);
  assert.deepEqual(mails.slice(mailBefore), [winner.email]);
  assert.equal(await getValidInvite(invite.token), null);
  assert.equal(await getValidInvite(other.token), null);
  assert.equal(await submit(other.token, email(randomUUID())), "inv.bad.text");
  actor = { id: teacherId };
  assert.equal((await renewInviteAction(student.id)).ok, false);
  assert.equal((await accessLinkAction(student.id)).ok, true);
  assert.equal(await db.authToken.count({ where: { userId: winner.id, type: "RESET_PASSWORD" } }), 1);
}

async function main() {
  const t = await teacher();
  actor = t;
  await checkRace(t.id, false);
  await checkRace(t.id, true);

  const first = await fixture(t.id), second = await fixture(t.id);
  const address = email("duplicate");
  const results = await race([first.invite.token, second.invite.token], [address, address]);
  assert.deepEqual(results.sort(), ["ob.err.taken", "registered"]);
  assert.equal(await db.user.count({ where: { email: address } }), 1);
  const unused = await db.invite.findFirstOrThrow({ where: { id: { in: [first.invite.id, second.invite.id] }, usedAt: null } });
  assert.equal((await db.student.findUniqueOrThrow({ where: { id: unused.studentId } })).userId, null);
  assert.equal(await submit(unused.token, email("retry")), "registered");

  // A failure after the user and link were written rolls back the invitation claim, user, and card.
  const rollback = await fixture(t.id);
  failNotification = true;
  try { await assert.rejects(submit(rollback.invite.token, email("rollback")), /Synthetic notification failure/); }
  finally { failNotification = false; }
  assert.equal(await db.user.count({ where: { email: email("rollback") } }), 0);
  assert.equal((await db.student.findUniqueOrThrow({ where: { id: rollback.student.id } })).userId, null);
  assert.equal((await db.invite.findUniqueOrThrow({ where: { id: rollback.invite.id } })).usedAt, null);
  assert.equal(await submit(rollback.invite.token, email("rollback")), "registered");

  // The invitation expires while stale form data is being prepared.
  const expired = await fixture(t.id);
  afterInviteRead = async token => {
    if (token === expired.invite.token) await db.invite.update({ where: { id: expired.invite.id }, data: { expiresAt: new Date(0) } });
  };
  try { assert.equal(await submit(expired.invite.token, email("expired")), "inv.bad.text"); }
  finally { afterInviteRead = undefined; }
  assert.equal(await db.user.count({ where: { email: email("expired") } }), 0);

  const renewed = await fixture(t.id);
  afterInviteRead = async token => {
    if (token === renewed.invite.token) assert.equal((await renewInviteAction(renewed.student.id)).ok, true);
  };
  try { assert.equal(await submit(renewed.invite.token, email("stale")), "inv.bad.text"); }
  finally { afterInviteRead = undefined; }
  const replacement = await db.invite.findFirstOrThrow({ where: { studentId: renewed.student.id } });
  assert.equal(await submit(replacement.token, email("replacement")), "registered");

  const foreignTeacher = await teacher();
  const invalidCard = await fixture(t.id);
  const forged = await makeInvite(foreignTeacher.id, invalidCard.student.id);
  assert.equal(await getValidInvite(forged.token), null);
  assert.equal(await submit(forged.token, email("foreign")), "inv.bad.text");
  assert.equal(await db.user.count({ where: { email: email("foreign") } }), 0);
  const linked = await fixture(t.id);
  const existingUser = await db.user.create({ data: { email: email("existing"), name: "Existing learner", role: "STUDENT" } });
  await db.student.update({ where: { id: linked.student.id }, data: { userId: existingUser.id, status: "ACTIVE" } });
  assert.equal(await getValidInvite(linked.invite.token), null);
  assert.equal(await submit(linked.invite.token, email("replace-user")), "inv.bad.text");
  assert.equal((await db.student.findUniqueOrThrow({ where: { id: linked.student.id } })).userId, existingUser.id);
  assert.equal(await db.user.count({ where: { email: email("replace-user") } }), 0);
  const archived = await fixture(t.id);
  await db.student.update({ where: { id: archived.student.id }, data: { status: "ARCHIVED" } });
  assert.equal(await getValidInvite(archived.invite.token), null);
  assert.equal(await submit(archived.invite.token, email("archived")), "inv.bad.text");
  assert.equal((await renewInviteAction(archived.student.id)).ok, false);
  assert.equal(await db.delivery.count(), 0);
  console.log("Student invite: single-use, card ownership, expiration, renewal, email conflict, rollback, recovery and no external delivery passed.");
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => db.$disconnect());
