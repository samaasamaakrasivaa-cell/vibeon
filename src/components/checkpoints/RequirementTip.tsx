import { useT } from "@/lib/i18n/client";
import type { Requirement } from "@/lib/checkpoints/language";

export function RequirementTip({ row }: { row: Requirement }) {
  const { lang } = useT();
  if (!row.tip && !row.example) return null;
  return <div className="small grid gap-1 mt-1 p-3 rounded-xl bg-[var(--surface)] whitespace-pre-line">
    {row.tip && <div><strong>{lang === "ru" ? "Как улучшить" : "How to improve"}</strong> · {row.tip}</div>}
    {row.example && <div><strong>{lang === "ru" ? "Возможная формулировка" : "Possible wording"}</strong>
      <div lang="en" className="italic">{row.example}</div>
    </div>}
  </div>;
}
