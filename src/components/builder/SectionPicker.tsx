"use client";

import { useT } from "@/lib/i18n/client";
import type { Rubric } from "@/lib/tasks/catalog";

export function SectionPicker({ sections, active, onPick, className }: {
  sections: Rubric[]; active: string | null; onPick: (id: string) => void; className?: string;
}) {
  const { t } = useT();
  return <details className={`bld-sec-nav ${className ?? ""}`}>
    <summary className="select">{t("bld.sections")}</summary>
    <div className="bld-sec-options">
      {sections.map((section, index) => <button type="button" key={section.id}
        className={`bld-sec ${active === section.id ? "on" : ""}`}
        aria-current={active === section.id ? "location" : undefined}
        onClick={event => {
          const picker = event.currentTarget.closest("details");
          picker?.querySelector("summary")?.focus();
          if (picker) picker.open = false;
          onPick(section.id);
        }}><span className="ln shrink-0">{index + 1}</span><span className="grow">{section.title}</span></button>)}
    </div>
  </details>;
}
