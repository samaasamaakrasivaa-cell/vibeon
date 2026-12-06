import Link from "next/link";
import { notFound } from "next/navigation";
import { CheckpointRunner } from "@/components/checkpoints/CheckpointRunner";
import { CheckpointReview } from "@/components/checkpoints/CheckpointReview";
import { requireUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getT } from "@/lib/i18n/server";
import { checkpointKind, checkpointStatus, checkpointResult, studentCards } from "@/lib/checkpoints/definition";
import { progress, snapshot } from "@/lib/checkpoints/data";

export default async function StudentCheckpoint({ params }: { params: Promise<{ id: string }> }) {
  const { t } = await getT();
  const me = await requireUser("STUDENT");
  const { id } = await params;
  const c = await db.checkpoint.findFirst({ where: { id, kind: checkpointKind, student: { userId: me.id } } });
  if (!c) notFound();
  const data = snapshot(c.results);
  if (!data) notFound();
  const state = progress(c.answers);
  const cards = studentCards(data.definition);
  const result = c.status === checkpointStatus.done ? checkpointResult(data.definition, state.answers, data.marks) : null;
  const published = result && { ...result, rows: result.rows.map(({ key: _key, first: _first, ...row }) => row) };
  return <div className="page max-w-3xl">
    <Link className="alink" href="/student/tests">{t("stl.myTests")}</Link>
    <h1>{data.topic}</h1>
    {published ? <CheckpointReview id={id} result={published} teacher={false} /> :
      c.status === checkpointStatus.assigned ? <CheckpointRunner id={id} cards={cards} initial={state.answers} initialIndex={state.cursor} /> :
        <section className="card"><h2 className="mt-0">{t("pl.checking")}</h2><p>{t("pl.checkingSub")}</p></section>}
  </div>;
}
