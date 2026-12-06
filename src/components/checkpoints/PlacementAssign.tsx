"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/lib/i18n/client";
import { useAssignParts } from "@/components/placement/AssignParts";
import { ExpectField, TrackField, trackForAge, type PlTrack } from "@/components/placement/PlacementPanel";
import { Dialog } from "@/components/Dialog";

export function PlacementAssign({ studentId, repeat, teen, age }: { studentId: string; repeat: boolean; teen: boolean; age: number | null }) {
  const { t, lang } = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [track, setTrack] = useState<PlTrack>(teen ? trackForAge(age) : "adult");
  const [level, setLevel] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const assignment = useAssignParts(open ? studentId : null);
  const label = lang === "ru" ? repeat ? "Назначить повторно" : "Назначить тест" : repeat ? "Assign again" : "Assign test";
  return <>
    <button className="btn primary self-start" onClick={() => setOpen(true)}>{label}</button>
    <Dialog open={open} title={label} onClose={() => setOpen(false)}>
      {assignment.ui}
      {teen && !assignment.useInto && <TrackField value={track} onChange={setTrack} age={age} />}
      {!assignment.useInto && <ExpectField value={level} onChange={setLevel} teen={track === "teen"} need={assignment.needLevel} />}
      {assignment.summary(track)}
      {error && <p className="alert" role="alert">{error}</p>}
      <div className="actions">
        <button className="btn secondary" onClick={() => setOpen(false)}>{t("common.cancel")}</button>
        <button className="btn primary" disabled={pending || assignment.blocked(level)} onClick={() => start(async () => {
          try {
            const response = await assignment.submit(level, track);
            if (!response.ok) return setError(response.error);
            setError(""); setOpen(false); assignment.reset(); router.refresh();
          } catch { setError(lang === "ru" ? "Не удалось назначить тест." : "Could not assign the test."); }
        })}>{assignment.useInto ? t("pl.partsAddDo") : t("pl.assignDo")}</button>
      </div>
    </Dialog>
  </>;
}
