import { requireUser } from "@/lib/auth/session";
import { getT } from "@/lib/i18n/server";
import { db } from "@/lib/db";
import { checkpointKind, checkpointStatus } from "@/lib/checkpoints/definition";
import { requestCheckpointReminder } from "@/lib/checkpoints/practice-reminders";
import { RemindCheckpoint } from "./RemindCheckpoint";

export async function PendingCheckpoints({teacherId}:{teacherId:string}) {
  if (process.env.SESSION_PRACTICE === "off") return null;
  const {lang} = await getT();
  const en = lang==="en";
  const rows = await db.$queryRaw<{id:string;name:string;topic:string;started:boolean}[]>`
    SELECT c.id, concat_ws(' ',s.name,s."lastName") AS name, c.results->>'topic' AS topic,
      jsonb_typeof(c.answers->'cursor')='number' AS started
    FROM "Checkpoint" c JOIN "Student" s ON c."studentId"=s.id
    WHERE s."teacherId"=${teacherId} AND s.status='ACTIVE' AND s."userId" IS NOT NULL AND
      c.kind=${checkpointKind} AND c.status=${checkpointStatus.assigned}
    ORDER BY c."assignedAt",c.id`.catch(()=>[]);
  if (!rows.length) return null;
  async function remind(id:string) {
    "use server";
    return requestCheckpointReminder(await requireUser("TEACHER"),id);
  }
  return <details className="card mb-3">
    <summary className="font-semibold cursor-pointer">{en?"Checkpoints awaiting submission":"Ещё не сдали срез"} · {rows.length}</summary>
    {rows.map(r=><div key={r.id} className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 break-words"><b>{r.name}</b> · {r.topic}
        <p className="m-0 muted small">{r.started ? en?"In progress":"В процессе" : en?"Not started":"Не начат"}</p>
      </div>
      <RemindCheckpoint en={en} id={r.id} remind={remind}/>
    </div>)}
  </details>;
}
