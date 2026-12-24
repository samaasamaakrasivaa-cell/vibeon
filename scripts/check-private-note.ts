import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../src/lib/db";
import { writePrivateNote } from "../src/lib/teacher/private-note-server";
import { noteLimit } from "../src/lib/teacher/private-note";

const url = new URL(process.env.DATABASE_URL ?? "");
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) &&
  (url.pathname === "/private_note_test" || (process.env.GITHUB_ACTIONS === "true" && url.href === "postgresql://vibeon:vibeon@localhost:5432/vibeon")), "Use disposable local PostgreSQL");
assert.equal(process.env.BILLING_SCHEDULER, "off");

async function main() {
  const suffix = randomUUID() + "@example.invalid";
  const a = await db.user.create({ data:{ name:"Synthetic teacher", email:"a"+suffix, role:"TEACHER", teacherProfile:{create:{}} } });
  const b = await db.user.create({ data:{ name:"Other teacher", email:"b"+suffix, role:"TEACHER", teacherProfile:{create:{}} } });
  try {
    const student = await db.student.create({ data:{ teacherId:a.id, name:"Synthetic pupil", privateNote:"original", privateNotes:{work:"prior"} } });
    const note = () => db.student.findUniqueOrThrow({where:{id:student.id}});
    assert.equal(noteLimit("general"),5000); assert.equal(noteLimit("work"),3000);
    assert.equal((await writePrivateNote(b.id,student.id,"general","foreign","original")).status,404);
    assert.equal((await writePrivateNote(a.id,student.id,"unknown","text","")).status,400);
    assert.equal((await writePrivateNote(a.id,student.id,"general","x".repeat(5001),"original")).status,400);
    assert.equal((await note()).privateNote,"original");
    assert.equal((await writePrivateNote(a.id,student.id,"general","x".repeat(5000),"original")).status,200);
    assert.equal((await note()).privateNote?.length,5000);
    assert.equal((await writePrivateNote(a.id,student.id,"general","stale","original")).status,409);
    assert.equal((await note()).privateNote?.length,5000);
    assert.equal((await writePrivateNote(a.id,student.id,"general","x".repeat(5000),"original")).status,200); // lost response/replay
    assert.equal((await writePrivateNote(a.id,student.id,"work","y".repeat(3001),"prior")).status,400);
    assert.deepEqual((await note()).privateNotes,{work:"prior"});
    const [work,interests] = await Promise.all([
      writePrivateNote(a.id,student.id,"work","y".repeat(3000),"prior"),
      writePrivateNote(a.id,student.id,"interests","books",""),
    ]);
    assert.equal(work.status,200); assert.equal(interests.status,200);
    assert.deepEqual((await note()).privateNotes,{work:"y".repeat(3000),interests:"books"});
    const writes=await Promise.all([
      writePrivateNote(a.id,student.id,"interests","first","books"),
      writePrivateNote(a.id,student.id,"interests","second","books"),
    ]);
    assert.deepEqual(writes.map(r=>r.status).sort(),[200,409]);
    const row=(await note()).privateNotes as Record<string,string>;
    assert.ok(["first","second"].includes(row.interests));
    assert.equal((await writePrivateNote(a.id,student.id,"interests"," ",row.interests)).status,200);
    assert.deepEqual((await note()).privateNotes,{work:"y".repeat(3000)});
    assert.equal((await writePrivateNote(a.id,student.id,"general","","x".repeat(5000))).status,200);
    assert.equal((await note()).privateNote,null);
    console.log("Private notes: ownership, limits, no truncation, lost-response replay, concurrent categories and conflicting edits, empty/delete passed.");
  } finally { await db.user.deleteMany({where:{id:{in:[a.id,b.id]}}}); }
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>db.$disconnect());
